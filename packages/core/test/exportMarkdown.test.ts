import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocaiClient } from '../src/client';
import { COMPACT_PROMPT } from '../src/compact';
import { conversationToMarkdown } from '../src/exportMarkdown';

const info = { model: 'm', date: '2026-12-22' };
const HEADER = '# locai conversation\n\nExported 2026-12-22 · Model: m\n\n';

test('a reply that used tools has one heading and names the tools, not their output', () => {
	const markdown = conversationToMarkdown(
		[
			{ role: 'user', content: 'What is in a.ts?' },
			{ role: 'assistant', content: 'Looking.', toolCalls: [{ id: '1', name: 'read_file', arguments: '{"path":"a.ts"}' }] },
			{ role: 'tool', content: 'SECRET FILE BODY', name: 'read_file', toolCallId: '1' },
			{ role: 'assistant', content: 'A function.' },
		],
		info
	);
	assert.equal(
		markdown,
		HEADER + '## You\n\nWhat is in a.ts?\n\n## locai\n\nLooking.\n\nTools used: `read_file`\n\nA function.\n'
	);
});

test('compacting is shown as a section, without the prompt behind it', () => {
	const markdown = conversationToMarkdown(
		[
			{ role: 'user', content: COMPACT_PROMPT },
			{ role: 'assistant', content: 'The summary.' },
			{ role: 'user', content: 'Next' },
			{ role: 'assistant', content: 'Done.' },
		],
		info
	);
	assert.equal(
		markdown,
		HEADER + '---\n\n## Conversation compacted\n\nThe summary.\n\n## You\n\nNext\n\n## locai\n\nDone.\n'
	);
});

test('attachments are exported by name only, and the names are not sent twice', async () => {
	let body: any;
	const client = new LocaiClient({
		endpoint: 'http://localhost:8080',
		model: 'm',
		fetch: (async (_url: unknown, init?: RequestInit) => {
			body = JSON.parse(String(init?.body));
			return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
		}) as typeof fetch,
	});
	await client.send({ text: 'Review', attachments: [{ kind: 'file', name: 'keys.env', content: 'TOKEN=abc' }] });

	const markdown = conversationToMarkdown(client.getTranscript(), info);
	assert.equal(markdown, HEADER + '## You\n\nReview\n\nAttached: `keys.env`\n\n## locai\n\nok\n');
	assert.match(body.messages[1].content, /TOKEN=abc/, 'the model still gets the contents');
	assert.deepEqual(Object.keys(body.messages[1]).sort(), ['content', 'role']);
});
