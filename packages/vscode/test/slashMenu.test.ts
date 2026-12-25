import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'path';

const { matchActions } = require(path.join(__dirname, '../../media/slashMenu.js')) as {
	matchActions(text: string): Array<{ id: string }>;
};
const ids = (text: string) => matchActions(text).map((action) => action.id);

test('a lone slash offers every action', () => {
	assert.deepEqual(ids('/'), ['clear', 'compact', 'export', 'prompt']);
});

test('typing narrows the list, ignoring case', () => {
	assert.deepEqual(ids('/c'), ['clear', 'compact']);
	assert.deepEqual(ids('/co'), ['compact']);
	assert.deepEqual(ids('/EXPORT '), ['export']);
});

test('ordinary messages offer nothing', () => {
	for (const text of ['', 'hello', 'see src/clear', ' /clear', '/usr/bin', '/clear the cache', '/zzz']) {
		assert.deepEqual(ids(text), [], JSON.stringify(text));
	}
});
