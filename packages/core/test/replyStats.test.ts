import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocaiClient } from '../src/client';
import { parseConversation, transcriptItems } from '../src/conversation';
import { replyStats } from '../src/replyStats';
import type { ChatMessage } from '../src/types';

const STATS = { tokens: 100, ms: 5500, tokensPerSecond: 18 };

/** Client whose server streams each reply's events in turn, `gapMs` apart. */
function clientWith(replies: object[][], gapMs = 0) {
	const requests: any[] = [];
	const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
		requests.push(JSON.parse(String(init?.body)));
		const events = replies[requests.length - 1];
		return new Response(
			new ReadableStream<Uint8Array>({
				async start(controller) {
					for (const event of events) {
						controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
						await new Promise((resolve) => setTimeout(resolve, gapMs));
					}
					controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
					controller.close();
				},
			})
		);
	}) as typeof fetch;
	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch });
	let last: ChatMessage | undefined;
	client.on('done', (e) => {
		if (e.type === 'done') last = e.message;
	});
	return { client, requests, stats: () => last?.stats };
}

const text = (content: string) => ({ choices: [{ delta: { content } }] });
const toolCall = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'grep', arguments: '{}' } }] } }] };
const usage = (completion_tokens: number, predicted_ms?: number) => ({
	choices: [],
	usage: { prompt_tokens: 10, completion_tokens },
	...(predicted_ms === undefined ? {} : { timings: { predicted_ms } }),
});

test('requests are added up, and speed only counts writing', () => {
	assert.deepEqual(
		replyStats([
			{ tokens: 40, totalMs: 3000, writingMs: 2000 },
			{ tokens: 60, totalMs: 4000, writingMs: 3000 },
		]),
		{ tokens: 100, ms: 7000, tokensPerSecond: 20 }
	);
});

test('a request with no writing time does not distort the speed', () => {
	assert.deepEqual(replyStats([{ tokens: 40, totalMs: 3000, writingMs: 2000 }, { tokens: 500, totalMs: 10 }]), {
		tokens: 540,
		ms: 3010,
		tokensPerSecond: 20,
	});
	assert.deepEqual(replyStats([{ tokens: 5, totalMs: 10 }]), { tokens: 5, ms: 10 });
});

test('there are no figures if a request has no token count', () => {
	assert.equal(replyStats([{ tokens: 40, totalMs: 1 }, { totalMs: 1 }]), undefined);
	assert.equal(replyStats([]), undefined);
});

test("the server's own timing is used, over every request of a reply", async () => {
	const { client, requests, stats } = clientWith([
		[toolCall, usage(20, 1000)],
		[text('Done.'), usage(30, 1500)],
		[text('Hi.'), usage(5, 500)],
	]);
	client.setToolExecutor(async (call) => ({ callId: call.id, name: call.name, content: 'ok', isError: false }));
	await client.send({ text: 'q1' });
	assert.equal(stats()?.tokens, 50);
	assert.equal(stats()?.tokensPerSecond, 20);

	await client.send({ text: 'q2' });
	assert.equal(stats()?.tokens, 5, 'the next reply starts again');
	assert.ok(!JSON.stringify(requests).includes('tokensPerSecond'), 'the figures are not sent to the model');
});

test('time spent running tools is left out', async () => {
	const { client, stats } = clientWith([[toolCall, usage(20, 1000)], [text('Done.'), usage(30, 1500)]]);
	client.setToolExecutor(async (call) => {
		await new Promise((resolve) => setTimeout(resolve, 400));
		return { callId: call.id, name: call.name, content: 'ok', isError: false };
	});
	await client.send({ text: 'q' });
	assert.ok(stats()!.ms < 400, `took ${stats()!.ms} ms`);
});

test('without server timing, writing is timed from the first token to the last', async () => {
	const { client, stats } = clientWith([[text('a'), text('b'), text('c'), usage(100)]], 50);
	await client.send({ text: 'q' });
	// Two gaps of at least 50 ms (timers can fire slightly early): at most about 1000 t/s.
	assert.ok(stats()!.tokensPerSecond! > 0 && stats()!.tokensPerSecond! < 1100, `${stats()!.tokensPerSecond} t/s`);
});

test('a reply sent in one piece has no speed', async () => {
	const { client, stats } = clientWith([[text('all at once'), usage(100)]]);
	await client.send({ text: 'q' });
	assert.equal(stats()?.tokens, 100);
	assert.equal(stats()?.tokensPerSecond, undefined);
});

test('a reply without usage has no figures', async () => {
	const { client, stats } = clientWith([[text('hi')]]);
	await client.send({ text: 'q' });
	assert.equal(stats(), undefined);
});

test('a summary has its own figures', async () => {
	const { client, stats } = clientWith([[text('a1'), usage(5, 100)], [text('summary'), usage(40, 2000)]]);
	await client.send({ text: 'q' });
	await client.compact();
	assert.equal(stats()?.tokens, 40);
	assert.equal(client.getHistory().at(-1)?.stats?.tokens, 40);
});

test('the transcript puts the figures on the reply they belong to', () => {
	const call = [{ id: '1', name: 'grep', arguments: '{}' }];
	assert.deepEqual(
		transcriptItems([
			{ role: 'user', content: 'q1' },
			{ role: 'assistant', content: 'Reading.', toolCalls: call },
			{ role: 'tool', content: 'output', toolCallId: '1' },
			{ role: 'assistant', content: 'Done.', stats: STATS },
			{ role: 'user', content: 'q2' },
			{ role: 'assistant', content: '', stats: STATS },
		]),
		[
			{ kind: 'user', text: 'q1', attachmentNames: [] },
			{ kind: 'assistant', text: 'Reading.\n\nDone.', stats: STATS },
			{ kind: 'user', text: 'q2', attachmentNames: [] },
		]
	);
});

test('figures are kept in saved chats, and damaged ones are refused', () => {
	const chat = (stats: unknown) => ({ history: [{ role: 'assistant', content: 'a', stats }], compacted: [] });
	assert.deepEqual(parseConversation(chat(STATS)), chat(STATS));
	for (const bad of [null, 'x', {}, { tokens: '1', ms: 1 }, { tokens: 1, ms: 1, tokensPerSecond: 'fast' }]) {
		assert.equal(parseConversation(chat(bad)), null, JSON.stringify(bad));
	}
});
