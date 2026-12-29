/**
 * Files the user has changed in the editor but not saved. The file tools work
 * on the disk, so without this the model would read old text, and its edits
 * would clash with the user's. No vscode import, so it can be tested outside
 * the IDE.
 */

import * as fs from 'fs';
import * as path from 'path';

export interface UnsavedFile {
	/** Absolute path. */
	path: string;
	/** What the editor shows; undefined if it isn't plain text, such as a notebook. */
	text?: string;
}

/** The unsaved version of `target`, if there is one. */
export function findUnsaved(files: UnsavedFile[], target: string): UnsavedFile | undefined {
	return files.find((file) => isSameFile(file.path, target));
}

/**
 * Why `target`, a file or a folder, must not be changed, or null if it may
 * be. Worded for the model.
 */
export function unsavedReason(files: UnsavedFile[], target: string): string | null {
	const inside = realPath(target) + path.sep;
	const file = files.find((f) => isSameFile(f.path, target) || realPath(f.path).startsWith(inside));
	if (!file) return null;
	return (
		`${path.basename(file.path)} has changes in the editor that the user hasn't saved, so nothing was changed. ` +
		'Do not retry yet. Ask the user to save the file or undo their changes, and to tell you when that is done.'
	);
}

/** Also true for a link to the file, or a different case where that makes no difference. */
function isSameFile(a: string, b: string): boolean {
	return a === b || realPath(a) === realPath(b);
}

/** The path as it is on disk; as given if it isn't there, such as a file deleted while open. */
function realPath(p: string): string {
	try {
		return fs.realpathSync.native(p);
	} catch {
		return p;
	}
}
