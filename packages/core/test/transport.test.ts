import { test } from 'node:test';
import assert from 'node:assert/strict';
import { streamChatCompletion } from '../src/transport';
import type { ChatMessage } from '../src/types';

/** Fake fetch that records the request body and returns an empty SSE stream. */
function captureFetch(): { fetch: typeof fetch; body: () => any } {
	let captured: string | undefined;
	const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
		captured = init?.body as string;
		return new Response('data: [DONE]\n\n', { status: 200 });
	}) as typeof fetch;
	return { fetch: fakeFetch, body: () => JSON.parse(captured!) };
}

async function sendMessages(messages: ChatMessage[]): Promise<any[]> {
	const { fetch, body } = captureFetch();
	const stream = streamChatCompletion(
		{ endpoint: 'http://localhost:8080', fetch },
		{ messages, model: 'test-model' }
	);
	for await (const _ of stream) {
		// drain
	}
	return body().messages;
}

test('assistant tool calls are sent in OpenAI wire format', async () => {
	const [wire] = await sendMessages([
		{
			role: 'assistant',
			content: '',
			toolCalls: [{ id: 'call_1', name: 'read_file', arguments: '{"path":"a.ts"}' }],
		},
	]);

	assert.deepEqual(wire, {
		role: 'assistant',
		content: '',
		tool_calls: [
			{
				id: 'call_1',
				type: 'function',
				function: { name: 'read_file', arguments: '{"path":"a.ts"}' },
			},
		],
	});
});

test('tool results are sent with tool_call_id', async () => {
	const [wire] = await sendMessages([
		{ role: 'tool', content: 'file contents', name: 'read_file', toolCallId: 'call_1' },
	]);

	assert.deepEqual(wire, {
		role: 'tool',
		content: 'file contents',
		name: 'read_file',
		tool_call_id: 'call_1',
	});
});

test('plain messages are sent unchanged', async () => {
	const wire = await sendMessages([
		{ role: 'system', content: 'be helpful' },
		{ role: 'user', content: 'hi' },
		{ role: 'assistant', content: 'hello' },
	]);

	assert.deepEqual(wire, [
		{ role: 'system', content: 'be helpful' },
		{ role: 'user', content: 'hi' },
		{ role: 'assistant', content: 'hello' },
	]);
});

test('cancelling after the response starts aborts the request', { timeout: 2000 }, async () => {
	let fetchSignal: AbortSignal | null | undefined;
	const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
		fetchSignal = init?.signal;
		const encoder = new TextEncoder();
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
				init?.signal?.addEventListener('abort', () => controller.error(new Error('Request aborted')));
			},
		});
		return new Response(body, { status: 200 });
	}) as typeof fetch;

	const cancel = new AbortController();
	const stream = streamChatCompletion(
		{ endpoint: 'http://localhost:8080', fetch: fakeFetch },
		{ messages: [], model: 'm', signal: cancel.signal }
	);

	await stream.next(); // response headers received, first chunk read
	cancel.abort();

	assert.equal(fetchSignal?.aborted, true);
	await assert.rejects(stream.next());
});

// ---- SSE parsing --------------------------------------------------------------

/** Streams `chunks` (strings or raw bytes) as the response body, one read each. */
async function parse(chunks: Array<string | Uint8Array>, endpoint = 'http://localhost:8080') {
	const encoder = new TextEncoder();
	let requestedUrl = '';
	const fakeFetch = (async (url: unknown) => {
		requestedUrl = String(url);
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				for (const chunk of chunks) {
					controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
				}
				controller.close();
			},
		});
		return new Response(body, { status: 200 });
	}) as typeof fetch;

	const out = [];
	for await (const chunk of streamChatCompletion({ endpoint, fetch: fakeFetch }, { messages: [], model: 'm' })) {
		out.push(chunk);
	}
	return { chunks: out, requestedUrl };
}

const delta = (d: Record<string, unknown>) => 'data: ' + JSON.stringify({ choices: [{ delta: d }] }) + '\n\n';

test('parses content tokens in order and ends on [DONE]', async () => {
	const { chunks } = await parse([delta({ content: 'Hel' }) + delta({ content: 'lo' }) + 'data: [DONE]\n\n']);
	assert.deepEqual(chunks, [
		{ done: false, content: 'Hel' },
		{ done: false, content: 'lo' },
		{ done: true },
	]);
});

test('separates reasoning from content', async () => {
	const { chunks } = await parse([delta({ reasoning_content: 'thinking' }) + delta({ content: 'answer' })]);
	assert.deepEqual(chunks, [
		{ done: false, reasoning: 'thinking' },
		{ done: false, content: 'answer' },
	]);
});

test('reads thinking under either name, once if a server sends both', async () => {
	const { chunks } = await parse([
		delta({ content: '', reasoning: 'a' }) +
			delta({ reasoning_content: 'b', reasoning: 'b' }) +
			delta({ reasoning_content: '', reasoning: 'c' }) +
			delta({ reasoning_content: null, reasoning: null, content: 'answer' }),
	]);
	assert.deepEqual(chunks, [
		{ done: false, reasoning: 'a' },
		{ done: false, reasoning: 'b' },
		{ done: false, reasoning: 'c' },
		{ done: false, content: 'answer' },
	]);
});

test('accepts CRLF event separators', async () => {
	const { chunks } = await parse(['data: {"choices":[{"delta":{"content":"a"}}]}\r\n\r\ndata: [DONE]\r\n\r\n']);
	assert.deepEqual(chunks, [{ done: false, content: 'a' }, { done: true }]);
});

