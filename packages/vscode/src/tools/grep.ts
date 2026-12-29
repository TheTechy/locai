import * as vscode from 'vscode';
import {
	GREP_MAX_FILE_BYTES,
	GREP_MAX_LINE_CHARS,
	GREP_MAX_MATCHES,
	GREP_MAX_TOTAL_CHARS,
	GREP_TIMEOUT_MS,
	ToolCall,
	ToolResult,
} from '@locai/core';
import { compileGrepPattern, searchInWorker } from '../grep';
import { describeError, fail, ok, parseArgs, resolveWorkspacePath, unsavedFiles } from './common';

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
		const { matches, capped, shortened, skippedBinary, skippedLarge, skippedUnreadable } = await searchInWorker(
			folder.uri.fsPath,
			target!,
			args.pattern,
			{
				maxMatches: GREP_MAX_MATCHES,
				maxFileBytes: GREP_MAX_FILE_BYTES,
				maxLineChars: GREP_MAX_LINE_CHARS,
				maxTotalChars: GREP_MAX_TOTAL_CHARS,
			},
			GREP_TIMEOUT_MS,
			unsavedFiles()
		);

		const out: string[] = matches.length > 0 ? [...matches] : ['(no matches)'];
		if (capped) {
			out.push(`... stopped after ${matches.length} matching lines; there may be more. Use a narrower pattern or path.`);
		}
		if (shortened > 0) {
			out.push(`(${shortened} long lines cut to the part around the match, marked with …)`);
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
