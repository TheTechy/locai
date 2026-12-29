/**
 * Text replacement for the edit_file tool. No vscode import, so it can be
 * tested outside the IDE.
 */

/**
 * Replaces `oldText` with `newText` if it appears exactly once; otherwise
 * says how many times it does. Line endings don't have to match: models write
 * \n even when the file uses \r\n. New lines get the ending used around them.
 */
export function replaceOnce(
	content: string,
	oldText: string,
	newText: string
): { updated: string } | { occurrences: number } {
	const search = toLf(oldText);
	const lfContent = toLf(content);
	const occurrences = countOccurrences(lfContent, search);
	if (occurrences !== 1) return { occurrences };

	const lfStart = lfContent.indexOf(search);
	const start = originalOffset(content, lfStart);
	const end = originalOffset(content, lfStart + search.length);
	const rest = content.slice(start);
	const replacement = matchLineEndings(newText, rest.includes('\n') ? rest : content);
	return { updated: content.slice(0, start) + replacement + content.slice(end) };
}

/** `text` with the kind of line ending `example` uses first, or \n if it has none. */
export function matchLineEndings(text: string, example: string): string {
	const ending = /\r?\n/.exec(example)?.[0] ?? '\n';
	return toLf(text).split('\n').join(ending);
}

function toLf(text: string): string {
	return text.replace(/\r\n/g, '\n');
}

/** Where a position in `toLf(content)` falls in `content` itself. */
function originalOffset(content: string, lfOffset: number): number {
	let offset = 0;
	for (let i = 0; i < lfOffset; i++) {
		offset += content.startsWith('\r\n', offset) ? 2 : 1;
	}
	return offset;
}

/**
 * Counts occurrences of needle in haystack, including overlapping ones:
 * edit_file refuses unless old_string appears exactly once, and "}\n}" at
 * two overlapping positions is just as ambiguous as at two separate ones.
 */
export function countOccurrences(haystack: string, needle: string): number {
	if (needle.length === 0) return 0;
	let count = 0;
	let idx = haystack.indexOf(needle);
	while (idx !== -1) {
		count++;
		idx = haystack.indexOf(needle, idx + 1);
	}
	return count;
}
