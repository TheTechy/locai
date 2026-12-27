import { READ_FILE_MAX_CHARS, READ_FILE_MAX_LINES } from '@locai/core';

/**
 * The part of a file the model asked for, within read_file's limits. Unless
 * that is the whole file, a note at the end says which lines these are and
 * how to get the rest. `start` and `end` come straight from the model.
 */
export function readLines(text: string, start?: unknown, end?: unknown): { content: string } | { error: string } {
	const from = lineNumber(start) ?? 1;
	const to = lineNumber(end) ?? Infinity;
	if (Number.isNaN(from)) return { error: 'start_line must be a whole number, 1 or more.' };
	if (Number.isNaN(to)) return { error: 'end_line must be a whole number, 1 or more.' };
	if (to < from) return { error: `end_line (${to}) is before start_line (${from}).` };

	const lines = text.split('\n');
	// The newline ending the last line doesn't start another one.
	if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
	const total = lines.length;
	if (from > total) {
		return { error: `The file only has ${total} ${total === 1 ? 'line' : 'lines'}.` };
	}

	const wanted = lines.slice(from - 1, Math.min(to, from - 1 + READ_FILE_MAX_LINES));
	const shown: string[] = [];
	let chars = 0;
	for (const line of wanted) {
		chars += line.length + 1;
		if (chars > READ_FILE_MAX_CHARS) break;
		shown.push(line);
	}
	const cutLine = shown.length === 0;
	if (cutLine) shown.push(wanted[0].slice(0, READ_FILE_MAX_CHARS));
	if (!cutLine && shown.length === total) return { content: text };

	const last = from - 1 + shown.length;
	const range = cutLine
		? `Line ${from} of ${total}, cut to its first ${READ_FILE_MAX_CHARS} characters.`
		: `Lines ${from}-${last} of ${total}.`;
	const next = last < total ? ` To continue, call read_file with start_line ${last + 1}.` : '';
	return { content: `${shown.join('\n')}\n\n[${range}${next}]` };
}

/** Undefined if left out, NaN if unusable. Small models often send numbers as text. */
function lineNumber(value: unknown): number | undefined {
	if (value === undefined || value === null) return undefined;
	const number = typeof value === 'string' && value.trim() ? Number(value) : value;
	return typeof number === 'number' && Number.isInteger(number) && number >= 1 ? number : NaN;
}
