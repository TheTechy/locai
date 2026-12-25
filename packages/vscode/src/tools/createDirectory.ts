import * as fs from 'fs';
import { ToolCall, ToolResult } from '@locai/core';
import { describeError, fail, ok, parseArgs, resolveWorkspacePath } from './common';

/**
 * Creates a directory (and any missing parents) in the workspace. If the
 * directory already exists, returns an informational error so the model
 * knows no action was taken. Non-destructive, so no confirmation prompt.
 */
export async function executeCreateDirectory(call: ToolCall): Promise<ToolResult> {
	const args = parseArgs<{ path?: string }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for create_directory.');

	if (typeof args.path !== 'string' || !args.path.trim()) {
		return fail(call, 'create_directory requires a non-empty "path" argument.');
	}

	const { target, error } = resolveWorkspacePath(call, args.path);
	if (error) return error;

	try {
		// Check if it already exists.
		const stat = await fs.promises.stat(target!);
		if (stat.isDirectory()) {
			// Informational, not a failure — but an error so the model knows
			// nothing was done.
			return fail(call, `Directory already exists: ${args.path}`);
		}
		// Path exists but is a file, not a directory.
		return fail(call, `Cannot create directory: ${args.path} is an existing file.`);
	} catch (err) {
		// File doesn't exist — good, we can create it.
		if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
			const message = describeError(err);
			return fail(call, `Failed to check ${args.path}: ${message}`);
		}
	}

	try {
		await fs.promises.mkdir(target!, { recursive: true });
		return ok(call, `Created directory ${args.path}.`);
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to create directory ${args.path}: ${message}`);
	}
}
