import * as fs from 'fs';
import * as vscode from 'vscode';
import { ToolCall, ToolResult } from '@locai/core';
import { describeError, fail, ok, parseArgs, resolveWorkspacePath } from './common';

/**
 * Copies a workspace path to the system clipboard. Read-only and
 * non-destructive, so no confirmation prompt is needed. Verifies the path
 * exists and is inside the workspace before copying.
 */
export async function executeCopyPath(call: ToolCall): Promise<ToolResult> {
	const args = parseArgs<{ path?: string }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for copy_path.');

	if (typeof args.path !== 'string' || !args.path.trim()) {
		return fail(call, 'copy_path requires a non-empty "path" argument.');
	}

	const { target, error } = resolveWorkspacePath(call, args.path);
	if (error) return error;

	try {
		// Verify the path exists (and is a file or directory).
		const stat = await fs.promises.stat(target!);
		if (!stat.isFile() && !stat.isDirectory()) {
			return fail(call, `Not a file or directory: ${args.path}`);
		}

		// Copy the workspace-relative path to the clipboard. Use the
		// model-supplied relative path (normalized) so it's portable across
		// machines, rather than the absolute fs path.
		const relPath = args.path.trim().replace(/\\/g, '/');
		await vscode.env.clipboard.writeText(relPath);
		return ok(call, `Copied path to clipboard: ${relPath}`);
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to copy path ${args.path}: ${message}`);
	}
}
