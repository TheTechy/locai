import * as fs from 'fs';
import { READ_FILE_MAX_BYTES, ToolCall, ToolResult } from '@locai/core';
import { isProbablyBinary } from '../fileFilters';
import { readLines } from '../readLines';
import { describeError, fail, ok, parseArgs, resolveWorkspacePath } from './common';

export async function executeReadFile(call: ToolCall): Promise<ToolResult> {
	const args = parseArgs<{ path?: string; start_line?: unknown; end_line?: unknown }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for read_file.');

	const { target, error } = resolveWorkspacePath(call, args.path);
	if (error) return error;

	try {
		const stat = await fs.promises.stat(target!);
		if (!stat.isFile()) {
			return fail(call, `Not a file: ${args.path}`);
		}
		if (stat.size > READ_FILE_MAX_BYTES) {
			return fail(call, `File too large to read (${stat.size} bytes, limit ${READ_FILE_MAX_BYTES}). Tell the user it is too large.`);
		}

		const buffer = await fs.promises.readFile(target!);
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
