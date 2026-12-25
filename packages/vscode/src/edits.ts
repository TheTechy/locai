/**
 * Text replacement for the edit_file tool. No vscode import, so it can be
 * tested outside the IDE.
 */

/**
 * Replaces the first occurrence of `search` in `content` with `replacement`,
 * inserting the replacement verbatim. A plain string passed as the second
 * argument of String.replace expands `$$`, `$&`, `` $` `` and `$'`; passing a
 * function instead turns that off.
 */
export function replaceLiteral(content: string, search: string, replacement: string): string {
	return content.replace(search, () => replacement);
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
