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
import { replyStats, RequestStats } from './replyStats';
import type { ConversationState } from './conversation';
import { buildSystemPrompt } from './systemPrompt';
import { streamChatCompletion, UnreadableToolCallError } from './transport';
import type { ToolExecutor, ToolRegistry } from './tools';
import {
	ChatMessage,
	ClientSettings,
	composeUserContent,
	CoreEvent,
	CoreEventName,
	CoreListener,
	DEFAULT_SYSTEM_PROMPT,
	formatToolArguments,
	LocaiClientOptions,
	SendOptions,
	ToolCall,
	ToolCallAccumulator,
	ToolResult,
} from './types';

/** Result given to tool calls skipped because the tool-call limit was hit. */
const TOOL_LIMIT_REASON = 'the tool-call limit was reached. Answer with what you have so far';

/** Result given to a call identical to one that has just failed. */
const REPEATED_CALL_RESULT =
	'Not run: this exact call has already failed. Do not send it again. Try something different, or tell the user what is stopping you.';

/**
 * Rounds of nothing but repeated failed calls before tools are switched off.
 * Small models can ignore REPEATED_CALL_RESULT, so telling them isn't enough.
 */
const MAX_REPEATED_ROUNDS = 2;

/** Requests for one reply before giving up on a model whose tool calls the server can't read. */
const MAX_UNREADABLE_CALLS = 3;

/** Result given to the last of those calls, when tools are switched off. */
const REPEATED_CALLS_REASON =
	'this exact call has already failed, and tools are now switched off. Tell the user in plain words what you have done and what is stopping you';

