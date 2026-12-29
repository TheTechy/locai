/**
 * Transport: OpenAI-compatible HTTP + SSE.
 * Pure HTTP — no IDE deps. Handles streaming, SSE parsing, and aborts.
 */

import type { ChatMessage, Usage } from './types';

export interface TransportChunk {
	/** Delta content token, if any. */
	content?: string;
	/**
	 * Delta of the model's hidden reasoning/thinking text, when the server
	 * streams it separately (`delta.reasoning_content` or `delta.reasoning` from reasoning
	 * models). Kept apart from `content` so UIs can render it dimmed.
	 */
	reasoning?: string;
	/**
	 * Raw tool-call deltas. A single SSE chunk may carry deltas for several
	 * parallel tool calls (OpenAI-compatible servers send them as separate
	 * entries in `tool_calls`, each with its own `index`). One entry per call.
	 */
	toolCallDeltas?: ToolCallDelta[];
	usage?: Usage;
	/** Milliseconds the server spent writing the reply, if it says (llama.cpp does). */
	writingMs?: number;
	/** Why the server ended the reply, on its last chunk. 'length' = it ran out of tokens. */
	finishReason?: string;
	done: boolean;
}

/**
 * One tool-call delta. `index` is the stable per-call discriminator sent by
 * OpenAI-compatible servers for parallel calls; `id`/`name`/`arguments` are
 * the fragments themselves.
 */
export interface ToolCallDelta {
	/** Position of this call within the turn's tool_calls array, when sent. */
	index?: number;
	id?: string;
	name?: string;
	arguments?: string;
}

export interface TransportRequest {
	messages: ChatMessage[];
	/** Empty = not sent; servers with one model loaded use that. */
	model: string;
	temperature?: number;
	maxTokens?: number;
	signal?: AbortSignal;
	/**
	 * OpenAI-compatible tool schemas to offer the model. Omitted from the
	 * request body entirely when empty, so prompt caching is unaffected
	 * for tool-less conversations.
	 */
	tools?: ToolSchema[];
	/**
	 * 'none' tells the model it must answer in text, not call tools (used
	 * for the final pass when the tool-call limit is reached). Omitted from
	 * the request when unset, leaving the choice to the model.
	 */
	toolChoice?: 'none';
	/** False replaces images with a note, as the server would refuse the request. */
	acceptsImages?: boolean;
}

/** OpenAI-compatible function tool schema. */
export interface ToolSchema {
	type: 'function';
	function: {
		name: string;
		description?: string;
		/** JSON Schema for the function's parameters. */
		parameters?: Record<string, unknown>;
	};
}

export interface TransportOptions {
	endpoint: string;
	headers?: Record<string, string>;
	fetch?: typeof fetch;
	/**
	 * Milliseconds to wait for the server to start replying. Defaults to 10
	 * minutes: some servers load the model first, which can take minutes. A
	 * server that can't be reached should be caught sooner, by `fetch`.
	 */
	responseTimeoutMs?: number;
}

/**
 * POSTs to /v1/chat/completions with stream: true and yields parsed
 * SSE chunks. Throws on non-2xx responses.
 */
export async function* streamChatCompletion(
	opts: TransportOptions,
	req: TransportRequest
): AsyncGenerator<TransportChunk, void, void> {
	const doFetch = opts.fetch ?? globalThis.fetch;
	const url = joinEndpoint(opts.endpoint);
	const responseTimeoutMs = opts.responseTimeoutMs ?? 10 * 60_000;

	// Combine the caller's abort signal with a timeout, so a server that never
	// replies surfaces as an error instead of an infinite spinner.
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), responseTimeoutMs);
	// The caller's cancel must reach the request for the whole stream, not
	// just until headers arrive, or a cancelled reply keeps generating.
	const onExternalAbort = () => controller.abort();
	if (req.signal?.aborted) controller.abort();
	req.signal?.addEventListener('abort', onExternalAbort, { once: true });

	try {
		let res: Response;
		try {
			res = await doFetch(url, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					...opts.headers,
				},
				body: JSON.stringify({
					model: req.model || undefined,
					messages: req.messages.map((message) => toWireMessage(message, req.acceptsImages)),
					stream: true,
					// Servers leave token usage out of streamed replies unless asked.
					stream_options: { include_usage: true },
					temperature: req.temperature,
					max_tokens: req.maxTokens || undefined,
					...(req.tools && req.tools.length > 0 ? { tools: req.tools } : {}),
					...(req.toolChoice ? { tool_choice: req.toolChoice } : {}),
				}),
				signal: controller.signal,
			});
		} catch (err) {
			// Distinguish our timeout from the caller's cancel and real network
			// errors so the UI can show something useful.
			if (controller.signal.aborted && !req.signal?.aborted) {
				throw new Error(
					`LLM endpoint did not start replying within ${responseTimeoutMs / 60_000} minutes (${url}). Is the server still working?`
				);
			}
			// A cancel is handled by the caller; leave it as it is.
			if (req.signal?.aborted) throw err;
			throw new Error(
				`Could not reach the LLM endpoint at ${url}: ${describeNetworkError(err)}. Check the locai.endpoint setting and that the server is running.`,
				{ cause: err }
			);
		} finally {
			// The timeout bounds time-to-headers only; slow generations are fine.
			clearTimeout(timeout);
		}

		if (!res.ok) {
			const body = await safeText(res);
			throw new Error(`LLM endpoint returned ${res.status}: ${body}`);
		}
		if (!res.body) {
			throw new Error('LLM endpoint returned no body');
		}

		yield* parseSSE(res.body);
	} finally {
		req.signal?.removeEventListener('abort', onExternalAbort);
	}
}

