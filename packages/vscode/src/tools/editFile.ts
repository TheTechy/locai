import * as fs from 'fs';
import { EDIT_FILE_MAX_DIFF_LINES, ToolCall, ToolResult } from '@locai/core';
import { buildUnifiedDiff } from '../diff';
import { replaceOnce } from '../edits';
import { uneditableReason } from '../fileFilters';
import { ToolUi, describeError, fail, ok, parseArgs, refuseIfUnsaved, resolveWorkspacePath } from './common';

/**
 * Edits a file by replacing a unique occurrence of old_string. The safety
 * gate is the uniqueness check: if old_string appears zero or multiple
 * times, the edit is refused rather than guessed at. On a unique match,
 * a unified diff is shown in the webview and the write only happens after
 * the user explicitly accepts.
 */
export async function executeEditFile(call: ToolCall, ui: ToolUi): Promise<ToolResult> {
	const args = parseArgs<{ path?: string; old_string?: string; new_string?: string }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for edit_file.');

	if (typeof args.path !== 'string' || !args.path.trim()) {
		return fail(call, 'edit_file requires a non-empty "path" argument.');
	}
	if (typeof args.old_string !== 'string') {
		return fail(call, 'edit_file requires an "old_string" argument.');
	}
	if (typeof args.new_string !== 'string') {
		return fail(call, 'edit_file requires a "new_string" argument.');
	}
	if (args.old_string === args.new_string) {
		return fail(call, 'old_string and new_string are identical; nothing to change.');
	}

	const { target, error } = resolveWorkspacePath(call, args.path);
	if (error) return error;
	const unsaved = refuseIfUnsaved(call, target!);
	if (unsaved) return unsaved;

	let original: string;
	try {
		const stat = await fs.promises.stat(target!);
		if (!stat.isFile()) {
			return fail(call, `Not a file: ${args.path}`);
		}
		const buffer = await fs.promises.readFile(target!);
		const reason = uneditableReason(buffer);
		if (reason) return fail(call, `Refusing to edit ${args.path}: ${reason}`);
		original = buffer.toString('utf8');
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to read ${args.path}: ${message}`);
	}

	// The critical safety gate: old_string must appear exactly once.
	const edit = replaceOnce(original, args.old_string, args.new_string);
	if ('occurrences' in edit) {
		if (edit.occurrences > 1) {
			return fail(call, `old_string appears ${edit.occurrences} times in ${args.path}; provide more surrounding context to make it unique.`);
		}
		return fail(call, `old_string not found in ${args.path}. The file may have changed; re-read it and retry with the current content.`);
	}
	const { updated } = edit;
	if (updated === original) {
		return fail(call, 'old_string and new_string differ only in their line endings, which edit_file keeps as they are; nothing to change.');
	}
	const diff = buildUnifiedDiff(original, updated, args.path, EDIT_FILE_MAX_DIFF_LINES);

	// Show the diff and wait for the user's decision. If the panel is gone
	// or the request is cancelled, the promise rejects and we report that.
	const approved = await ui.requestApproval({
		callId: call.id,
		kind: 'file',
		toolName: 'edit_file',
		label: args.path,
		paths: [target!],
		preview: diff,
	});

	if (!approved) {
		return fail(call, `User declined the edit to ${args.path}. No changes were made.`);
	}

	// Re-verify before writing: the file may have changed while the user
	// was reviewing the diff. Refuse rather than clobber.
	try {
		const current = await fs.promises.readFile(target!, 'utf8');
		if (current !== original) {
			return fail(call, `${args.path} was modified while you were reviewing the diff; the edit was not applied. Re-read the file and retry.`);
		}
		const typedSince = refuseIfUnsaved(call, target!);
		if (typedSince) return typedSince;
		await fs.promises.writeFile(target!, updated, 'utf8');
		return ok(call, `Edited ${args.path}.`);
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to write ${args.path}: ${message}`);
	}
}
