/**
 * Diff text for the approval cards. No vscode import, so it can be tested
 * outside the IDE.
 */

/**
 * Builds a compact unified diff (old vs new) for display. Uses a simple
 * line-based LCS-free approach: walk both line arrays, emitting context,
 * '-', and '+' lines. Capped at `maxLines` with a truncation
 * note. Not a full git-style diff, but sufficient for reviewing a single
 * edit in the chat card.
 */
export function buildUnifiedDiff(
	oldText: string,
	newText: string,
	relPath: string,
	maxLines: number
): string {
	const oldLines = toLines(oldText);
	const newLines = toLines(newText);

	// Find the first and last differing line to bound the hunk.
	let start = 0;
	while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
		start++;
	}
	let oldEnd = oldLines.length - 1;
	let newEnd = newLines.length - 1;
	while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
		oldEnd--;
		newEnd--;
	}

	const contextBefore = Math.min(start, 3);
	const contextAfter = Math.min(oldLines.length - 1 - oldEnd, 3);
	const hunkStart = Math.max(0, start - contextBefore);
	const hunkOldEnd = Math.min(oldLines.length - 1, oldEnd + contextAfter);
	const hunkNewEnd = Math.min(newLines.length - 1, newEnd + contextAfter);

	const lines: string[] = [`--- a/${relPath}`, `+++ b/${relPath}`];
	const oldStart = hunkStart + 1;
	const oldCount = hunkOldEnd - hunkStart + 1;
	const newCount = hunkNewEnd - hunkStart + 1;
	lines.push(`@@ -${oldStart},${oldCount} +${oldStart},${newCount} @@`);

	for (let i = hunkStart; i < start; i++) {
		lines.push(` ${oldLines[i]}`);
	}
	for (let i = start; i <= oldEnd; i++) {
		lines.push(`-${oldLines[i]}`);
	}
	for (let i = start; i <= newEnd; i++) {
		lines.push(`+${newLines[i]}`);
	}
	for (let i = oldEnd + 1; i <= hunkOldEnd; i++) {
		lines.push(` ${oldLines[i]}`);
	}

	if (lines.length > maxLines) {
		const truncated = lines.slice(0, maxLines);
		truncated.push(`... diff truncated at ${maxLines} lines.`);
		return truncated.join('\n');
	}
	return lines.join('\n');
}

/**
 * Builds the deletion diff card content. Text files show their content as
 * '-' lines (capped at `maxLines`); binary files get a
 * single summary line. The all-minus style reuses the existing diff card
 * UI with Accept/Reject buttons.
 */
export function buildDeletionDiff(
	relPath: string,
	original: string,
	binary: boolean,
	size: number,
	maxLines: number
): string {
	if (binary) {
		return [
			`--- a/${relPath}`,
			`+++ /dev/null`,
			`@@ -1,1 +0,0 @@`,
			`-Binary file (${size} bytes) — will be moved to trash.`,
		].join('\n');
	}
	return buildUnifiedDiff(original, '', relPath, maxLines);
}

/**
 * Splits text into lines. Empty text has no lines, and a final newline
 * doesn't start another one; otherwise a new or deleted file would show a
 * phantom blank line being removed or added.
 */
function toLines(text: string): string[] {
	if (text === '') return [];
	return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
}