/**
 * Converts core's camelCase history message to the OpenAI-compatible wire
 * shape. Without this, servers never see which tools the model called
 * (`tool_calls`) or which call a tool result answers (`tool_call_id`).
 */
function toWireMessage(message: ChatMessage, acceptsImages = true): Record<string, unknown> {
	const wire: Record<string, unknown> = {
		role: message.role,
		content: message.images ? contentWithImages(message.content, message.images, acceptsImages) : message.content,
	};
	if (message.name !== undefined) wire.name = message.name;
	if (message.toolCalls && message.toolCalls.length > 0) {
		wire.tool_calls = message.toolCalls.map((call) => ({
			id: call.id,
			type: 'function',
			function: { name: call.name, arguments: call.arguments },
		}));
	}
	if (message.toolCallId !== undefined) wire.tool_call_id = message.toolCallId;
	return wire;
}

/** Images go first: models are commonly trained to see the image, then the question. */
function contentWithImages(text: string, images: string[], acceptsImages: boolean): unknown {
	if (!acceptsImages) {
		return `${text}\n\n[${images.length} attached image(s) left out: the current model cannot see images]`.trim();
	}
	return [
		...images.map((url) => ({ type: 'image_url', image_url: { url } })),
		...(text ? [{ type: 'text', text }] : []),
	];
}

/**
 * A readable reason for a failed connection. Node reports "localhost refused
 * on both IPv4 and IPv6" as an AggregateError with an empty message and the
 * real reasons nested inside; other errors can also have an empty message
 * but a useful `code` (ENOTFOUND, ECONNRESET, ...).
 */
export function describeNetworkError(err: unknown): string {
	if (err instanceof AggregateError && err.errors.length > 0) {
		return err.errors.map(describeNetworkError).join('; ');
	}
	if (err instanceof Error) {
		return err.message || (err as { code?: string }).code || err.name;
	}
	return String(err);
}

/** Accepts either a full URL or a base URL; appends /v1/chat/completions if needed. */
export function joinEndpoint(endpoint: string): string {
	if (/\/v\d+\/chat\/completions\/?$/.test(endpoint)) return endpoint;
	return endpoint.replace(/\/+$/, '') + '/v1/chat/completions';
}

async function safeText(res: Response): Promise<string> {
	try {
		return (await res.text()).slice(0, 500);
	} catch {
		return '<unreadable body>';
	}
}

/** Parses an SSE byte stream into transport chunks. */
async function* parseSSE(
	body: ReadableStream<Uint8Array>
): AsyncGenerator<TransportChunk, void, void> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';

	try {
		while (true) {
			const { done, value } = await readBody(reader);
			if (done) break;
			buffer += decoder.decode(value, { stream: true });

			// SSE events are separated by a blank line.
			let sep: number;
			while ((sep = indexOfEventSeparator(buffer)) !== -1) {
				const rawEvent = buffer.slice(0, sep);
				buffer = buffer.slice(sep + eventSeparatorLength(buffer, sep));
				const chunk = parseEvent(rawEvent);
				if (chunk) yield chunk;
			}
		}
		// Some servers leave out the blank line after the last event.
		const last = parseEvent(buffer);
		if (last) yield last;
	} finally {
		reader.releaseLock();
	}
}

