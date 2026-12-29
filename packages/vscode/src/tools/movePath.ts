import { ToolCall, ToolResult } from '@locai/core';
import { moveWithApproval } from '../moves';
import { unsavedReason } from '../unsavedChanges';
import { ToolUi, fail, ok, parseArgs, resolveWorkspacePath, unsavedFiles } from './common';

/**
 * Moves or renames a file or directory within the workspace. If the
 * destination already exists, returns an error so the model knows no
 * action was taken. Refuses to overwrite existing paths.
 */
export async function executeMovePath(call: ToolCall, ui: ToolUi): Promise<ToolResult> {
	const args = parseArgs<{ source?: string; destination?: string }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for move_path.');

	if (typeof args.source !== 'string' || !args.source.trim()) {
		return fail(call, 'move_path requires a non-empty "source" argument.');
	}
	if (typeof args.destination !== 'string' || !args.destination.trim()) {
		return fail(call, 'move_path requires a non-empty "destination" argument.');
	}

	const { target: sourceTarget, error: sourceError } = resolveWorkspacePath(call, args.source);
	if (sourceError) return sourceError;

	const { target: destTarget, error: destError } = resolveWorkspacePath(call, args.destination);
	if (destError) return destError;

	const outcome = await moveWithApproval(
		sourceTarget!,
		destTarget!,
		{ source: args.source, destination: args.destination },
		(preview) =>
			ui.requestApproval({
				callId: call.id,
				kind: 'file',
				toolName: 'move_path',
				label: `${args.source} → ${args.destination}`,
				paths: [sourceTarget!, destTarget!],
				preview,
			}),
		() => unsavedReason(unsavedFiles(), sourceTarget!)
	);
	return outcome.ok ? ok(call, outcome.message) : fail(call, outcome.message);
}
