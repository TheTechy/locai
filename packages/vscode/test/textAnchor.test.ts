import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'path';

const { locateQuote } = require(path.join(__dirname, '../../media/textAnchor.js')) as {
	locateQuote(text: string, quote: string, start: number): number;
};

test('finds the text where it was marked, even if it repeats', () => {
	assert.equal(locateQuote('run it, then run it', 'run it', 0), 0);
	assert.equal(locateQuote('run it, then run it', 'run it', 13), 13);
});

test('finds the nearest occurrence when the text has shifted', () => {
	assert.equal(locateQuote('run it, then run it', 'run it', 11), 13);
	assert.equal(locateQuote('run it, then run it', 'run it', 4), 0);
	assert.equal(locateQuote('run it', 'run it', 500), 0);
});

test('reports text that is no longer there', () => {
	assert.equal(locateQuote('something else', 'run it', 3), -1);
});
