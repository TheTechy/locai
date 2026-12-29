import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uneditableReason } from '../src/fileFilters';

test('UTF-8 text can be edited, with accents, emoji, a byte order mark or nothing in it', () => {
	for (const text of ['plain', 'café 🎉', '\uFEFFwith a mark', '']) {
		assert.equal(uneditableReason(Buffer.from(text, 'utf8')), null, JSON.stringify(text));
	}
});

test('text in an older encoding is refused, saying how to convert it', () => {
	const reason = uneditableReason(Buffer.from('café', 'latin1'));
	assert.match(reason ?? '', /UTF-8/);
	assert.match(reason ?? '', /Save with Encoding/);
});

test('an older encoding is noticed anywhere in the file', () => {
	const buffer = Buffer.concat([Buffer.alloc(100_000, 'a'), Buffer.from('é', 'latin1')]);
	assert.match(uneditableReason(buffer) ?? '', /UTF-8/);
});

test('binary files are refused', () => {
	assert.match(uneditableReason(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0])) ?? '', /binary/);
});
