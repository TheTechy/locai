import * as fs from 'fs';
import * as vscode from 'vscode';
import { DELETE_PATH_MAX_PREVIEW_BYTES, EDIT_FILE_MAX_DIFF_LINES, ToolCall, ToolResult } from '@locai/core';
import { buildDeletionDiff } from '../diff';
import { isProbablyBinary } from '../fileFilters';
import { ToolUi, describeError, fail, ok, parseArgs, refuseIfUnsaved, resolveWorkspacePath } from './common';

/**
 * Deletes a file in the workspace by moving it to the system trash.
 * Files only — directories are refused (recursive delete is deferred).
 * Shows an all-deletion diff card (the file's content as '-' lines, or a
 * summary line for binary/too-large files) and only deletes on explicit
 * accept. Re-verifies the file is unchanged before acting.
 */
export async function executeDeletePath(call: ToolCall, ui: ToolUi): Promise<ToolResult> {
	const args = parseArgs<{ path?: string }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for delete_path.');

	if (typeof args.path !== 'string' || !args.path.trim()) {
		return fail(call, 'delete_path requires a non-empty "path" argument.');
	}

	const { target, error } = resolveWorkspacePath(call, args.path);
	if (error) return error;
	const unsaved = refuseIfUnsaved(call, target!);
	if (unsaved) return unsaved;

	let stat: fs.Stats;
	let original = '';
	let binary = false;
	try {
		stat = await fs.promises.stat(target!);
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to check ${args.path}: ${message}`);
	}

	if (stat.isDirectory()) {
		return fail(call, `Cannot delete a directory with delete_path yet: ${args.path}. Delete its files individually instead.`);
	}
	if (!stat.isFile()) {
		return fail(call, `Not a file: ${args.path}`);
	}

	// Preview the file content for the diff card. Binary files get a summary
	// line instead; oversized files are truncated by the diff cap anyway.
	if (stat.size <= DELETE_PATH_MAX_PREVIEW_BYTES) {
		const buffer = await fs.promises.readFile(target!);
		if (isProbablyBinary(buffer)) {
			binary = true;
		} else {
			original = buffer.toString('utf8');
		}
	}

	const diff = buildDeletionDiff(args.path, original, binary, stat.size, EDIT_FILE_MAX_DIFF_LINES);

	// Show the diff and wait for the user's decision.
	const approved = await ui.requestApproval({
		callId: call.id,
		kind: 'file',
		toolName: 'delete_path',
		label: args.path,
		paths: [target!],
		preview: diff,
	});

	if (!approved) {
		return fail(call, `User declined the deletion of ${args.path}. The file was not touched.`);
	}

	// Re-verify before deleting: the file may have changed while the user
	// was reviewing the diff. Refuse rather than trash a different version.
	try {
		const currentStat = await fs.promises.stat(target!);
		if (
			currentStat.size !== stat.size ||
			currentStat.mtimeMs !== stat.mtimeMs
		) {
			return fail(call, `${args.path} was modified while you were reviewing the diff; the deletion was not applied. Re-read the file and retry.`);
		}

		const typedSince = refuseIfUnsaved(call, target!);
		if (typedSince) return typedSince;
		await vscode.workspace.fs.delete(vscode.Uri.file(target!), {
			recursive: false,
			useTrash: true,
		});
		return ok(call, `Moved ${args.path} to trash.`);
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to delete ${args.path}: ${message}`);
	}
}
