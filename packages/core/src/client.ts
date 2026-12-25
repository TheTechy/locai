/**
 * LocaiClient: event-driven, IDE-agnostic chat client.
 *
 *   const client = new LocaiClient({ endpoint, model });
 *   client.on('token', e => ...);
 *   await client.send({ text: 'hello' });
 *
 * Emits: 'token' | 'reasoning' | 'toolCall' | 'toolResult' | 'done' | 'error' | 'settled'.
 */

import { COMPACT_PROMPT } from './compact';
import type { ConversationState } from './conversation';
import { buildSystemPrompt } from './systemPrompt';
import { streamChatCompletion } from './transport';
import type { ToolExecutor, ToolRegistry } from './tools';
import {
	ChatMessage,
	ClientSettings,
	composeUserContent,
	CoreEvent,
	CoreEventName,
	CoreListener,
	DEFAULT_SYSTEM_PROMPT,
	LocaiClientOptions,
	SendOptions,
	ToolCall,
	ToolCallAccumulator,
	ToolResult,
} from './types';

/** Result given to tool calls skipped because the tool-call limit was hit. */
const TOOL_LIMIT_REASON = 'the tool-call limit was reached. Answer with what you have so far';

export class LocaiClient {
	private options: LocaiClientOptions;
	private readonly listeners = new Set<CoreListener>();
	/** What the model sees. */
	private readonly history: ChatMessage[] = [];
	/** Messages that compact() has replaced; kept for the transcript only. */
	private readonly compacted: ChatMessage[] = [];
	private systemPrompt: string;
	private abortController: AbortController | null = null;
	private toolRegistry: ToolRegistry | null = null;
	private toolExecutor: ToolExecutor | null = null;
	private lastUsage: { promptTokens?: number; completionTokens?: number } | undefined;
	/** The send(), compact() or clearHistory() currently running; see afterInFlight. */
	private inFlight: Promise<void> | null = null;

	constructor(options: LocaiClientOptions) {
		this.options = options;
		this.systemPrompt = options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
	}

	// ---- events -------------------------------------------------------------

	on(event: CoreEventName | '*', listener: CoreListener): () => void {
		const wrapped: CoreListener = (e) => {
			if (event === '*' || e.type === event) listener(e);
		};
		this.listeners.add(wrapped);
		return () => this.listeners.delete(wrapped);
	}

	private emit(event: CoreEvent): void {
		for (const listener of [...this.listeners]) {
			try {
				listener(event);
			} catch (err) {
				// A misbehaving listener must not break the stream.
				this.options.onListenerError?.(err);
			}
		}
	}

	// ---- config -------------------------------------------------------------

	/**
	 * Replaces the request settings (e.g. after the user edits them in the
	 * IDE). Takes effect from the next request; the conversation is kept.
	 * An unset systemPrompt means DEFAULT_SYSTEM_PROMPT.
	 */
	updateSettings(settings: ClientSettings): void {
		this.options = {
			...this.options,
			endpoint: settings.endpoint,
			model: settings.model,
			projectInstructions: settings.projectInstructions,
			planMode: settings.planMode,
			temperature: settings.temperature,
			maxTokens: settings.maxTokens,
			maxToolIterations: settings.maxToolIterations,
		};
		this.systemPrompt = settings.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
	}

	/** Override the system prompt (e.g. from IDE settings). */
	setSystemPrompt(prompt: string): void {
		this.systemPrompt = prompt;
	}

	/** The system message exactly as sent, project instructions included. */
	getSystemPrompt(): string {
		return buildSystemPrompt(this.systemPrompt, this.options.projectInstructions, this.options.planMode);
	}

	/** Conversation history (excluding the system message). */
	getHistory(): readonly ChatMessage[] {
		return this.history;
	}

	/** The whole conversation, including messages compact() has replaced. */
	getTranscript(): readonly ChatMessage[] {
		return [...this.compacted, ...this.history];
	}

