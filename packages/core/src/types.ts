/**
 * Core message/history model and public event types.
 * Pure TypeScript — no IDE or DOM imports allowed in this package.
 */

import type { ReplyStats } from './replyStats';

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
	role: Role;
	content: string;
	/** For a user message: attached images, as data URLs. */
	images?: string[];
	/** Optional attachment metadata (e.g. file references). Stage 3+. */
	name?: string;
	/** For role 'assistant': tool calls the model requested this turn. */
	toolCalls?: ToolCall[];
	/** For role 'tool': id of the tool call this message answers. */
	toolCallId?: string;
	/**
	 * For a user message with attachments: what the user typed and what they
	 * attached, since `content` has attached text inlined. Not sent.
	 */
	source?: { text: string; attachmentNames: string[] };
	/** For the message that ends a reply: what the whole reply took. Not sent. */
	stats?: ReplyStats;
}

/** Outcome of executing one tool call, fed back to the model. */
export interface ToolResult {
	/** id of the ToolCall this result answers. */
	callId: string;
	/** Tool name (for display / the tool message's name field). */
	name: string;
	/** Result content sent back to the model (often JSON). */
	content: string;
	/** True when execution failed; the model should see this as an error. */
	isError: boolean;
}

export interface SendOptions {
	/** User text for this turn. */
	text: string;
	/** Files and selections go into the message's text; images go beside it. */
	attachments?: Attachment[];
}

export interface Attachment {
	/** e.g. "file" | "selection" | "image" */
	kind: string;
	/** Display name, e.g. a file path. */
	name?: string;
	/** Raw content to inject into the prompt; for an image, a data URL (see isImageUrl). */
	content: string;
}

/** PNG and JPEG are the formats every server that accepts images can read. */
const IMAGE_URL = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;

export function isImageUrl(value: unknown): value is string {
	return typeof value === 'string' && IMAGE_URL.test(value);
}

/**
 * Renders a user turn (text + attachments) into a single content string
 * for the OpenAI-compatible chat format. Text-only turns are unchanged, and
 * images are left out: they are sent separately.
 */
export function composeUserContent(
	text: string,
	attachments?: Attachment[]
): string {
	if (!attachments || attachments.length === 0) return text;
	const parts = [text];
	for (const att of attachments) {
		if (att.kind === 'image') continue;
		const label = att.name ? `${att.kind}: ${att.name}` : att.kind;
		parts.push(
			`\n\n--- Attachment (${label}) ---\n${att.content}\n--- End attachment ---`
		);
	}
	return parts.join('\n');
}

export interface TokenEvent {
	type: 'token';
	token: string;
}

export interface ReasoningEvent {
	type: 'reasoning';
	/** Delta of the model's hidden reasoning/thinking text. */
	token: string;
}

export interface ToolCallEvent {
	type: 'toolCall';
	id: string;
	name: string;
	/** Raw JSON arguments string (streamed incrementally). */
	arguments: string;
}

/** A tool call reassembled from streamed deltas. */
export interface ToolCall {
	id: string;
	name: string;
	/** Complete raw JSON arguments string. */
	arguments: string;
}

/**
 * Merges streamed tool-call deltas into complete ToolCall objects.
 *
 * OpenAI-compatible servers stream tool calls in fragments: the id and
 * name usually arrive on the first delta for a call, while `arguments`
 * arrives in many small JSON chunks. For parallel calls, each delta also
 * carries an `index` identifying which call it belongs to.
 *
 * Matching order: `index` (stable per-call discriminator, present for
 * parallel calls) → `id` (unique call id) → most recent call (legacy
 * fallback for servers that send neither). This prevents parallel calls
 * from being merged into one malformed call.
 */
export class ToolCallAccumulator {
	/** Calls keyed by their index within the turn (when the server sends it). */
	private readonly byIndex = new Map<number, ToolCall>();
	/** Calls in arrival order, for servers that don't send index. */
	private readonly ordered: ToolCall[] = [];

	/** Record one streamed delta; returns the updated call snapshot. */
	add(delta: {
		index?: number;
		id?: string;
		name?: string;
		arguments?: string;
	}): ToolCall {
		let call: ToolCall | undefined;

		if (delta.index !== undefined) {
			call = this.byIndex.get(delta.index);
			if (!call) {
				call = { id: delta.id ?? '', name: '', arguments: '' };
				this.byIndex.set(delta.index, call);
				this.ordered.push(call);
			}
		} else if (delta.id) {
			call = this.ordered.find((c) => c.id === delta.id);
			if (!call) {
				call = { id: delta.id, name: '', arguments: '' };
				this.ordered.push(call);
			}
		} else {
			call = this.ordered.length > 0 ? this.ordered[this.ordered.length - 1] : undefined;
			if (!call) {
				call = { id: '', name: '', arguments: '' };
				this.ordered.push(call);
			}
		}

		if (delta.id) call.id = delta.id;
		if (delta.name) call.name += delta.name;
		if (delta.arguments) call.arguments += delta.arguments;
		return { ...call };
	}

