import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDeletionDiff, buildUnifiedDiff } from '../src/diff';

const MAX = 200;
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);

test('shows a one-line edit with surrounding context', () => {
	const before = lines(10).join('\n');
	const after = before.replace('line 6', 'LINE SIX');

	assert.equal(
		buildUnifiedDiff(before, after, 'a.txt', MAX),
		[
			'--- a/a.txt',
			'+++ b/a.txt',
			'@@ -3,7 +3,7 @@',
			' line 3',
			' line 4',
			' line 5',
			'-line 6',
			'+LINE SIX',
			' line 7',
			' line 8',
			' line 9',
		].join('\n')
	);
});

test('limits context to what exists at the start and end of the file', () => {
	assert.equal(
		buildUnifiedDiff('a\nb', 'A\nb', 'x.txt', MAX),
		['--- a/x.txt', '+++ b/x.txt', '@@ -1,2 +1,2 @@', '-a', '+A', ' b'].join('\n')
	);
});

test('shows an inserted line with no removals', () => {
	const diff = buildUnifiedDiff('a\nc', 'a\nb\nc', 'x.txt', MAX);
	assert.deepEqual(changedLines(diff), ['+b']);
});

test('a new file shows only added lines', () => {
	assert.deepEqual(changedLines(buildUnifiedDiff('', 'one\ntwo', 'new.txt', MAX)), ['+one', '+two']);
	assert.deepEqual(changedLines(buildUnifiedDiff('', 'one\ntwo\n', 'new.txt', MAX)), ['+one', '+two']);
});

test('deleting all content shows only removed lines', () => {
	assert.deepEqual(changedLines(buildDeletionDiff('old.txt', 'one\ntwo', false, 7, MAX)), ['-one', '-two']);
	assert.deepEqual(changedLines(buildDeletionDiff('old.txt', 'one\ntwo\n', false, 8, MAX)), ['-one', '-two']);
});

test('summarises a binary file deletion in one line', () => {
	const diff = buildDeletionDiff('image.png', '', true, 2048, MAX);
	assert.deepEqual(changedLines(diff), ['-Binary file (2048 bytes) — will be moved to trash.']);
	assert.match(diff, /\+\+\+ \/dev\/null/);
});

test('truncates long diffs with a note', () => {
	const diff = buildUnifiedDiff('', lines(50).join('\n'), 'big.txt', 10).split('\n');
	assert.equal(diff.length, 11);
	assert.equal(diff[10], '... diff truncated at 10 lines.');
});

/** The +/- lines of a diff, without the ---/+++ header. */
function changedLines(diff: string): string[] {
	return diff
		.split('\n')
		.filter((l) => (l.startsWith('+') || l.startsWith('-')) && !l.startsWith('+++') && !l.startsWith('---'));
}
