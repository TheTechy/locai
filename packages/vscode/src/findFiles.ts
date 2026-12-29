/**
 * Finding files by name for the find_path tool. No vscode import, so it can
 * be tested outside the IDE.
 */

import * as fs from 'fs';
import * as path from 'path';
import { isNoisyEntry } from './fileFilters';
import { createGlobMatcher } from './glob';

export interface FoundFiles {
	/** Sorted paths, relative to the root. */
	matches: string[];
	/** Whether there are more than `maxMatches`. */
	capped: boolean;
	/** Folders that couldn't be read, so may hold more. */
	skippedUnreadable: number;
}

/** Files under `root` whose relative path matches the glob, leaving out noisy entries. */
export async function findFiles(root: string, pattern: string, maxMatches: number): Promise<FoundFiles> {
	const matcher = createGlobMatcher(pattern);
	const matches: string[] = [];
	let skippedUnreadable = 0;

	const walk = async (dir: string): Promise<void> => {
		let entries: fs.Dirent[];
		try {
			entries = await fs.promises.readdir(dir, { withFileTypes: true });
		} catch (err) {
			if (dir === root) throw err;
			skippedUnreadable++;
			return;
		}
		for (const entry of entries) {
			// One too many is how we know there are more.
			if (matches.length > maxMatches) return;
			if (isNoisyEntry(entry.name)) continue;
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(full);
			} else {
				const rel = path.relative(root, full);
				if (matcher(rel)) matches.push(rel);
			}
		}
	};

	await walk(root);
	const capped = matches.length > maxMatches;
	return { matches: matches.slice(0, maxMatches).sort(), capped, skippedUnreadable };
}
