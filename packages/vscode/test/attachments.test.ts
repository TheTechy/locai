import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'path';

const media = path.join(__dirname, '../../media');
const { attachmentProblem, MAX_ATTACHMENT_BYTES } = require(path.join(media, 'attachments.js')) as {
	attachmentProblem(file: { size: number; content?: string }): string | null;
	MAX_ATTACHMENT_BYTES: number;
};

/** Reads bytes the way the panel does: as UTF-8, or UTF-16 if marked as such. */
function problemWith(bytes: Buffer): string | null {
	const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
	return attachmentProblem({ size: bytes.length, content: new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(bytes) });
}

test('text files can be attached', () => {
	for (const text of ['', 'const a = 1;\n', 'a\tb\r\nc', '日本語 — naïve 👋', '\x1b[31mred log line\x1b[0m\n']) {
		assert.equal(problemWith(Buffer.from(text)), null, JSON.stringify(text));
	}
});

test('text in older encodings can be attached', () => {
	assert.equal(problemWith(Buffer.from('\ufeffHello from Windows', 'utf16le')), null);
	assert.equal(problemWith(Buffer.from('Un café très agréable, déjà payé par la société', 'latin1')), null);
});

test('images and other binary files are refused', () => {
	assert.match(problemWith(readFileSync(path.join(media, 'icon.png')))!, /text file/);
	assert.match(problemWith(Buffer.concat([Buffer.from('x'.repeat(20_000)), Buffer.from([0])]))!, /text file/);
	const noZeros = Buffer.from(Array.from({ length: 2000 }, (_, i) => (i * 97) % 255 + 1));
	assert.match(problemWith(noZeros)!, /text file/);
});

test('files over the limit are refused, whether or not they were read', () => {
	assert.equal(attachmentProblem({ size: MAX_ATTACHMENT_BYTES, content: 'x' }), null);
	assert.match(attachmentProblem({ size: MAX_ATTACHMENT_BYTES + 1, content: 'x' })!, /1 MB/);
	assert.match(attachmentProblem({ size: MAX_ATTACHMENT_BYTES + 1 })!, /1 MB/);
});

test('a file that could not be read is refused, not attached empty', () => {
	assert.match(attachmentProblem({ size: 96 })!, /could not be read/);
});