/** Identifies a call by its tool and arguments, however the JSON is spaced. */
function callKey(call: ToolCall): string {
	return `${call.name} ${formatToolArguments(call.arguments)}`;
}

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
	/** One entry per request made for the current reply. */
	private requestStats: RequestStats[] = [];
	/** Whether an earlier request of the current reply included thinking. */
	private replyHasThinking = false;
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
			acceptsImages: settings.acceptsImages,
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
		/** Why calls left open at the end weren't run, if tools were switched off. */
		let toolsOffReason: string | undefined;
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
			const images = opts.attachments.filter((a) => a.kind === 'image').map((a) => a.content);
			if (images.length > 0) userMessage.images = images;
		}
		this.history.push(userMessage);

		const maxIterations = this.options.maxToolIterations ?? 5;
		// Calls that have failed since any call last succeeded. A success may
		// have changed something, making them worth trying again.
		const failedCalls = new Set<string>();
		let repeatedRounds = 0;
		this.lastUsage = undefined;
		this.requestStats = [];
		this.replyHasThinking = false;

		try {
			// Tool loop: each pass streams one assistant turn. If the model
			// requested tool calls and an executor is set, run them, append
			// the results to history, and stream again — up to maxIterations.
			for (let iteration = 0; ; iteration++) {
				const { assistantText, toolCalls, stopReason } =
					await this.streamReadableTurn(controller, replyHasText);
				replyHasText ||= assistantText.trim() !== '';

				const message: ChatMessage = { role: 'assistant', content: assistantText };
				if (toolCalls.length > 0) message.toolCalls = toolCalls;
				this.history.push(message);

				if (stopReason === 'aborted') {
					this.finish(message);
					break;
				}

				if (toolCalls.length === 0 || !this.toolExecutor) {
					this.finish(message, stopReason === 'cutOff');
					break;
				}

				const onlyRepeats = toolCalls.every((call) => failedCalls.has(callKey(call)));
				repeatedRounds = onlyRepeats ? repeatedRounds + 1 : 0;

				if (iteration >= maxIterations || repeatedRounds >= MAX_REPEATED_ROUNDS) {
					// Out of tool rounds, or stuck: tell the model so, then ask once
					// more with tools switched off so it answers with what it has.
					const outOfRounds = iteration >= maxIterations;
					toolsOffReason = outOfRounds ? TOOL_LIMIT_REASON : REPEATED_CALLS_REASON;
					this.answerOpenToolCalls(turnStart, toolsOffReason);
					await this.answerWithoutTools(
						controller,
						replyHasText,
						outOfRounds
							? `Stopped after ${maxIterations} tool-call iterations without a final answer.`
							: 'Stopped because the model kept repeating a tool call that had failed.'
					);
					break;
				}

				// Execute each requested tool and feed results back as a
				// single 'tool' message per call (OpenAI-compatible format).
				for (const call of toolCalls) {
					// Cancelled (e.g. while an approval card was open): don't
					// run the remaining calls.
					if (controller.signal.aborted) break;
					let result: ToolResult;
					if (failedCalls.has(callKey(call))) {
						result = { callId: call.id, name: call.name, content: REPEATED_CALL_RESULT, isError: true };
					} else {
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
						if (result.isError) failedCalls.add(callKey(call));
						else failedCalls.clear();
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
					this.finish(message);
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
				: toolsOffReason ?? 'the request failed';
			this.answerOpenToolCalls(turnStart, reason);
			if (this.abortController === controller) {
				this.abortController = null;
			}
			this.emit({ type: 'settled', compacted: false });
		}
	}

	/**
	 * Streams one turn, asking again if the server couldn't read the model's
	 * tool call. Small models slip up now and then, and rarely twice running.
	 */
	private async streamReadableTurn(controller: AbortController, continuesReply: boolean) {
		for (let attempt = 1; ; attempt++) {
			try {
				// Text from a failed attempt stays on screen, so start a new paragraph.
				return await this.streamTurn(controller, { continuesReply: continuesReply || attempt > 1 });
			} catch (err) {
				if (!(err instanceof UnreadableToolCallError)) throw err;
				if (attempt >= MAX_UNREADABLE_CALLS) {
					throw new Error(
						`The model wrote a tool call the server couldn't read, ${attempt} times in a row. Try again, or put it another way. The server said: ${err.message}`
					);
				}
			}
		}
	}

	/**
	 * Ends a turn by asking for an answer with tools switched off. Some servers
	 * ignore that; if the model still asks for tools, `failure` is reported.
	 */
	private async answerWithoutTools(
		controller: AbortController,
		continuesReply: boolean,
		failure: string
	): Promise<void> {
		const { assistantText, toolCalls, stopReason } = await this.streamTurn(controller, {
			toolChoice: 'none',
			continuesReply,
		});
		const message: ChatMessage = { role: 'assistant', content: assistantText };
		if (toolCalls.length > 0) message.toolCalls = toolCalls;
		this.history.push(message);

		if (stopReason === 'aborted' || toolCalls.length === 0) {
			this.finish(message, stopReason === 'cutOff');
		} else {
			this.emit({ type: 'error', error: new Error(failure) });
		}
	}

	/** Reports the end of a reply, with what it took. */
	private finish(message: ChatMessage, cutOff = false): void {
		const stats = replyStats(this.requestStats);
		if (stats) message.stats = stats;
		this.emit({ type: 'done', message, usage: this.lastUsage, cutOff });
	}

	private async runCompact(controller: AbortController): Promise<boolean> {
		if (this.history.length === 0) return false;
		this.lastUsage = undefined;
		this.requestStats = [];
		this.replyHasThinking = false;
		const request: ChatMessage = { role: 'user', content: COMPACT_PROMPT };
		try {
			const { assistantText, stopReason } = await this.streamTurn(controller, {
				toolChoice: 'none',
				extraMessages: [request],
				// A summary cut short by the user's reply limit would lose context.
				noMaxTokens: true,
			});
			if (stopReason === 'cutOff') {
				throw new Error(
					'The summary ran out of room, so the conversation was not compacted. Start a new chat, or restart your server with a larger context.'
				);
			}
			const message: ChatMessage = { role: 'assistant', content: assistantText };
			if (stopReason === 'completed') {
				if (!assistantText.trim()) {
					throw new Error('The model returned an empty summary, so the conversation was not compacted.');
				}
				this.compacted.push(...this.history);
				this.history.splice(0, this.history.length, request, message);
			}
			this.finish(message);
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
	 * stopReason 'aborted') if the request is cancelled mid-stream; 'cutOff'
	 * means the server ran out of tokens before the reply was finished.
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
		stopReason: 'completed' | 'cutOff' | 'aborted';
	}> {
		const messages: ChatMessage[] = [
			{ role: 'system', content: this.getSystemPrompt() },
			...this.history,
			...(opts.extraMessages ?? []),
		];

		const started = Date.now();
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
				acceptsImages: this.options.acceptsImages,
			}
		);

		const accumulator = new ToolCallAccumulator();
		let assistantText = '';
		let ended = false;
		let cutOff = false;
		let hasThinking = false;
		let tokens: number | undefined;
		let writingMs: number | undefined;
		let firstOutput: number | undefined;
		let lastOutput: number | undefined;

		try {
			for await (const chunk of stream) {
				if (chunk.reasoning) {
					// Reasoning models stream thinking separately; forward it so
					// adapters can show progress. Not part of the reply text.
					// Thinking from before this turn's tools gets its own paragraph.
					if (this.replyHasThinking && !hasThinking) this.emit({ type: 'reasoning', token: '\n\n' });
					hasThinking = true;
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
				if (chunk.content || chunk.reasoning || chunk.toolCallDeltas) {
					lastOutput = Date.now();
					firstOutput ??= lastOutput;
				}
				if (chunk.usage) {
					this.lastUsage = chunk.usage;
					tokens = chunk.usage.completionTokens;
				}
				writingMs = chunk.writingMs ?? writingMs;
				if (chunk.finishReason) ended = true;
				if (chunk.finishReason === 'length') cutOff = true;
				if (chunk.done) {
					ended = true;
					break;
				}
			}
		} catch (err) {
			// A cancel surfaces as a failed read; keep what streamed so far.
			if (!controller.signal.aborted) throw err;
		} finally {
			this.replyHasThinking ||= hasThinking;
		}
		if (!ended && !controller.signal.aborted) {
			throw new Error('The server closed the connection before finishing its reply. Check that it is still running, then try again.');
		}

		// 0 when the reply came in one piece, which says nothing about speed.
		writingMs ??= (lastOutput ?? 0) - (firstOutput ?? 0) || undefined;
		this.requestStats.push({ tokens, totalMs: Date.now() - started, writingMs });

		const aborted = controller.signal.aborted;
		return {
			assistantText,
			// Calls cut off mid-stream may have partial arguments, so none are run.
			toolCalls: aborted || cutOff ? [] : accumulator.getCalls(),
			stopReason: aborted ? 'aborted' : cutOff ? 'cutOff' : 'completed',
		};
	}
}
