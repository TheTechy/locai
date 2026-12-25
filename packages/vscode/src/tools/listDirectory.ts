import * as fs from 'fs';
import { LIST_DIRECTORY_MAX_ENTRIES, ToolCall, ToolResult } from '@locai/core';
import { isNoisyEntry } from '../fileFilters';
import { describeError, fail, ok, parseArgs, resolveWorkspacePath } from './common';

export async function executeListDirectory(call: ToolCall): Promise<ToolResult> {
	const args = parseArgs<{ path?: string }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for list_directory.');

	// Omitted or empty path means the workspace root.
	const rawPath = typeof args.path === 'string' && args.path.trim() ? args.path : '.';
	const { target, error } = resolveWorkspacePath(call, rawPath);
	if (error) return error;

	try {
		const stat = await fs.promises.stat(target!);
		if (!stat.isDirectory()) {
			return fail(call, `Not a directory: ${rawPath}`);
		}

		const entries = await fs.promises.readdir(target!, { withFileTypes: true });
		const visible = entries.filter((entry) => !isNoisyEntry(entry.name));
		visible.sort((a, b) => {
			// Directories first, then case-insensitive name.
			const aDir = a.isDirectory() ? 0 : 1;
			const bDir = b.isDirectory() ? 0 : 1;
			if (aDir !== bDir) return aDir - bDir;
			return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
		});

		const truncated = visible.length > LIST_DIRECTORY_MAX_ENTRIES;
		const shown = truncated ? visible.slice(0, LIST_DIRECTORY_MAX_ENTRIES) : visible;

		const lines = shown.map((entry) =>
			entry.isDirectory() ? `${entry.name}/` : entry.name
		);
		if (truncated) {
			lines.push(
				`... and ${visible.length - LIST_DIRECTORY_MAX_ENTRIES} more entries ` +
				`(capped at ${LIST_DIRECTORY_MAX_ENTRIES}).`
			);
		}
		if (lines.length === 0) {
			lines.push('(empty directory)');
		}

		return ok(call, lines.join('\n'));
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to list ${rawPath}: ${message}`);
	}
}
