import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countOccurrences, matchLineEndings, replaceOnce } from '../src/edits';

test('replaces the search text with the replacement', () => {
	assert.deepEqual(replaceOnce('a OLD b', 'OLD', 'NEW'), { updated: 'a NEW b' });
});

test('inserts $$ literally', () => {
	assert.deepEqual(replaceOnce('a OLD b', 'OLD', 'echo $$'), { updated: 'a echo $$ b' });
});

test('inserts $& literally', () => {
	assert.deepEqual(replaceOnce('a OLD b', 'OLD', "s.replace(re, '$&')"), { updated: "a s.replace(re, '$&') b" });
});

test('inserts $1 and $<name> literally', () => {
	assert.deepEqual(replaceOnce('x OLD', 'OLD', '$1 $<name>'), { updated: 'x $1 $<name>' });
});

test('inserts $` and $\' literally', () => {
	assert.deepEqual(replaceOnce('a OLD b', 'OLD', "$` $'"), { updated: "a $` $' b" });
});

test('treats regex characters in the search text literally', () => {
	assert.deepEqual(replaceOnce('call(a.b) callXaYb', 'call(a.b)', 'done'), { updated: 'done callXaYb' });
});

test('reports how often the text appears when that is not exactly once', () => {
	assert.deepEqual(replaceOnce('a b', 'x', 'y'), { occurrences: 0 });
	assert.deepEqual(replaceOnce('a b a', 'a', 'y'), { occurrences: 2 });
	assert.deepEqual(replaceOnce('a\r\nb\na\nb', 'a\nb', 'y'), { occurrences: 2 });
});

test('finds several lines in a file with Windows line endings, and keeps them', () => {
	assert.deepEqual(replaceOnce('1\r\na\r\nb\r\nc\r\n', 'a\nb', 'a\nnew\nb'), {
		updated: '1\r\na\r\nnew\r\nb\r\nc\r\n',
	});
});

test('lines added to a single line get the line endings of the file', () => {
	assert.deepEqual(replaceOnce('a\r\nb\r\n', 'a', 'a\nnew'), { updated: 'a\r\nnew\r\nb\r\n' });
	assert.deepEqual(replaceOnce('a\r\nb', 'b', 'b\nnew'), { updated: 'a\r\nb\r\nnew' });
	assert.deepEqual(replaceOnce('a\nb\n', 'a', 'a\r\nnew'), { updated: 'a\nnew\nb\n' });
	assert.deepEqual(replaceOnce('a', 'a', 'a\nnew'), { updated: 'a\nnew' });
});

test('leaves the rest of a file with mixed line endings alone', () => {
	assert.deepEqual(replaceOnce('a\r\nb\nc\nd\r\n', 'b\nc', 'b\nnew\nc'), {
		updated: 'a\r\nb\nnew\nc\nd\r\n',
	});
});

test('can match text that starts or ends with a line break', () => {
	assert.deepEqual(replaceOnce('a\r\nb\r\nc', '\nb\n', '\n'), { updated: 'a\r\nc' });
});

// ---- matchLineEndings (write_file replacing a whole file) --------------------

test('a rewritten file keeps the line endings it had', () => {
	assert.equal(matchLineEndings('x\ny\n', 'a\r\nb\r\n'), 'x\r\ny\r\n');
	assert.equal(matchLineEndings('x\r\ny\n', 'a\r\nb\r\n'), 'x\r\ny\r\n');
	assert.equal(matchLineEndings('x\r\ny\r\n', 'a\nb\n'), 'x\ny\n');
});

test('a rewritten file that had no line breaks gets plain ones', () => {
	assert.equal(matchLineEndings('x\ny', 'a'), 'x\ny');
	assert.equal(matchLineEndings('x\ny', ''), 'x\ny');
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