	/**
	 * Registers function tools offered to the model. Schemas are sent on
	 * every request while registered; execution is the adapter's job.
	 */
	setTools(registry: ToolRegistry): void {
		this.toolRegistry = registry;
	}

	/**
	 * Sets the executor used to run tool calls. When set, send() drives a
	 * loop: model requests a tool -> executor runs it -> result is fed back
	 * -> model continues. Bounded by options.maxToolIterations.
	 */
	setToolExecutor(executor: ToolExecutor | null): void {
		this.toolExecutor = executor;
	}

	/**
	 * Empties the conversation, cancelling any reply in progress. Resolves
	 * once that reply has ended, so nothing of it lands in the new one.
	 */
	clearHistory(): Promise<void> {
		return this.loadConversation({ history: [], compacted: [] });
	}

	/** Switches to a saved conversation; a reply in progress ends as in clearHistory. */
	async loadConversation(state: ConversationState): Promise<void> {
		this.cancel();
		await this.afterInFlight(async () => {
			this.history.splice(0, this.history.length, ...state.history);
			this.compacted.splice(0, this.compacted.length, ...state.compacted);
		});
	}

	/** A copy of the conversation, for saving. */
	getConversation(): ConversationState {
		return { history: [...this.history], compacted: [...this.compacted] };
	}

	/**
	 * Replaces the conversation the model sees with its own summary of it, to
	 * free up context. The summary streams through the usual events, ending
	 * in 'done' or 'error'. Resolves to whether the conversation was
	 * compacted; if cancelled or failed, it is left as it was.
	 */
	async compact(): Promise<boolean> {
		this.cancel();
		const controller = new AbortController();
		this.abortController = controller;

		let compacted = false;
		await this.afterInFlight(async () => {
			compacted = await this.runCompact(controller);
		});
		return compacted;
	}

	/** Abort the in-flight request, if any. */
	cancel(): void {
		this.abortController?.abort();
		this.abortController = null;
	}

	// ---- main entry point ---------------------------------------------------

	/**
	 * Sends a user turn and streams the assistant response via events.
	 * Resolves when the stream completes (or errors — errors are also
	 * emitted as 'error' events rather than thrown).
	 */
	async send(opts: SendOptions): Promise<void> {
		this.cancel();
		const controller = new AbortController();
		this.abortController = controller;

		await this.afterInFlight(() => this.runTurn(opts, controller));
	}

	/**
	 * Runs work that changes history, one piece at a time. A cancelled send
	 * may still be settling (e.g. recording a tool result once its approval
	 * card closes), so wait for it: its messages land in history first.
	 */
	private async afterInFlight(work: () => Promise<void>): Promise<void> {
		const previous = this.inFlight;
		const current = (async () => {
			await previous;
			await work();
		})();
		this.inFlight = current;
		try {
			await current;
		} finally {
			if (this.inFlight === current) this.inFlight = null;
		}
	}

