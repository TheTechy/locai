import * as vscode from 'vscode';
import { GREP_MAX_FILE_BYTES, GREP_MAX_MATCHES, GREP_TIMEOUT_MS, ToolCall, ToolResult } from '@locai/core';
import { compileGrepPattern, searchInWorker } from '../grep';
import { describeError, fail, ok, parseArgs, resolveWorkspacePath } from './common';

export async function executeGrep(call: ToolCall): Promise<ToolResult> {
	const args = parseArgs<{ pattern?: string; path?: string }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for grep.');

	if (typeof args.pattern !== 'string' || !args.pattern.trim()) {
		return fail(call, 'grep requires a non-empty "pattern" argument.');
	}

	// Validate here for a clear error; the search itself runs in a worker.
	try {
		compileGrepPattern(args.pattern);
	} catch (err) {
		return fail(call, `Invalid regex pattern: ${describeError(err)
				}`);
	}

	// Omitted or empty path means the workspace root.
	const rawPath = typeof args.path === 'string' && args.path.trim() ? args.path : '.';
	const { target, error } = resolveWorkspacePath(call, rawPath);
	if (error) return error;

	const folder = vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		return fail(call, 'No workspace folder is open; cannot search file contents.');
	}

	try {
		const { matches, skippedBinary, skippedLarge, skippedUnreadable } = await searchInWorker(
			folder.uri.fsPath,
			target!,
			args.pattern,
			{ maxMatches: GREP_MAX_MATCHES, maxFileBytes: GREP_MAX_FILE_BYTES },
			GREP_TIMEOUT_MS
		);

		const truncated = matches.length >= GREP_MAX_MATCHES;
		const shown = truncated ? matches.slice(0, GREP_MAX_MATCHES) : matches;

		const out: string[] = shown.length > 0 ? [...shown] : ['(no matches)'];
		if (truncated) {
			out.push(`... capped at ${GREP_MAX_MATCHES} matching lines.`);
		}
		if (skippedBinary > 0 || skippedLarge > 0 || skippedUnreadable > 0) {
			out.push(
				`(skipped ${skippedBinary} binary, ${skippedLarge} oversized and ${skippedUnreadable} unreadable files or folders)`
			);
		}

		return ok(call, out.join('\n'));
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to grep ${rawPath}: ${message}`);
	}
}
