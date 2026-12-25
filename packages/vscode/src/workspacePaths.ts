/**
 * Keeps model-supplied paths inside the workspace. No vscode import, so it
 * can be tested outside the IDE.
 */

import * as fs from 'fs';
import * as path from 'path';

/**
 * Resolves `rawPath` against `root` and returns it, or null if it leads
 * outside `root`. Symlinks are followed before checking, so a link inside
 * the workspace that points elsewhere is refused. Paths that don't exist
 * yet (new files, new folders) are checked through their deepest existing
 * parent. Fails closed: anything that can't be resolved is refused.
 */
export function resolveInsideRoot(root: string, rawPath: string): string | null {
	const target = path.resolve(root, rawPath);
	if (!isWithin(root, target)) return null;

	let realRoot: string;
	try {
		realRoot = fs.realpathSync(root);
	} catch {
		return null;
	}
	const realTarget = realpathOfExistingPart(target);
	if (realTarget === null || !isWithin(realRoot, realTarget)) return null;
	return target;
}

function isWithin(root: string, candidate: string): boolean {
	return candidate === root || candidate.startsWith(root + path.sep);
}

/**
 * Real path of `target`, resolving symlinks in the part of it that exists
 * and appending the rest unchanged. Null if it can't be resolved safely.
 */
export function realpathOfExistingPart(target: string): string | null {
	const missing: string[] = [];
	let current = target;
	for (;;) {
		try {
			return path.join(fs.realpathSync(current), ...missing);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return null;
			// realpath reports ENOENT for a dangling symlink too. Writing
			// through one would create its target, wherever that is.
			if (isSymlink(current)) return null;
			const parent = path.dirname(current);
			if (parent === current) return null;
			missing.unshift(path.basename(current));
			current = parent;
		}
	}
}

function isSymlink(p: string): boolean {
	try {
		return fs.lstatSync(p).isSymbolicLink();
	} catch {
		return false;
	}
}
