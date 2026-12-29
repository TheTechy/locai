import * as vscode from 'vscode';
import { FIND_PATH_MAX_MATCHES, ToolCall, ToolResult } from '@locai/core';
import { findFiles } from '../findFiles';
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
		const { matches, capped, skippedUnreadable } = await findFiles(folder.uri.fsPath, args.pattern, FIND_PATH_MAX_MATCHES);

		const lines = matches.length > 0 ? [...matches] : ['(no matches)'];
		if (capped) lines.push(`(stopped at ${FIND_PATH_MAX_MATCHES} matches; there are more. Use a narrower pattern.)`);
		if (skippedUnreadable > 0) lines.push(`(skipped ${skippedUnreadable} unreadable folders)`);

		return ok(call, lines.join('\n'));
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to search for ${args.pattern}: ${message}`);
	}
}
