import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countOccurrences, replaceLiteral } from '../src/edits';

test('replaces the search text with the replacement', () => {
	assert.equal(replaceLiteral('a OLD b', 'OLD', 'NEW'), 'a NEW b');
});

test('inserts $$ literally', () => {
	assert.equal(replaceLiteral('a OLD b', 'OLD', 'echo $$'), 'a echo $$ b');
});

test('inserts $& literally', () => {
	assert.equal(replaceLiteral('a OLD b', 'OLD', "s.replace(re, '$&')"), "a s.replace(re, '$&') b");
});

test('inserts $1 and $<name> literally', () => {
	assert.equal(replaceLiteral('x OLD', 'OLD', '$1 $<name>'), 'x $1 $<name>');
});

test('inserts $` and $\' literally', () => {
	assert.equal(replaceLiteral('a OLD b', 'OLD', "$` $'"), "a $` $' b");
});

test('treats regex characters in the search text literally', () => {
	assert.equal(replaceLiteral('call(a.b) callXaYb', 'call(a.b)', 'done'), 'done callXaYb');
});

// ---- countOccurrences (edit_file's "must appear exactly once" check) ---------

test('counts occurrences of the search text', () => {
	assert.equal(countOccurrences('a b a b a', 'a'), 3);
	assert.equal(countOccurrences('abc', 'abc'), 1);
	assert.equal(countOccurrences('abc', 'x'), 0);
});

test('an empty search text counts as no occurrences', () => {
	assert.equal(countOccurrences('abc', ''), 0);
});

test('counts overlapping occurrences, so an ambiguous edit is refused', () => {
	// "aa" starts at index 0 and at index 1 of "aaa": replacing "the" match
	// is ambiguous.
	assert.equal(countOccurrences('aaa', 'aa'), 2);
	assert.equal(countOccurrences('}\n}\n}', '}\n}'), 2);
});