	/**
	 * One user turn: the tool loop plus history bookkeeping. However the turn
	 * ends, history is left valid to send again: every tool call has a
	 * result, and a turn the model never replied to is removed.
	 */
	private async runTurn(opts: SendOptions, controller: AbortController): Promise<void> {
		const turnStart = this.history.length;
		let hitToolLimit = false;
		// Whether an earlier pass of this reply said something.
		let replyHasText = false;

		const userMessage: ChatMessage = {
			role: 'user',
			content: composeUserContent(opts.text, opts.attachments),
		};
		if (opts.attachments && opts.attachments.length > 0) {
			userMessage.source = {
				text: opts.text,
				attachmentNames: opts.attachments.map((a) => a.name ?? a.kind),
			};
		}
		this.history.push(userMessage);

		const maxIterations = this.options.maxToolIterations ?? 5;
		this.lastUsage = undefined;

		try {
			// Tool loop: each pass streams one assistant turn. If the model
			// requested tool calls and an executor is set, run them, append
			// the results to history, and stream again — up to maxIterations.
			for (let iteration = 0; ; iteration++) {
				const { assistantText, toolCalls, stopReason } =
					await this.streamTurn(controller, { continuesReply: replyHasText });
				replyHasText ||= assistantText.trim() !== '';

				const message: ChatMessage = { role: 'assistant', content: assistantText };
				if (toolCalls.length > 0) message.toolCalls = toolCalls;
				this.history.push(message);

				if (stopReason === 'aborted') {
					this.emit({ type: 'done', message, usage: this.lastUsage });
					break;
				}

				if (toolCalls.length === 0 || !this.toolExecutor) {
					this.emit({ type: 'done', message, usage: this.lastUsage });
					break;
				}

				if (iteration >= maxIterations) {
					// Out of tool rounds: tell the model so, then ask once more
					// with tools switched off so it answers with what it has.
					hitToolLimit = true;
					this.answerOpenToolCalls(turnStart, TOOL_LIMIT_REASON);
					const final = await this.streamTurn(controller, {
						toolChoice: 'none',
						continuesReply: replyHasText,
					});
					const finalMessage: ChatMessage = { role: 'assistant', content: final.assistantText };
					if (final.toolCalls.length > 0) finalMessage.toolCalls = final.toolCalls;
					this.history.push(finalMessage);

					if (final.stopReason === 'aborted' || final.toolCalls.length === 0) {
						this.emit({ type: 'done', message: finalMessage, usage: this.lastUsage });
					} else {
						// The server ignored tool_choice and asked for more tools.
						this.emit({
							type: 'error',
							error: new Error(
								`Stopped after ${maxIterations} tool-call iterations without a final answer.`
							),
						});
					}
					break;
				}

				// Execute each requested tool and feed results back as a
				// single 'tool' message per call (OpenAI-compatible format).
				for (const call of toolCalls) {
					// Cancelled (e.g. while an approval card was open): don't
					// run the remaining calls.
					if (controller.signal.aborted) break;
					let result: ToolResult;
					try {
						result = await this.toolExecutor(call, controller.signal);
					} catch (err) {
						result = {
							callId: call.id,
							name: call.name,
							content: err instanceof Error ? err.message : String(err),
							isError: true,
						};
					}
					this.emit({ type: 'toolResult', result });
					this.history.push({
						role: 'tool',
						content: result.content,
						name: result.name,
						toolCallId: result.callId,
					});
				}

				// A cancel during tool execution ends the turn here, rather
				// than sending the results back for another model turn.
				if (controller.signal.aborted) {
					this.emit({ type: 'done', message, usage: this.lastUsage });
					break;
				}
			}
		} catch (err) {
			const error =
				err instanceof Error ? err : new Error(String(err));
			// The model never replied: drop the user message so a retry
			// doesn't send two user messages in a row.
			if (this.history.length === turnStart + 1) {
				this.history.splice(turnStart);
			}
			this.emit({ type: 'error', error });
		} finally {
			const reason = controller.signal.aborted
				? 'the request was cancelled'
				: hitToolLimit
					? TOOL_LIMIT_REASON
					: 'the request failed';
			this.answerOpenToolCalls(turnStart, reason);
			if (this.abortController === controller) {
				this.abortController = null;
			}
			this.emit({ type: 'settled', compacted: false });
		}
	}

	private async runCompact(controller: AbortController): Promise<boolean> {
		if (this.history.length === 0) return false;
		this.lastUsage = undefined;
		const request: ChatMessage = { role: 'user', content: COMPACT_PROMPT };
		try {
			const { assistantText, stopReason } = await this.streamTurn(controller, {
				toolChoice: 'none',
				extraMessages: [request],
				// A summary cut short by the user's reply limit would lose context.
				noMaxTokens: true,
			});
			const message: ChatMessage = { role: 'assistant', content: assistantText };
			if (stopReason === 'completed') {
				if (!assistantText.trim()) {
					throw new Error('The model returned an empty summary, so the conversation was not compacted.');
				}
				this.compacted.push(...this.history);
				this.history.splice(0, this.history.length, request, message);
			}
			this.emit({ type: 'done', message, usage: this.lastUsage });
			if (stopReason !== 'completed') return false;
			this.emit({ type: 'settled', compacted: true });
			return true;
		} catch (err) {
			this.emit({ type: 'error', error: err instanceof Error ? err : new Error(String(err)) });
			return false;
		} finally {
			if (this.abortController === controller) this.abortController = null;
		}
	}

