import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askServerProps, parseServerProps } from '../src/serverProps';

test('reads the context size and whether images are accepted', () => {
	for (const vision of [true, false]) {
		assert.deepEqual(
			parseServerProps({ default_generation_settings: { n_ctx: 65536 }, modalities: { vision, audio: true } }),
			{ contextWindow: 65536, acceptsImages: vision }
		);
	}
});

test('what the server does not say is unknown, not "no"', () => {
	const unknown = { contextWindow: undefined, acceptsImages: undefined };
	for (const reply of [null, 'ok', {}, { default_generation_settings: { n_ctx: 0 }, modalities: {} }, { modalities: { vision: 'yes' } }]) {
		assert.deepEqual(parseServerProps(reply), unknown, JSON.stringify(reply));
	}
});

const LLAMA_PROPS = { default_generation_settings: { n_ctx: 65536 }, modalities: { vision: true } };
const OLLAMA_RUNNING = {
	models: [
		{ name: 'other:latest', model: 'other:latest', context_length: 4096 },
		{ name: 'gemma4-local:latest', model: 'gemma4-local:latest', context_length: 32768 },
	],
};

/** A server that answers these paths, and 404 to the rest, noting what it was asked. */
function server(replies: Record<string, unknown>) {
	const asked: string[] = [];
	const doFetch = (async (url: unknown) => {
		const { pathname, search } = new URL(String(url));
		asked.push(pathname + search);
		return pathname in replies
			? new Response(JSON.stringify(replies[pathname]))
			: new Response('404 page not found', { status: 404 });
	}) as typeof fetch;
	return { asked, doFetch };
}

test('llama.cpp is asked once, on the server root', async () => {
	const { asked, doFetch } = server({ '/props': LLAMA_PROPS });
	const props = await askServerProps('http://host:8080/v1/chat/completions?x=1', '', doFetch);
	assert.deepEqual(props, { contextWindow: 65536, acceptsImages: true });
	assert.deepEqual(asked, ['/props']);
});

test("Ollama's context size is the one the chosen model was loaded with", async () => {
	for (const model of ['gemma4-local', 'gemma4-local:latest']) {
		const { doFetch } = server({ '/api/ps': OLLAMA_RUNNING });
		const props = await askServerProps('http://host:11434', model, doFetch);
		assert.equal(props.contextWindow, 32768, model);
		assert.equal(props.acceptsImages, undefined);
	}
});

test("a model Ollama hasn't loaded has no known size, whatever else is loaded", async () => {
	for (const [model, running] of [['gemma4-local:e2b', OLLAMA_RUNNING], ['', OLLAMA_RUNNING], ['m', { models: [] }], ['m', { models: null }]] as const) {
		const { doFetch } = server({ '/api/ps': running });
		assert.equal((await askServerProps('http://host:11434', model, doFetch)).contextWindow, undefined);
	}
});

test('a server that says neither, even with a 200, leaves everything unknown', async () => {
	const unknown = { contextWindow: undefined, acceptsImages: undefined };
	assert.deepEqual(await askServerProps('http://host:1234', 'm', server({}).doFetch), unknown);
	const chatty = server({ '/props': { error: 'Unexpected endpoint' }, '/api/ps': { error: 'Unexpected endpoint' } });
	assert.deepEqual(await askServerProps('http://host:1234', 'm', chatty.doFetch), unknown);
});

test("a server that can't be reached is not asked twice", async () => {
	let asked = 0;
	const down = (async () => {
		asked++;
		throw new Error('connect ECONNREFUSED');
	}) as typeof fetch;
	await assert.rejects(askServerProps('http://host:8080', 'm', down), /ECONNREFUSED/);
	assert.equal(asked, 1);
});
