import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocaiClient } from '../src/client';
import { COMPACT_PROMPT } from '../src/compact';

type Reply = string | { status: number } | 'hang';

/** Client whose server gives `replies` in order, recording request bodies. */
function clientWith(replies: Reply[], maxTokens?: number) {
	const requests: any[] = [];
	const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
		requests.push(JSON.parse(String(init?.body)));
		const reply = replies[requests.length - 1];
		if (typeof reply === 'object') return new Response('nope', reply);
		const text = reply === 'hang' ? 'partial' : reply;
		const event = `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;
		if (reply !== 'hang') return new Response(event + 'data: [DONE]\n\n', { status: 200 });
		return new Response(
			new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(event));
					init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
				},
			}),
			{ status: 200 }
		);
	}) as typeof fetch;
	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', maxTokens, fetch: fakeFetch });
	const events: string[] = [];
	client.on('*', (e) => {
		if (e.type !== 'settled') events.push(e.type);
	});
	return { client, requests, events };
}

const contents = (messages: readonly { content: string }[]) => messages.map((m) => m.content);

test('compacting replaces what the model sees with the summary', async () => {
	const { client, requests } = clientWith(['a1', 'the summary', 'a2']);
	await client.send({ text: 'q1' });

	assert.equal(await client.compact(), true);
	await client.send({ text: 'q2' });

	assert.deepEqual(contents(requests[1].messages).slice(1), ['q1', 'a1', COMPACT_PROMPT]);
	assert.deepEqual(
		requests[2].messages.slice(1).map((m: any) => `${m.role}: ${m.content}`),
		[`user: ${COMPACT_PROMPT}`, 'assistant: the summary', 'user: q2'],
		'roles still alternate, as chat templates require'
	);
});

test('the transcript keeps everything, through repeated compacting', async () => {
	const { client } = clientWith(['a1', 's1', 'a2', 's2']);
	await client.send({ text: 'q1' });
	await client.compact();
	await client.send({ text: 'q2' });
	await client.compact();

	assert.deepEqual(contents(client.getTranscript()), [
		'q1', 'a1', COMPACT_PROMPT, 's1', 'q2', 'a2', COMPACT_PROMPT, 's2',
	]);
	assert.deepEqual(contents(client.getHistory()), [COMPACT_PROMPT, 's2']);

	await client.clearHistory();
	assert.deepEqual(client.getTranscript(), []);
});

test('a summary is not cut short by the reply limit', async () => {
	const { client, requests } = clientWith(['a1', 's1'], 50);
	await client.send({ text: 'q1' });
	await client.compact();
	assert.equal(requests[0].max_tokens, 50);
	assert.equal(requests[1].max_tokens, undefined);
});

test('a failed or empty summary leaves the conversation as it was', async () => {
	for (const reply of [{ status: 500 }, '']) {
		const { client, events } = clientWith(['a1', reply]);
		await client.send({ text: 'q1' });
		assert.equal(await client.compact(), false);
		assert.deepEqual(contents(client.getHistory()), ['q1', 'a1']);
		assert.equal(events[events.length - 1], 'error');
	}
});

test('stopping leaves the conversation as it was, without an error', { timeout: 2000 }, async () => {
	const { client, events } = clientWith(['a1', 'hang']);
	await client.send({ text: 'q1' });
	client.on('token', () => client.cancel());

	assert.equal(await client.compact(), false);
	assert.deepEqual(contents(client.getHistory()), ['q1', 'a1']);
	assert.equal(events[events.length - 1], 'done');
	assert.ok(!events.includes('error'));
});

test('an empty conversation is not sent to the model', async () => {
	const { client, requests } = clientWith([]);
	assert.equal(await client.compact(), false);
	assert.equal(requests.length, 0);
});