	/**
	 * Gives every tool call from this turn that has no result a "Not run"
	 * result. Servers reject (or models get confused by) a tool call that
	 * is never answered. Only the turn's last assistant message can have
	 * unanswered calls: earlier ones were all run before the loop went on.
	 */
	private answerOpenToolCalls(turnStart: number, reason: string): void {
		let lastAssistant = -1;
		for (let i = this.history.length - 1; i >= turnStart; i--) {
			if (this.history[i].role === 'assistant') {
				lastAssistant = i;
				break;
			}
		}
		const calls = lastAssistant === -1 ? undefined : this.history[lastAssistant].toolCalls;
		if (!calls) return;

		const answered = new Set(
			this.history.slice(lastAssistant + 1).map((m) => m.toolCallId)
		);
		for (const call of calls) {
			if (answered.has(call.id)) continue;
			this.history.push({
				role: 'tool',
				content: `Not run: ${reason}.`,
				name: call.name,
				toolCallId: call.id,
			});
		}
	}

	/**
	 * Streams one assistant turn: emits token/toolCall deltas and returns
	 * the assembled text plus accumulated tool calls. Resolves early (with
	 * stopReason 'aborted') if the request is cancelled mid-stream.
	 */
	private async streamTurn(
		controller: AbortController,
		opts: {
			toolChoice?: 'none';
			extraMessages?: ChatMessage[];
			noMaxTokens?: boolean;
			/** Text before this turn's tools is on screen: start a new paragraph. */
			continuesReply?: boolean;
		} = {}
	): Promise<{
		assistantText: string;
		toolCalls: ToolCall[];
		stopReason: 'completed' | 'aborted';
	}> {
		const messages: ChatMessage[] = [
			{ role: 'system', content: this.getSystemPrompt() },
			...this.history,
			...(opts.extraMessages ?? []),
		];

		const stream = streamChatCompletion(
			{
				endpoint: this.options.endpoint,
				headers: this.options.headers,
				fetch: this.options.fetch,
			},
			{
				messages,
				model: this.options.model,
				temperature: this.options.temperature,
				maxTokens: opts.noMaxTokens ? undefined : this.options.maxTokens,
				signal: controller.signal,
				tools: this.toolRegistry?.getSchemas(),
				toolChoice: opts.toolChoice,
			}
		);

		const accumulator = new ToolCallAccumulator();
		let assistantText = '';

		try {
			for await (const chunk of stream) {
				if (chunk.reasoning) {
					// Reasoning models stream thinking separately; forward it so
					// adapters can show progress. Not part of the reply text.
					this.emit({ type: 'reasoning', token: chunk.reasoning });
				}
				if (chunk.content) {
					if (opts.continuesReply && !assistantText) this.emit({ type: 'token', token: '\n\n' });
					assistantText += chunk.content;
					this.emit({ type: 'token', token: chunk.content });
				}
				if (chunk.toolCallDeltas) {
					for (const delta of chunk.toolCallDeltas) {
						const call = accumulator.add(delta);
						this.emit({
							type: 'toolCall',
							id: call.id,
							name: call.name,
							arguments: call.arguments,
						});
					}
				}
				if (chunk.usage) this.lastUsage = chunk.usage;
				if (chunk.done) break;
			}
		} catch (err) {
			// A cancel surfaces as a failed read; keep what streamed so far.
			if (!controller.signal.aborted) throw err;
		}

		const aborted = controller.signal.aborted;
		return {
			assistantText,
			// Calls cut off mid-stream have partial arguments and won't be run.
			toolCalls: aborted ? [] : accumulator.getCalls(),
			stopReason: aborted ? 'aborted' : 'completed',
		};
	}
}
