import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { FIND_PATH_MAX_MATCHES, ToolCall, ToolResult } from '@locai/core';
import { isNoisyEntry } from '../fileFilters';
import { createGlobMatcher } from '../glob';
import { describeError, fail, ok, parseArgs } from './common';

export async function executeFindPath(call: ToolCall): Promise<ToolResult> {
	const args = parseArgs<{ pattern?: string }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for find_path.');

	if (typeof args.pattern !== 'string' || !args.pattern.trim()) {
		return fail(call, 'find_path requires a non-empty "pattern" argument.');
	}

	const folder = vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		return fail(call, 'No workspace folder is open; cannot search for files.');
	}

	try {
		const matcher = createGlobMatcher(args.pattern);
		const matches: string[] = [];
		let scanned = 0;
		let skipped = 0;

		const walk = async (dir: string): Promise<void> => {
			if (matches.length >= FIND_PATH_MAX_MATCHES) return;
			const entries = await fs.promises.readdir(dir, { withFileTypes: true });
			for (const entry of entries) {
				if (matches.length >= FIND_PATH_MAX_MATCHES) return;
				if (isNoisyEntry(entry.name)) {
					skipped++;
					continue;
				}
				const full = path.join(dir, entry.name);
				const rel = path.relative(folder.uri.fsPath, full);
				if (entry.isDirectory()) {
					await walk(full);
				} else {
					scanned++;
					if (matcher(rel)) matches.push(rel);
				}
			}
		};

		await walk(folder.uri.fsPath);
		matches.sort();

		const truncated = scanned > FIND_PATH_MAX_MATCHES || matches.length >= FIND_PATH_MAX_MATCHES;
		const shown = truncated ? matches.slice(0, FIND_PATH_MAX_MATCHES) : matches;

		const lines = shown.length > 0 ? [...shown] : ['(no matches)'];
		if (truncated && shown.length < matches.length) {
			lines.push(
				`... and ${matches.length - shown.length} more matches ` +
				`(capped at ${FIND_PATH_MAX_MATCHES}).`
			);
		} else if (truncated) {
			lines.push(`(capped at ${FIND_PATH_MAX_MATCHES} matches)`);
		}

		return ok(call, lines.join('\n'));
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to search for ${args.pattern}: ${message}`);
	}
}
