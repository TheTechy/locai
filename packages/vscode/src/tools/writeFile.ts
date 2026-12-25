import * as fs from 'fs';
import { EDIT_FILE_MAX_DIFF_LINES, ToolCall, ToolResult, WRITE_FILE_MAX_BYTES } from '@locai/core';
import { buildUnifiedDiff } from '../diff';
import { isProbablyBinary } from '../fileFilters';
import { writeFileIfUnchanged } from '../fileWrites';
import { ToolUi, describeError, fail, ok, parseArgs, resolveWorkspacePath } from './common';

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
		if (isProbablyBinary(buffer)) {
			return fail(call, `${args.path} appears to be a binary file; refusing to overwrite it.`);
		}
		original = buffer.toString('utf8');
	} catch (err) {
		// File doesn't exist yet — that's fine for write_file (create mode).
		if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
			const message = describeError(err);
			return fail(call, `Failed to read ${args.path}: ${message}`);
		}
	}

	const diff = buildUnifiedDiff(original ?? '', args.content, args.path, EDIT_FILE_MAX_DIFF_LINES);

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
		const outcome = await writeFileIfUnchanged(target!, original, args.content);
		if (outcome === 'changed') {
			return fail(call, `${args.path} was modified while you were reviewing the diff; the write was not applied. Re-read the file and retry.`);
		}
		return ok(call, original !== null
				? `Wrote ${args.path} (${args.content.length} bytes).`
				: `Created ${args.path} (${args.content.length} bytes).`);
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to write ${args.path}: ${message}`);
	}
}
