import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LocaiClient } from '../src/client';
import { parseConversation, transcriptItems } from '../src/conversation';
import { conversationToMarkdown } from '../src/exportMarkdown';
import { isImageUrl } from '../src/types';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQ';
const image = (name: string, content: string) => ({ kind: 'image', name, content });

function recordingClient(acceptsImages?: boolean) {
	const requests: any[] = [];
	const settings = { endpoint: 'http://localhost:8080', model: 'm', acceptsImages };
	const client = new LocaiClient({
		...settings,
		fetch: (async (_url: unknown, init?: RequestInit) => {
			requests.push(JSON.parse(String(init?.body)).messages.slice(1));
			return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
		}) as typeof fetch,
	});
	return { client, requests, settings };
}

test('images are sent in the OpenAI format, before the text', async () => {
	const { client, requests } = recordingClient();
	await client.send({ text: 'What are these?', attachments: [image('a.png', PNG), image('b.jpg', JPEG)] });

	assert.deepEqual(requests[0], [
		{
			role: 'user',
			content: [
				{ type: 'image_url', image_url: { url: PNG } },
				{ type: 'image_url', image_url: { url: JPEG } },
				{ type: 'text', text: 'What are these?' },
			],
		},
	]);
});

test('an image can be sent on its own', async () => {
	const { client, requests } = recordingClient();
	await client.send({ text: '', attachments: [image('a.png', PNG)] });
	assert.deepEqual(requests[0][0].content, [{ type: 'image_url', image_url: { url: PNG } }]);
});

test('files attached with an image still go in the text, and the image does not', async () => {
	const { client, requests } = recordingClient();
	await client.send({
		text: 'Match this',
		attachments: [image('a.png', PNG), { kind: 'file', name: 'a.css', content: 'body {}' }],
	});
	const text = requests[0][0].content[1].text;
	assert.match(text, /a\.css.*\nbody \{\}/);
	assert.doesNotMatch(text, /base64|a\.png/);
});

test('later messages still include the image, so it can be asked about again', async () => {
	const { client, requests } = recordingClient();
	await client.send({ text: 'q1', attachments: [image('a.png', PNG)] });
	await client.send({ text: 'q2' });
	assert.equal(requests[1][0].content[0].image_url.url, PNG);
	assert.equal(requests[1][2].content, 'q2');
});

test('compacting stops sending images but keeps them in the transcript', async () => {
	const { client, requests } = recordingClient();
	await client.send({ text: 'q1', attachments: [image('a.png', PNG)] });
	await client.compact();
	await client.send({ text: 'q2' });
	assert.doesNotMatch(JSON.stringify(requests[2]), /base64/);
	assert.deepEqual(transcriptItems(client.getTranscript())[0], {
		kind: 'user', text: 'q1', attachmentNames: ['a.png'], images: [PNG],
	});
});

test('a model that cannot see images gets a note, so the chat can carry on', async () => {
	const { client, requests, settings } = recordingClient();
	await client.send({ text: 'q1', attachments: [image('a.png', PNG)] });
	client.updateSettings({ ...settings, acceptsImages: false });
	await client.send({ text: 'q2' });

	assert.equal(typeof requests[1][0].content, 'string');
	assert.match(requests[1][0].content, /^q1\n\n\[.*image.*cannot see/i);

	client.updateSettings({ ...settings, acceptsImages: true });
	await client.send({ text: 'q3' });
	assert.equal(requests[2][0].content[0].image_url.url, PNG, 'the image itself was kept');
});

test('images survive saving, and anything else in their place is refused', async () => {
	const { client } = recordingClient();
	await client.send({ text: 'q1', attachments: [image('a.png', PNG)] });
	const saved = client.getConversation();
	assert.deepEqual(parseConversation(JSON.parse(JSON.stringify(saved))), saved);

	for (const images of ['x', [1], ['https://example.com/a.png'], ['data:text/html;base64,AAAA']]) {
		const history = [{ role: 'user', content: 'q', images }];
		assert.equal(parseConversation({ history, compacted: [] }), null, JSON.stringify(images));
	}
});

test('only PNG and JPEG data counts as an image', () => {
	assert.ok(isImageUrl(PNG) && isImageUrl(JPEG));
	for (const bad of [undefined, '', 'data:image/svg+xml;base64,AAAA', 'data:image/png;base64,', 'https://a.b/c.png', `${PNG}"x`]) {
		assert.equal(isImageUrl(bad), false, String(bad));
	}
});

test('images are exported by name only', async () => {
	const { client } = recordingClient();
	await client.send({ text: 'q1', attachments: [image('a.png', PNG)] });
	const markdown = conversationToMarkdown(client.getTranscript(), { model: 'm', date: 'd' });
	assert.match(markdown, /Attached: `a\.png`/);
	assert.doesNotMatch(markdown, /base64/);
});
