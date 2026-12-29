import * as fs from 'fs';
import { READ_FILE_MAX_BYTES, ToolCall, ToolResult } from '@locai/core';
import { isProbablyBinary } from '../fileFilters';
import { readLines } from '../readLines';
import { findUnsaved } from '../unsavedChanges';
import { describeError, fail, ok, parseArgs, resolveWorkspacePath, unsavedFiles } from './common';

export async function executeReadFile(call: ToolCall): Promise<ToolResult> {
	const args = parseArgs<{ path?: string; start_line?: unknown; end_line?: unknown }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for read_file.');

	const { target, error } = resolveWorkspacePath(call, args.path);
	if (error) return error;

	try {
		// What the user sees in the editor, rather than an older version on disk.
		const unsaved = findUnsaved(unsavedFiles(), target!)?.text;
		const stat = await fs.promises.stat(target!);
		if (!stat.isFile()) {
			return fail(call, `Not a file: ${args.path}`);
		}
		const size = unsaved === undefined ? stat.size : Buffer.byteLength(unsaved, 'utf8');
		if (size > READ_FILE_MAX_BYTES) {
			return fail(call, `File too large to read (${size} bytes, limit ${READ_FILE_MAX_BYTES}). Tell the user it is too large.`);
		}

		const buffer = unsaved === undefined ? await fs.promises.readFile(target!) : Buffer.from(unsaved, 'utf8');
		if (isProbablyBinary(buffer)) {
			return fail(call, `${args.path} appears to be a binary file; refusing to return its contents.`);
		}

		const result = readLines(buffer.toString('utf8'), args.start_line, args.end_line);
		return 'error' in result ? fail(call, `Cannot read ${args.path}: ${result.error}`) : ok(call, result.content);
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to read ${args.path}: ${message}`);
	}
}
