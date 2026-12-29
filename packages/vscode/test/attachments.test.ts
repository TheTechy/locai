import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'path';

const media = path.join(__dirname, '../../media');
const { attachmentProblem, imagePlan, MAX_ATTACHMENT_BYTES, MAX_IMAGE_BYTES } = require(path.join(media, 'attachments.js')) as {
	attachmentProblem(file: { size: number; type?: string; content?: string }): string | null;
	imagePlan(image: { type: string; size: number; width: number; height: number }): { width: number; height: number; redraw: boolean };
	MAX_ATTACHMENT_BYTES: number;
	MAX_IMAGE_BYTES: number;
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

test('binary files are refused, and so is an image read as text', () => {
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

// ---- images -------------------------------------------------------------------

const png = { type: 'image/png', content: 'data:image/png;base64,AAAA' };

test('PNG, JPEG and WebP images can be attached, up to a higher limit', () => {
	for (const type of ['image/png', 'image/jpeg', 'image/webp']) {
		assert.equal(attachmentProblem({ ...png, type, size: MAX_IMAGE_BYTES }), null, type);
	}
	assert.match(attachmentProblem({ ...png, size: MAX_IMAGE_BYTES + 1 })!, /20 MB/);
});

test('an image that could not be opened is refused', () => {
	assert.match(attachmentProblem({ size: 10, type: 'image/png' })!, /could not be opened/);
});

test('an SVG is text, so it is attached as text', () => {
	assert.equal(attachmentProblem({ size: 20, type: 'image/svg+xml', content: '<svg></svg>' }), null);
});

test('PNG and JPEG images that are already the right size are sent as they are', () => {
	assert.deepEqual(imagePlan({ type: 'image/png', size: 5000, width: 1536, height: 600 }), { width: 1536, height: 600, redraw: false });
	assert.equal(imagePlan({ type: 'image/jpeg', size: 5000, width: 1000, height: 1536 }).redraw, false);
});

test('small images are enlarged, so the model sees more detail', () => {
	assert.deepEqual(imagePlan({ type: 'image/png', size: 5000, width: 768, height: 512 }), { width: 1536, height: 1024, redraw: true });
});

test('tiny images are enlarged only so far', () => {
	assert.deepEqual(imagePlan({ type: 'image/png', size: 500, width: 32, height: 16 }), { width: 128, height: 64, redraw: true });
});

test('big images are shrunk, keeping their shape', () => {
	assert.deepEqual(imagePlan({ type: 'image/png', size: 5000, width: 3072, height: 1536 }), { width: 1536, height: 768, redraw: true });
	assert.deepEqual(imagePlan({ type: 'image/png', size: 5000, width: 1000, height: 6144 }), { width: 250, height: 1536, redraw: true });
	assert.equal(imagePlan({ type: 'image/png', size: 5000, width: 9000, height: 1 }).height, 1);
});

test('images a server may not read, or with large files, are redrawn', () => {
	assert.equal(imagePlan({ type: 'image/webp', size: 5000, width: 1536, height: 10 }).redraw, true);
	assert.equal(imagePlan({ type: 'image/png', size: MAX_ATTACHMENT_BYTES + 1, width: 1536, height: 10 }).redraw, true);
});
