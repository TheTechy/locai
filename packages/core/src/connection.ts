/**
 * Connection check for an OpenAI-compatible endpoint: asks the server which
 * models it has (GET /v1/models, served by llama.cpp, Ollama, LM Studio and
 * others). Pure HTTP via the injected fetch; no IDE deps.
 */

import { describeNetworkError, joinEndpoint } from './transport';

export interface ConnectionTestOptions {
	/** The configured chat endpoint (full URL or base URL). */
	endpoint: string;
	/** fetch implementation; defaults to the global one. */
	fetch?: typeof fetch;
	headers?: Record<string, string>;
	/** How long to wait for an answer. Defaults to 5s. */
	timeoutMs?: number;
}

export type ConnectionTestResult =
	| { ok: true; url: string; models: string[] }
	| { ok: false; url: string; error: string };

/** Checks that the endpoint answers, and returns the models it reports. */
export async function testConnection(opts: ConnectionTestOptions): Promise<ConnectionTestResult> {
	const url = modelsUrl(opts.endpoint);
	if (url === null) {
		return {
			ok: false,
			url: opts.endpoint,
			error: `"${opts.endpoint}" is not a valid URL. Use the form http://host:port, e.g. http://192.168.1.10:8080.`,
		};
	}

	const timeoutMs = opts.timeoutMs ?? 5000;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const doFetch = opts.fetch ?? globalThis.fetch;
		const res = await doFetch(url, { method: 'GET', headers: opts.headers, signal: controller.signal });
		const body = await res.text();
		if (!res.ok) {
			return { ok: false, url, error: `Server responded with ${res.status} ${res.statusText}: ${body.slice(0, 200)}`.trim() };
		}
		const models = parseModelIds(body);
		if (models === null) {
			return { ok: false, url, error: 'The server answered, but not with a model list. Is this an OpenAI-compatible endpoint?' };
		}
		return { ok: true, url, models };
	} catch (err) {
		if (controller.signal.aborted) {
			return { ok: false, url, error: `The server did not respond within ${timeoutMs / 1000}s.` };
		}
		return { ok: false, url, error: describeNetworkError(err) };
	} finally {
		clearTimeout(timer);
	}
}

/** The /v1/models URL next to the chat endpoint, or null if it isn't an http(s) URL. */
function modelsUrl(endpoint: string): string | null {
	let parsed: URL;
	try {
		parsed = new URL(endpoint.trim());
	} catch {
		return null;
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
	return joinEndpoint(endpoint.trim()).replace(/chat\/completions\/?$/, 'models');
}

/** Model ids from an OpenAI-style `{ data: [{ id }] }` body, or null if it isn't one. */
function parseModelIds(body: string): string[] | null {
	try {
		const json = JSON.parse(body) as { data?: unknown };
		if (!Array.isArray(json.data)) return null;
		return json.data
			.map((entry) => (entry as { id?: unknown })?.id)
			.filter((id): id is string => typeof id === 'string');
	} catch {
		return null;
	}
}
