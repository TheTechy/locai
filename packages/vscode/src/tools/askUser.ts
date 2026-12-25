import { ASK_USER_MAX_OPTIONS, ToolCall, ToolResult } from '@locai/core';
import { ToolUi, fail, ok, parseArgs } from './common';

/**
 * Asks the user a question via an inline prompt card and pauses the tool
 * loop until they answer. The question and optional answer buttons are
 * shown in the chat; the user's answer (button click or free text) is fed
 * back to the model as the tool result. No filesystem side effects.
 */
export async function executeAskUser(call: ToolCall, ui: ToolUi): Promise<ToolResult> {
	const args = parseArgs<{ question?: string; options?: unknown }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for ask_user.');

	if (typeof args.question !== 'string' || !args.question.trim()) {
		return fail(call, 'ask_user requires a non-empty "question" argument.');
	}

	// Options are optional; normalize to a clean string array (capped).
	let options: string[] = [];
	if (Array.isArray(args.options)) {
		options = args.options
			.filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
			.map((o) => o.trim())
			.slice(0, ASK_USER_MAX_OPTIONS);
	}

	// Show the prompt card and wait for the user's answer.
	const answer = await ui.askUser(call.id,
		args.question.trim(),
		options
	);

	return ok(call, answer);
}
