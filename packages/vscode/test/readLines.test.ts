import assert from 'node:assert/strict';
import { test } from 'node:test';
import { READ_FILE_MAX_CHARS, READ_FILE_MAX_LINES } from '@locai/core';
import { readLines } from '../src/readLines';

const numbered = (count: number) => Array.from({ length: count }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

/** The text returned, without the note about the rest of the file. */
function read(text: string, start?: unknown, end?: unknown) {
	const result = readLines(text, start, end);
	assert.ok('content' in result, JSON.stringify(result));
	const [body, note] = result.content.split('\n\n[');
	return { content: result.content, lines: body.split('\n'), note: note && `[${note}` };
}

function refusal(text: string, start?: unknown, end?: unknown): string {
	const result = readLines(text, start, end);
	assert.ok('error' in result, JSON.stringify(result));
	return result.error;
}

test('a short file is returned exactly as it is', () => {
	for (const text of ['', 'one', 'a\nb\n', 'a\r\nb\r\n', '\n\n', numbered(READ_FILE_MAX_LINES)]) {
		assert.equal(read(text).content, text);
	}
});

test('a long file stops at the line limit and says how to carry on', () => {
	const { lines, note } = read(numbered(2140));
	assert.equal(lines.length, READ_FILE_MAX_LINES);
	assert.equal(lines[lines.length - 1], 'line 500');
	assert.equal(note, '[Lines 1-500 of 2140. To continue, call read_file with start_line 501.]');
});

test('following the notes reads every line exactly once', () => {
	const seen: string[] = [];
	let start: number | undefined = 1;
	while (start !== undefined) {
		const { lines, note } = read(numbered(1234), start);
		seen.push(...lines);
		const next: RegExpMatchArray | null = note?.match(/start_line (\d+)/) ?? null;
		start = next ? Number(next[1]) : undefined;
	}
	assert.equal(seen.join('\n') + '\n', numbered(1234));
});

test('chosen lines are returned, both ends included', () => {
	const { lines, note } = read(numbered(100), 10, 12);
	assert.deepEqual(lines, ['line 10', 'line 11', 'line 12']);
	assert.equal(note, '[Lines 10-12 of 100. To continue, call read_file with start_line 13.]');
});

test('reading up to the end does not offer to continue', () => {
	assert.equal(read(numbered(100), 99).note, '[Lines 99-100 of 100.]');
	assert.equal(read(numbered(100), 99, 5000).note, '[Lines 99-100 of 100.]');
});

test('a chosen range is still held to the line limit', () => {
	assert.equal(read(numbered(2000), 101, 2000).note, '[Lines 101-600 of 2000. To continue, call read_file with start_line 601.]');
});

test('the character limit ends on a whole line', () => {
	const line = 'x'.repeat(999);
	const { lines, note } = read(`${line}\n`.repeat(50));
	assert.ok(lines.every((l) => l === line));
	assert.equal(lines.length, READ_FILE_MAX_CHARS / 1000);
	assert.match(note!, /^\[Lines 1-20 of 50\. To continue, .* start_line 21\.\]$/);
});

test('one enormous line is cut, and the next line can still be reached', () => {
	const { lines, note } = read(`${'x'.repeat(READ_FILE_MAX_CHARS + 1)}\nend\n`);
	assert.equal(lines[0].length, READ_FILE_MAX_CHARS);
	assert.match(note!, /Line 1 of 2, cut to its first 20000 characters/);
	assert.match(note!, /start_line 2\./);
});

test('numbers sent as text are accepted, as small models do that', () => {
	assert.deepEqual(read(numbered(100), '10', '11').lines, ['line 10', 'line 11']);
	assert.equal(read('a\n', null, null).content, 'a\n');
});

test('lines that make no sense are refused, saying why', () => {
	for (const bad of [0, -5, 1.5, 'ten', '', true, []]) {
		assert.match(refusal(numbered(10), bad), /start_line must be a whole number/, JSON.stringify(bad));
		assert.match(refusal(numbered(10), 1, bad), /end_line must be a whole number/, JSON.stringify(bad));
	}
	assert.match(refusal(numbered(10), 5, 4), /end_line \(4\) is before start_line \(5\)/);
	assert.match(refusal(numbered(10), 11), /only has 10 lines/);
	assert.match(refusal('one', 2), /only has 1 line\./);
});
