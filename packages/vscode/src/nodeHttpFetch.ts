import * as http from 'http';
import * as https from 'https';
import * as stream from 'stream';

/**
 * fetch() replacement built on Node's http/https modules.
 *
 * The extension host's bundled fetch (undici under Electron/Node v24) hangs
 * forever on some LAN connections and ignores AbortController — verified
 * with activation probes on 2026-12-17: http.get reached the server in
 * ~50ms while fetch never settled and no timeout could reject it. This
 * shim uses raw sockets, honours abort signals, and returns a standard
 * Response so @locai/core stays transport-agnostic. Adapter-only.
 *
 * connectTimeoutMs bounds reaching the server, not waiting for its reply:
 * a server may load a model first, and slow generations are never cut short.
 */
export function nodeHttpFetch(connectTimeoutMs: number): typeof fetch {
	return function nodeFetch(input: unknown, init?: RequestInit): Promise<Response> {
		const href =
			typeof input === 'string'
				? input
				: input instanceof URL
					? input.href
					: String((input as { url?: string })?.url ?? input);
		const url = new URL(href);
		const isHttps = url.protocol === 'https:';
		const mod = isHttps ? https : http;
		const body = typeof init?.body === 'string' ? init.body : undefined;

		const headers: Record<string, string> = {};
		const rawHeaders = init?.headers;
		if (rawHeaders) {
			if (Array.isArray(rawHeaders)) {
				for (const [k, v] of rawHeaders) headers[k] = String(v);
			} else if (rawHeaders instanceof Headers) {
				rawHeaders.forEach((v, k) => (headers[k] = v));
			} else {
				for (const [k, v] of Object.entries(rawHeaders)) {
					if (v !== undefined) headers[k] = String(v);
				}
			}
		}
		if (
			body !== undefined &&
			!Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')
		) {
			headers['Content-Length'] = String(Buffer.byteLength(body));
		}

		return new Promise<Response>((resolve, reject) => {
			const timer = setTimeout(
				() => req.destroy(new Error(`Could not connect to ${url.origin} within ${connectTimeoutMs / 1000}s`)),
				connectTimeoutMs
			);

			const req = mod.request(
				{
					hostname: url.hostname,
					port: url.port || (isHttps ? 443 : 80),
					path: url.pathname + url.search,
					method: init?.method ?? 'GET',
					headers,
				},
				(res) => {
					const responseHeaders = new Headers();
					for (const [k, v] of Object.entries(res.headers)) {
						if (v === undefined) continue;
						if (Array.isArray(v)) {
							for (const item of v) responseHeaders.append(k, item);
						} else {
							responseHeaders.set(k, v);
						}
					}
					resolve(
						new Response(stream.Readable.toWeb(res) as ReadableStream<Uint8Array>, {
							status: res.statusCode ?? 200,
							statusText: res.statusMessage ?? '',
							headers: responseHeaders,
						})
					);
				}
			);

			req.on('socket', (socket) => {
				// A reused connection is already open, so it never says 'connect'.
				if (socket.connecting) socket.once(isHttps ? 'secureConnect' : 'connect', () => clearTimeout(timer));
				else clearTimeout(timer);
			});

			const signal = init?.signal;
			const onAbort = () => req.destroy(new Error('Request aborted'));
			if (signal) {
				if (signal.aborted) onAbort();
				else signal.addEventListener('abort', onAbort, { once: true });
			}
			req.on('error', (err) => {
				clearTimeout(timer);
				signal?.removeEventListener('abort', onAbort);
				reject(err);
			});

			if (body !== undefined) req.write(body);
			req.end();
		});
	} as typeof fetch;
}
