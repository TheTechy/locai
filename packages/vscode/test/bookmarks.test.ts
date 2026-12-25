import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Bookmark, parseBookmark, withBookmark } from '../src/bookmarks';

const mark: Bookmark = { id: 'b1', item: 1, start: 5, quote: 'some text', text: 'some text', createdAt: 10 };

test('a bookmark survives a round trip', () => {
	assert.deepEqual(parseBookmark(JSON.parse(JSON.stringify(mark))), mark);
});

test('malformed bookmarks are refused', () => {
	for (const change of [{ id: 1 }, { item: -1 }, { item: 1.5 }, { start: '5' }, { quote: ' \n' }, { text: undefined }]) {
		assert.equal(parseBookmark({ ...mark, ...change }), null, JSON.stringify(change));
	}
	assert.equal(parseBookmark(null), null);
});

test('only the listed text is shortened, not the quote used to find it', () => {
	const long = 'x'.repeat(2000);
	const parsed = parseBookmark({ ...mark, quote: long, text: long })!;
	assert.equal(parsed.quote.length, 2000);
	assert.equal(parsed.text.length, 500);
});

test('marking the same text twice keeps one bookmark', () => {
	assert.deepEqual(withBookmark([mark], { ...mark, id: 'b2' }), [mark]);
	assert.equal(withBookmark([mark], { ...mark, id: 'b2', start: 50 }).length, 2);
});