async function readBody(reader: ReadableStreamDefaultReader<Uint8Array>) {
	try {
		return await reader.read();
	} catch (err) {
		throw new Error(
			`The connection to the server was lost before it finished its reply: ${describeNetworkError(err)}`,
			{ cause: err }
		);
	}
}

function indexOfEventSeparator(buffer: string): number {
	const a = buffer.indexOf('\n\n');
	const b = buffer.indexOf('\r\n\r\n');
	if (a === -1) return b;
	if (b === -1) return a;
	return Math.min(a, b);
}

function eventSeparatorLength(buffer: string, sep: number): number {
	return buffer.startsWith('\r\n', sep) ? 4 : 2;
}

function parseEvent(rawEvent: string): TransportChunk | null {
	const dataLines: string[] = [];
	for (const line of rawEvent.split(/\r?\n/)) {
		if (line.startsWith('data:')) {
			dataLines.push(line.slice(5).trimStart());
		}
	}
	if (dataLines.length === 0) return null;
	const data = dataLines.join('\n');
	if (data === '[DONE]') {
		return { done: true };
	}

	let json: unknown;
	try {
		json = JSON.parse(data);
	} catch {
		return null; // skip malformed keep-alive/comment payloads
	}

	return chunkFromCompletion(json);
}

/** The server couldn't make sense of a tool call the model wrote. */
export class UnreadableToolCallError extends Error {}

function describeServerError(error: unknown): string {
	const message = typeof error === 'object' ? (error as { message?: unknown }).message : error;
	return (typeof message === 'string' && message ? message : JSON.stringify(error)).slice(0, 500);
}

function chunkFromCompletion(json: unknown): TransportChunk | null {
	if (typeof json !== 'object' || json === null) return null;
	const obj = json as Record<string, unknown>;
	// The response already started with 200, so this is how a server says it failed.
	if (obj.error) {
		const reason = describeServerError(obj.error);
		// Ollama's wording. There is no error code to go by.
		if (reason.startsWith('invalid arguments in call to tool')) throw new UnreadableToolCallError(reason);
		throw new Error(`The server reported an error instead of finishing its reply: ${reason}`);
	}
	const choices = obj.choices as
		| Array<Record<string, unknown>>
		| undefined;
	const delta = (choices?.[0]?.delta ?? {}) as Record<string, unknown>;

	const chunk: TransportChunk = { done: false };

	if (typeof delta.content === 'string' && delta.content.length > 0) {
		chunk.content = delta.content;
	}

	// Reasoning models (Qwen3-style, DeepSeek-R1, ...) stream their thinking
	// before any real content arrives: as `reasoning_content` (llama.cpp, LM
	// Studio) or `reasoning` (Ollama, vLLM). Surface it so
	// the UI can show progress instead of appearing stuck.
	const reasoning = delta.reasoning_content || delta.reasoning;
	if (typeof reasoning === 'string' && reasoning.length > 0) {
		chunk.reasoning = reasoning;
	}

	const toolCalls = delta.tool_calls as
		| Array<Record<string, unknown>>
		| undefined;
	if (toolCalls && toolCalls.length > 0) {
		chunk.toolCallDeltas = toolCalls.map((tc) => {
			const fn = tc.function as Record<string, unknown> | undefined;
			return {
				index: typeof tc.index === 'number' ? tc.index : undefined,
				id: typeof tc.id === 'string' ? tc.id : undefined,
				name: typeof fn?.name === 'string' ? fn.name : undefined,
				arguments: typeof fn?.arguments === 'string' ? fn.arguments : undefined,
			};
		});
	}

	const finishReason = choices?.[0]?.finish_reason;
	if (typeof finishReason === 'string') chunk.finishReason = finishReason;

	const usage = obj.usage as Record<string, unknown> | undefined;
	if (usage) {
		chunk.usage = {
			promptTokens: num(usage.prompt_tokens),
			completionTokens: num(usage.completion_tokens),
		};
	}

	const timings = obj.timings as Record<string, unknown> | undefined;
	if (timings) chunk.writingMs = num(timings.predicted_ms);

	// Nothing useful in this chunk (e.g. role-only delta) — still emit so
	// consumers can track liveness, but mark content empty.
	return chunk;
}

function num(v: unknown): number | undefined {
	return typeof v === 'number' ? v : undefined;
}
