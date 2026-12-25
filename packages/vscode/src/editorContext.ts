/**
 * How the open file, or the text selected in it, is named when offered as an
 * attachment. No vscode import, so it can be tested outside the IDE.
 */

/** Zero-based, as in VS Code. */
interface Position {
	line: number;
	character: number;
}

export interface EditorContext {
	kind: 'file' | 'selection';
	/** What the model and the chat see: the path, and which lines. */
	name: string;
	/** Short form for the chip. */
	label: string;
}

export function describeEditorContext(
	path: string,
	{ start, end }: { start: Position; end: Position }
): EditorContext {
	const fileName = path.split(/[\\/]/).pop() || path;
	if (start.line === end.line && start.character === end.character) {
		return { kind: 'file', name: path, label: fileName };
	}
	const first = start.line + 1;
	// Selecting whole lines leaves the cursor at the start of the next one.
	const last = end.character === 0 && end.line > start.line ? end.line : end.line + 1;
	const lines = first === last ? String(first) : `${first}-${last}`;
	return {
		kind: 'selection',
		name: `${path} (${first === last ? 'line' : 'lines'} ${lines})`,
		label: `${fileName}:${lines}`,
	};
}
