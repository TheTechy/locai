import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocaiClient } from '../src/client';
import { COMPACT_PROMPT } from '../src/compact';
import { conversationTitle, parseConversation, transcriptItems } from '../src/conversation';
import type { ChatMessage } from '../src/types';

const SAVED = {
	history: [
		{ role: 'user', content: 'q1' },
		{ role: 'assistant', content: 'a1' },
	] as ChatMessage[],
	compacted: [{ role: 'user', content: 'old' }] as ChatMessage[],
};

function clientReplying(reply: string) {
	const requests: any[] = [];
	const client = new LocaiClient({
		endpoint: 'http://localhost:8080',
		model: 'm',
		fetch: (async (_url: unknown, init?: RequestInit) => {
			requests.push(JSON.parse(String(init?.body)));
			return new Response(
				`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\ndata: [DONE]\n\n`
			);
		}) as typeof fetch,
	});
	return { client, requests };
}

test('titles come from the first line of the message', () => {
	assert.equal(conversationTitle('Fix the   parser'), 'Fix the parser');
	assert.equal(conversationTitle('\n\n  Fix it\nmore detail'), 'Fix it');
	assert.equal(conversationTitle('', ['notes.md']), 'notes.md');
	assert.equal(conversationTitle(''), 'Untitled chat');
});

test('long titles are cut at a word', () => {
	assert.equal(
		conversationTitle('Please refactor the settings module so that it no longer depends on vscode'),
		'Please refactor the settings module so that it no longer…'
	);
	assert.equal(conversationTitle('x'.repeat(100)), 'x'.repeat(60) + '…');
});

test('a loaded conversation carries on where it left off', async () => {
	const { client, requests } = clientReplying('a2');
	await client.loadConversation(SAVED);
	await client.send({ text: 'q2' });

	assert.deepEqual(requests[0].messages.slice(1).map((m: any) => m.content), ['q1', 'a1', 'q2']);
	assert.deepEqual(client.getTranscript().map((m) => m.content), ['old', 'q1', 'a1', 'q2', 'a2']);
	assert.equal(SAVED.history.length, 2, 'the saved copy is not changed');
});

test('a reply cut off by switching conversation settles in the old one', { timeout: 2000 }, async () => {
	const client = new LocaiClient({
		endpoint: 'http://localhost:8080',
		model: 'm',
		fetch: (async (_url: unknown, init?: RequestInit) =>
			new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"par"}}]}\n\n'));
						init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
					},
				})
			)) as typeof fetch,
	});
	const settled: string[][] = [];
	client.on('settled', () => settled.push(client.getConversation().history.map((m) => m.content)));
	const firstToken = new Promise<void>((resolve) => client.on('token', () => resolve()));

	const sending = client.send({ text: 'first chat' });
	await firstToken;
	await client.loadConversation(SAVED);
	await sending;

	assert.deepEqual(settled, [['first chat', 'par']]);
	assert.deepEqual(client.getHistory().map((m) => m.content), ['q1', 'a1']);
});

test('settled follows a turn whose tool calls are all answered', { timeout: 2000 }, async () => {
	const client = new LocaiClient({
		endpoint: 'http://localhost:8080',
		model: 'm',
		fetch: (async () =>
			new Response(
				'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"grep","arguments":"{}"}},{"index":1,"id":"c2","function":{"name":"grep","arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n'
			)) as typeof fetch,
	});
	client.setToolExecutor(async (call) => {
		client.cancel();
		return { callId: call.id, name: call.name, content: 'ok', isError: false };
	});
	let answered: unknown;
	client.on('settled', () => (answered = client.getHistory().filter((m) => m.role === 'tool').map((m) => m.toolCallId)));
	await client.send({ text: 'hi' });
	assert.deepEqual(answered, ['c1', 'c2']);
});

test('the transcript shows one item per reply, attachments by name, and compacting', () => {
	assert.deepEqual(
		transcriptItems([
			{ role: 'user', content: 'Look\n--- Attachment', source: { text: 'Look', attachmentNames: ['a.ts'] } },
			{ role: 'assistant', content: 'Reading.', toolCalls: [{ id: '1', name: 'grep', arguments: '{}' }] },
			{ role: 'tool', content: 'output', toolCallId: '1' },
			{ role: 'assistant', content: 'Done.' },
			{ role: 'user', content: COMPACT_PROMPT },
			{ role: 'assistant', content: 'Summary.' },
			{ role: 'user', content: 'Stopped early' },
			{ role: 'assistant', content: '' },
		]),
		[
			{ kind: 'user', text: 'Look', attachmentNames: ['a.ts'] },
			{ kind: 'assistant', text: 'Reading.\n\nDone.' },
			{ kind: 'compacted' },
			{ kind: 'assistant', text: 'Summary.' },
			{ kind: 'user', text: 'Stopped early', attachmentNames: [] },
		]
	);
});

test('saved data survives a round trip, and damaged data is refused', () => {
	assert.deepEqual(parseConversation(JSON.parse(JSON.stringify(SAVED))), SAVED);
	for (const bad of [
		null, 'x', {}, { history: [] }, { history: [1], compacted: [] },
		{ history: [{ role: 'user' }], compacted: [] },
		{ history: [{ role: 'system', content: 'x' }], compacted: [] },
		{ history: [{ role: 'assistant', content: '', toolCalls: [{}] }], compacted: [] },
	]) {
		assert.equal(parseConversation(bad), null, JSON.stringify(bad));
	}
});
