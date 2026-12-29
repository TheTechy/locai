import * as fs from 'fs';
import { EDIT_FILE_MAX_DIFF_LINES, ToolCall, ToolResult, WRITE_FILE_MAX_BYTES } from '@locai/core';
import { buildUnifiedDiff } from '../diff';
import { matchLineEndings } from '../edits';
import { uneditableReason } from '../fileFilters';
import { writeFileIfUnchanged } from '../fileWrites';
import { ToolUi, describeError, fail, ok, parseArgs, refuseIfUnsaved, resolveWorkspacePath } from './common';

/**
 * Writes full content to a file, creating or overwriting it. Shows a diff
 * for user approval (against current content, or empty for new files) and
 * only writes on explicit accept. Re-verifies the file is unchanged before
 * writing, same as edit_file.
 */
export async function executeWriteFile(call: ToolCall, ui: ToolUi): Promise<ToolResult> {
	const args = parseArgs<{ path?: string; content?: string }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for write_file.');

	if (typeof args.path !== 'string' || !args.path.trim()) {
		return fail(call, 'write_file requires a non-empty "path" argument.');
	}
	if (typeof args.content !== 'string') {
		return fail(call, 'write_file requires a "content" argument.');
	}
	if (!args.content.trim()) {
		return fail(call, `write_file requires non-empty "content" for ${args.path}. Empty files are not useful; provide the content you want to write.`);
	}
	if (Buffer.byteLength(args.content, 'utf8') > WRITE_FILE_MAX_BYTES) {
		return fail(call, `Content exceeds the ${WRITE_FILE_MAX_BYTES} byte limit for write_file.`);
	}

	const { target, error } = resolveWorkspacePath(call, args.path);
	if (error) return error;
	const unsaved = refuseIfUnsaved(call, target!);
	if (unsaved) return unsaved;

	// Read existing content if the file exists, so we can diff and
	// re-verify before writing. null means the file does not exist yet
	// (distinct from an existing empty file); new files diff against ''.
	let original: string | null = null;
	try {
		const stat = await fs.promises.stat(target!);
		if (!stat.isFile()) {
			return fail(call, `Not a file: ${args.path}`);
		}
		const buffer = await fs.promises.readFile(target!);
		const reason = uneditableReason(buffer);
		if (reason) return fail(call, `Refusing to overwrite ${args.path}: ${reason}`);
		original = buffer.toString('utf8');
	} catch (err) {
		// File doesn't exist yet — that's fine for write_file (create mode).
		if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
			const message = describeError(err);
			return fail(call, `Failed to read ${args.path}: ${message}`);
		}
	}

	// Models write \n; without this, git would show every line of a Windows
	// file as changed.
	const content = original === null ? args.content : matchLineEndings(args.content, original);
	if (content === original && args.content !== original) {
		return fail(call, `The new content of ${args.path} differs only in its line endings, which write_file keeps as they are. Do not retry. The user can change them by clicking CRLF or LF in VS Code's status bar.`);
	}

	const diff = buildUnifiedDiff(original ?? '', content, args.path, EDIT_FILE_MAX_DIFF_LINES);

	// Show the diff and wait for the user's decision.
	const approved = await ui.requestApproval({
		callId: call.id,
		kind: 'file',
		toolName: 'write_file',
		label: args.path,
		paths: [target!],
		preview: diff,
	});

	if (!approved) {
		return fail(call, `User declined the write to ${args.path}. No changes were made.`);
	}

	// Re-verify before writing: the file may have changed while the user
	// was reviewing the diff. Refuse rather than clobber.
	try {
		const typedSince = refuseIfUnsaved(call, target!);
		if (typedSince) return typedSince;
		const outcome = await writeFileIfUnchanged(target!, original, content);
		if (outcome === 'changed') {
			return fail(call, `${args.path} was modified while you were reviewing the diff; the write was not applied. Re-read the file and retry.`);
		}
		return ok(call, original !== null
				? `Wrote ${args.path} (${content.length} bytes).`
				: `Created ${args.path} (${content.length} bytes).`);
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to write ${args.path}: ${message}`);
	}
}