test('reassembles an event split across reads', async () => {
	const event = delta({ content: 'split' });
	const { chunks } = await parse([event.slice(0, 10), event.slice(10, 25), event.slice(25)]);
	assert.deepEqual(chunks, [{ done: false, content: 'split' }]);
});

test('reassembles a multi-byte character split across reads', async () => {
	const bytes = new TextEncoder().encode(delta({ content: 'price: €5' }));
	const euro = bytes.indexOf(0xe2);
	const { chunks } = await parse([bytes.slice(0, euro + 1), bytes.slice(euro + 1)]);
	assert.deepEqual(chunks, [{ done: false, content: 'price: €5' }]);
});

test('reads a last event that has no blank line after it', async () => {
	const { chunks } = await parse([delta({ content: 'a' }) + 'data: [DONE]\n']);
	assert.deepEqual(chunks, [{ done: false, content: 'a' }, { done: true }]);
});

test('joins multi-line data fields', async () => {
	const { chunks } = await parse(['data: {"choices":[{"delta":\ndata: {"content":"x"}}]}\n\n']);
	assert.deepEqual(chunks, [{ done: false, content: 'x' }]);
});

test('accepts data: with no space after the colon', async () => {
	const { chunks } = await parse(['data:{"choices":[{"delta":{"content":"x"}}]}\n\n']);
	assert.deepEqual(chunks, [{ done: false, content: 'x' }]);
});

test('skips comments, keep-alives and malformed JSON', async () => {
	const { chunks } = await parse([': ping\n\n' + 'data: {not json\n\n' + delta({ content: 'ok' })]);
	assert.deepEqual(chunks, [{ done: false, content: 'ok' }]);
});

test('passes through tool-call deltas with their index', async () => {
	const { chunks } = await parse([
		delta({
			tool_calls: [
				{ index: 0, id: 'call_1', function: { name: 'read_file', arguments: '{"pa' } },
				{ index: 1, function: { arguments: 'th"}' } },
			],
		}),
	]);
	assert.deepEqual(chunks[0].toolCallDeltas, [
		{ index: 0, id: 'call_1', name: 'read_file', arguments: '{"pa' },
		{ index: 1, id: undefined, name: undefined, arguments: 'th"}' },
	]);
});

test('reads token usage', async () => {
	const { chunks } = await parse([
		'data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } }) + '\n\n',
	]);
	assert.deepEqual(chunks[0].usage, { promptTokens: 12, completionTokens: 3 });
});

test('appends /v1/chat/completions to a base URL only', async () => {
	assert.equal((await parse([], 'http://host:8080')).requestedUrl, 'http://host:8080/v1/chat/completions');
	assert.equal((await parse([], 'http://host:8080/')).requestedUrl, 'http://host:8080/v1/chat/completions');
	assert.equal(
		(await parse([], 'http://host:8080/v1/chat/completions')).requestedUrl,
		'http://host:8080/v1/chat/completions'
	);
});

test('reports a non-2xx response with its body', async () => {
	const fakeFetch = (async () => new Response('model not loaded', { status: 503 })) as typeof fetch;
	const stream = streamChatCompletion({ endpoint: 'http://localhost:8080', fetch: fakeFetch }, { messages: [], model: 'm' });
	await assert.rejects(stream.next(), /503: model not loaded/);
});

// ---- connection errors ----------------------------------------------------------

/** Fetch that fails the way Node does when localhost refuses on IPv4 and IPv6. */
function refusingFetch(): typeof fetch {
	return (async () => {
		const refused = (address: string) =>
			Object.assign(new Error(`connect ECONNREFUSED ${address}`), { code: 'ECONNREFUSED' });
		throw Object.assign(new AggregateError([refused('127.0.0.1:8080'), refused('::1:8080')], ''), {
			code: 'ECONNREFUSED',
		});
	}) as typeof fetch;
}

test('a refused connection names the endpoint and the reason', async () => {
	const stream = streamChatCompletion(
		{ endpoint: 'http://localhost:8080', fetch: refusingFetch() },
		{ messages: [], model: 'm' }
	);

	await assert.rejects(stream.next(), (err: Error) => {
		assert.match(err.message, /http:\/\/localhost:8080\/v1\/chat\/completions/);
		assert.match(err.message, /ECONNREFUSED 127\.0\.0\.1:8080/);
		return true;
	});
});

test('a network error with an empty message still says what failed', async () => {
	const fakeFetch = (async () => {
		throw Object.assign(new Error(''), { code: 'ENOTFOUND' });
	}) as typeof fetch;
	const stream = streamChatCompletion({ endpoint: 'http://no-such-host:8080', fetch: fakeFetch }, { messages: [], model: 'm' });

	await assert.rejects(stream.next(), /no-such-host.*ENOTFOUND/);
});

test('a server that takes minutes to load a model is waited for', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let respond!: (res: Response) => void;
	const slowFetch = ((_url: unknown, init?: RequestInit) =>
		new Promise<Response>((resolve, reject) => {
			respond = resolve;
			init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
		})) as typeof fetch;
	const stream = streamChatCompletion({ endpoint: 'http://localhost:8080', fetch: slowFetch }, { messages: [], model: 'm' });

	const first = stream.next();
	t.mock.timers.tick(5 * 60_000);
	respond(new Response(delta({ content: 'loaded' })));

	assert.deepEqual((await first).value, { done: false, content: 'loaded' });
});