	/** All calls recorded so far, in arrival order. */
	getCalls(): ToolCall[] {
		return this.ordered.map((c) => ({ ...c }));
	}

	reset(): void {
		this.byIndex.clear();
		this.ordered.length = 0;
	}
}

/**
 * Pretty-prints a raw tool-call arguments string for display.
 * Falls back to the raw string when it isn't valid JSON.
 */
export function formatToolArguments(args: string): string {
	try {
		return JSON.stringify(JSON.parse(args), null, 2);
	} catch {
		return args;
	}
}

export interface DoneEvent {
	type: 'done';
	/** Full assistant message as streamed. */
	message: ChatMessage;
	usage?: Usage;
	/** The server ran out of tokens before the reply was finished. */
	cutOff: boolean;
}

export interface ToolResultEvent {
	type: 'toolResult';
	result: ToolResult;
}

export interface ErrorEvent {
	type: 'error';
	error: Error;
}

/**
 * A turn or compact() has finished and history is complete, so this is the
 * moment to save it. Follows 'done' or 'error'.
 */
export interface SettledEvent {
	type: 'settled';
	/** Whether the conversation was just replaced by a summary. */
	compacted: boolean;
}

export interface Usage {
	promptTokens?: number;
	completionTokens?: number;
}

export type CoreEvent =
	| TokenEvent
	| ReasoningEvent
	| ToolCallEvent
	| ToolResultEvent
	| DoneEvent
	| ErrorEvent
	| SettledEvent;

export type CoreEventName = CoreEvent['type'];

export type CoreListener = (event: CoreEvent) => void;

/** Instructions a project keeps for AI agents, e.g. in AGENTS.md. */
export interface ProjectInstructions {
	/** Where they came from, as the model should see it. */
	source: string;
	text: string;
}

export interface LocaiClientOptions {
	/** OpenAI-compatible chat completions endpoint. */
	endpoint: string;
	/** Model name to request. Empty leaves it to the server. */
	model: string;
	/** System prompt. Defaults to DEFAULT_SYSTEM_PROMPT. */
	systemPrompt?: string;
	/** The project's own instructions, added after the system prompt. */
	projectInstructions?: ProjectInstructions;
	/** Tells the model to propose a plan. Offering only read-only tools is the adapter's job. */
	planMode?: boolean;
	/** False if the model can't see images; earlier ones are then left out. Undefined = not known. */
	acceptsImages?: boolean;
	/** Sampling temperature. */
	temperature?: number;
	/** Max tokens to generate (0/undefined = server default). */
	maxTokens?: number;
	/** Extra request headers. */
	headers?: Record<string, string>;
	/** fetch implementation override (for tests / proxies). Defaults to global fetch. */
	fetch?: typeof fetch;
	/**
	 * Maximum tool-execution round-trips per send() before the loop stops
	 * and reports an error. Guards against models that keep requesting
	 * tools forever. Defaults to 5.
	 */
	maxToolIterations?: number;
	/**
	 * Called when an event listener throws. The error is caught so one
	 * faulty listener can't break the stream; this is where to log it.
	 */
	onListenerError?: (error: unknown) => void;
}

/** The request settings an IDE lets the user change while a client is in use. */
export type ClientSettings = Pick<
	LocaiClientOptions,
	'endpoint' | 'model' | 'systemPrompt' | 'projectInstructions' | 'planMode' | 'acceptsImages' | 'temperature' | 'maxTokens' | 'maxToolIterations'
>;

/**
 * Sensible verbose default system prompt.
 * Kept stable across turns so llama.cpp's prompt cache can hit —
 * adapters should override only via an explicit settings key.
 */
export const DEFAULT_SYSTEM_PROMPT = `You are locai, a precise and thorough AI programming assistant running locally on the user's machine.

Guidelines:
- Answer directly and completely. Prefer working code over prose when code answers the question.
- When you propose changes, show the exact code and where it belongs.
- If a request is ambiguous, state your assumption explicitly and proceed with the most reasonable interpretation.
- Never invent APIs, file paths, or library behavior. If you are unsure, say so.
- Keep responses focused; avoid filler, apologies, and restating the question.
- Use Markdown formatting for code and structure.
- When the user asks about the workspace, repository, or project, actually inspect it with the available tools (list_directory, read_file, grep) before answering — do not answer from memory or guess the structure.`;
