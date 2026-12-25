/**
 * File writes guarded against changes made while the user reviewed a diff.
 * Plain Node fs, no vscode import, so it can be tested outside the IDE.
 */

import * as fs from 'fs';
import * as path from 'path';

/**
 * Writes `content` to `target` only if the file still matches what the
 * user reviewed. `expected` is the content shown in the diff, or null if
 * the file did not exist then. Creates missing parent directories.
 */
export async function writeFileIfUnchanged(
	target: string,
	expected: string | null,
	content: string
): Promise<'written' | 'changed'> {
	const current = await readIfExists(target);
	if (current !== expected) return 'changed';
	await fs.promises.mkdir(path.dirname(target), { recursive: true });
	await fs.promises.writeFile(target, content, 'utf8');
	return 'written';
}

/** File content, or null if it does not exist. Other read errors propagate. */
async function readIfExists(target: string): Promise<string | null> {
	try {
		return await fs.promises.readFile(target, 'utf8');
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw err;
	}
}
