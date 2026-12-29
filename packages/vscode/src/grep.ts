/**
 * Line matching for the grep tool. No vscode import, so it can be tested
 * outside the IDE.
 */

import * as fs from 'fs';
import * as path from 'path';
import { Worker } from 'worker_threads';
import { isNoisyEntry, isProbablyBinary } from './fileFilters';
import { findUnsaved, UnsavedFile } from './unsavedChanges';
import { resolveInsideRoot } from './workspacePaths';

/**
 * Compiles a model-supplied pattern. Throws SyntaxError when invalid.
 * Deliberately no 'g' flag: test() on a global regex is stateful
 * (lastIndex carries over), which skips matches on the following line.
 */
export function compileGrepPattern(pattern: string): RegExp {
	return new RegExp(pattern);
}

/** Lines of `content` that match `regex`, numbered from 1. */
export function findMatchingLines(
	content: string,
	regex: RegExp
): Array<{ lineNumber: number; text: string }> {
	const matches: Array<{ lineNumber: number; text: string }> = [];
	// Split on \r\n too: a trailing \r would stop `$` matching and leak into
	// the results for Windows-style files.
	const lines = content.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		if (regex.test(lines[i])) {
			matches.push({ lineNumber: i + 1, text: lines[i] });
		}
	}
	return matches;
}

export interface SearchLimits {
	maxMatches: number;
	/** Files larger than this are skipped. */
	maxFileBytes: number;
	/** Longer lines are cut to the part around the match. */
	maxLineChars: number;
	maxTotalChars: number;
}

export interface SearchResult {
	/** "path:line: text", path relative to the workspace root. */
	matches: string[];
	/** The search stopped at a limit, so there may be more matches. */
	capped: boolean;
	/** How many matching lines were cut. */
	shortened: number;
	skippedBinary: number;
	skippedLarge: number;
	skippedUnreadable: number;
}

/**
 * `line`, or the part around its first match if it is over `maxChars`, with
 * "…" where it was cut. One line of a minified file can be longer than the
 * model's whole context.
 */
function excerpt(line: string, regex: RegExp, maxChars: number): string {
	if (line.length <= maxChars) return line;
	const match = regex.exec(line);
	const matchStart = match?.index ?? 0;
	const spare = Math.max(0, maxChars - (match?.[0].length ?? 0));
	const start = Math.min(Math.max(0, matchStart - Math.floor(spare / 2)), line.length - maxChars);
	const end = start + maxChars;
	const part = line
		.slice(start, end)
		// Half an emoji is invalid text, which a server may refuse to read.
		.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
	return (start > 0 ? '…' : '') + part + (end < line.length ? '…' : '');
}

/**
 * Searches `target` (a file, or a folder walked recursively, skipping noisy
 * entries) for lines matching `regex`. Throws if `target` is missing or is
 * neither a file nor a folder. A folder or file that can't be read is
 * skipped and counted, so one bad entry doesn't fail the whole search.
 * Symlinks to folders are not followed, and symlinked files that point
 * outside `root` are not read. Files in `unsaved` are searched as the editor
 * shows them.
 */
export async function searchFiles(
	root: string,
	target: string,
	regex: RegExp,
	limits: SearchLimits,
	unsaved: UnsavedFile[] = []
): Promise<SearchResult> {
	const result: SearchResult = {
		matches: [],
		capped: false,
		shortened: 0,
		skippedBinary: 0,
		skippedLarge: 0,
		skippedUnreadable: 0,
	};
	let totalChars = 0;
	const stat = await fs.promises.stat(target);
	const files: string[] = [];

	const collect = async (dir: string): Promise<void> => {
		let entries: fs.Dirent[];
		try {
			entries = await fs.promises.readdir(dir, { withFileTypes: true });
		} catch {
			result.skippedUnreadable++;
			return;
		}
		for (const entry of entries) {
			if (isNoisyEntry(entry.name)) continue;
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				await collect(full);
			} else {
				files.push(full);
			}
		}
	};

	if (stat.isDirectory()) {
		await collect(target);
	} else if (stat.isFile()) {
		files.push(target);
	} else {
		throw new Error('Not a file or directory');
	}

	for (const file of files) {
		if (resolveInsideRoot(root, file) === null) continue;
		let buffer: Buffer;
		try {
			// stat follows symlinks: a link to a folder lands here and is
			// skipped; a link to a file is searched.
			const fileStat = await fs.promises.stat(file);
			if (!fileStat.isFile()) continue;
			const text = findUnsaved(unsaved, file)?.text;
			if ((text === undefined ? fileStat.size : Buffer.byteLength(text, 'utf8')) > limits.maxFileBytes) {
				result.skippedLarge++;
				continue;
			}
			buffer = text === undefined ? await fs.promises.readFile(file) : Buffer.from(text, 'utf8');
		} catch {
			result.skippedUnreadable++;
			continue;
		}
		if (isProbablyBinary(buffer)) {
			result.skippedBinary++;
			continue;
		}

		const rel = path.relative(root, file);
		for (const match of findMatchingLines(buffer.toString('utf8'), regex)) {
			const text = excerpt(match.text, regex, limits.maxLineChars);
			const line = `${rel}:${match.lineNumber}: ${text.trim()}`;
			totalChars += line.length + 1;
			if (totalChars > limits.maxTotalChars) {
				result.capped = true;
				return result;
			}
			result.matches.push(line);
			if (text !== match.text) result.shortened++;
			if (result.matches.length >= limits.maxMatches) {
				result.capped = true;
				return result;
			}
		}
	}
	return result;
}

/**
 * Runs searchFiles in a worker thread and gives up after `timeoutMs`.
 * A regex call can't be interrupted on the thread running it, so a
 * catastrophically backtracking pattern would otherwise block the
 * extension host (and every other extension in the window) indefinitely.
 */
export function searchInWorker(
	root: string,
	target: string,
	pattern: string,
	limits: SearchLimits,
	timeoutMs: number,
	unsaved: UnsavedFile[] = []
): Promise<SearchResult> {
	return new Promise((resolve, reject) => {
		const worker = new Worker(path.join(__dirname, 'grepWorker.js'), {
			workerData: { root, target, pattern, limits, unsaved },
		});
		const timer = setTimeout(() => {
			void worker.terminate();
			reject(
				new Error(
					`Search timed out after ${timeoutMs / 1000}s. The pattern may backtrack ` +
						'heavily (e.g. nested quantifiers like (a+)+); try a simpler one.'
				)
			);
		}, timeoutMs);
		worker.once('message', (message: { ok: true; result: SearchResult } | { ok: false; message: string }) => {
			clearTimeout(timer);
			if (message.ok) resolve(message.result);
			else reject(new Error(message.message));
		});
		worker.once('error', (err) => {
			clearTimeout(timer);
			reject(err);
		});
	});
}
