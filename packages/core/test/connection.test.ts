import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testConnection } from '../src/connection';

/** Fake fetch that records the URL it was asked for and returns `response`. */
function serving(response: () => Response) {
	const urls: string[] = [];
	const fakeFetch = (async (url: unknown) => {
		urls.push(String(url));
		return response();
	}) as typeof fetch;
	return { fetch: fakeFetch, urls };
}

const modelList = (...ids: string[]) =>
	new Response(JSON.stringify({ object: 'list', data: ids.map((id) => ({ id, object: 'model' })) }), {
		status: 200,
	});

test('lists the models the server reports', async () => {
	const server = serving(() => modelList('Qwen4-35B-A3B'));

	const result = await testConnection({ endpoint: 'http://192.168.1.10:8001/v1/chat/completions', fetch: server.fetch });

	assert.deepEqual(result, { ok: true, url: 'http://192.168.1.10:8001/v1/models', models: ['Qwen4-35B-A3B'] });
});

test('asks /v1/models whether the endpoint is a full or a base URL', async () => {
	for (const endpoint of ['http://host:8001', 'http://host:8001/', 'http://host:8001/v1/chat/completions']) {
		const server = serving(() => modelList('m'));
		await testConnection({ endpoint, fetch: server.fetch });
		assert.deepEqual(server.urls, ['http://host:8001/v1/models'], endpoint);
	}
});

test('reports a server error with its status', async () => {
	const server = serving(() => new Response('model not loaded', { status: 503, statusText: 'Service Unavailable' }));

	const result = await testConnection({ endpoint: 'http://host:8001', fetch: server.fetch });

	assert.equal(result.ok, false);
	assert.match(!result.ok ? result.error : '', /503/);
	assert.match(!result.ok ? result.error : '', /model not loaded/);
});

test('reports a refused connection readably', async () => {
	const refused = (async () => {
		throw new AggregateError(
			[Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8080'), { code: 'ECONNREFUSED' })],
			''
		);
	}) as typeof fetch;

	const result = await testConnection({ endpoint: 'http://localhost:8080', fetch: refused });

	assert.equal(result.ok, false);
	assert.match(!result.ok ? result.error : '', /ECONNREFUSED 127\.0\.0\.1:8080/);
});

test('gives up on a server that does not answer', { timeout: 2000 }, async () => {
	const silent = ((_url: unknown, init?: RequestInit) =>
		new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
		})) as typeof fetch;

	const result = await testConnection({ endpoint: 'http://host:8001', fetch: silent, timeoutMs: 50 });

	assert.equal(result.ok, false);
	assert.match(!result.ok ? result.error : '', /did not respond within 0\.05s/);
});

test('rejects an endpoint that is not a URL, without connecting', async () => {
	const server = serving(() => modelList('m'));

	const result = await testConnection({ endpoint: '192.168.1.10:8001', fetch: server.fetch });

	assert.equal(result.ok, false);
	assert.match(!result.ok ? result.error : '', /http:\/\//);
	assert.deepEqual(server.urls, []);
});

test('reports a reply that is not a model list', async () => {
	const server = serving(() => new Response('<html>not an LLM server</html>', { status: 200 }));

	const result = await testConnection({ endpoint: 'http://host:8001', fetch: server.fetch });

	assert.equal(result.ok, false);
	assert.match(!result.ok ? result.error : '', /model list/);
});
