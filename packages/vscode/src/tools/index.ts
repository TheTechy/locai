/**
 * The tools offered to the model: each definition paired with the function
 * that runs it. Registration and dispatch both come from this one list, so
 * they can't drift apart.
 */

import {
	ASK_USER_TOOL,
	COPY_PATH_TOOL,
	CREATE_DIRECTORY_TOOL,
	DELETE_PATH_TOOL,
	DIAGNOSTICS_TOOL,
	EDIT_FILE_TOOL,
	FIND_PATH_TOOL,
	GREP_TOOL,
	LIST_DIRECTORY_TOOL,
	MOVE_PATH_TOOL,
	READ_FILE_TOOL,
	TERMINAL_TOOL,
	ToolDefinition,
	ToolExecutor,
	ToolRegistry,
	WRITE_FILE_TOOL,
} from '@locai/core';
import { executeAskUser } from './askUser';
import { fail, ToolHandler, ToolUi } from './common';
import { executeCopyPath } from './copyPath';
import { executeCreateDirectory } from './createDirectory';
import { executeDeletePath } from './deletePath';
import { executeDiagnostics } from './diagnostics';
import { executeEditFile } from './editFile';
import { executeFindPath } from './findPath';
import { executeGrep } from './grep';
import { executeListDirectory } from './listDirectory';
import { executeMovePath } from './movePath';
import { executeReadFile } from './readFile';
import { executeTerminal } from './terminal';
import { executeWriteFile } from './writeFile';

export { ToolUi } from './common';

const TOOLS: Array<[ToolDefinition, ToolHandler]> = [
	[READ_FILE_TOOL, executeReadFile],
	[LIST_DIRECTORY_TOOL, executeListDirectory],
	[FIND_PATH_TOOL, executeFindPath],
	[GREP_TOOL, executeGrep],
	[DIAGNOSTICS_TOOL, executeDiagnostics],
	[EDIT_FILE_TOOL, executeEditFile],
	[WRITE_FILE_TOOL, executeWriteFile],
	[CREATE_DIRECTORY_TOOL, executeCreateDirectory],
	[MOVE_PATH_TOOL, executeMovePath],
	[DELETE_PATH_TOOL, executeDeletePath],
	[ASK_USER_TOOL, executeAskUser],
	[COPY_PATH_TOOL, executeCopyPath],
	[TERMINAL_TOOL, executeTerminal],
];

const HANDLERS = new Map(TOOLS.map(([definition, handler]) => [definition.schema.function.name, handler]));

/** Why the model may not use the named tool now, worded for the model; null if it may. */
export type ToolRefusal = (name: string) => string | null;

/** A registry offering the schema of every tool that isn't refused. */
export function createToolRegistry(refusal: ToolRefusal): ToolRegistry {
	const registry = new ToolRegistry();
	for (const [definition] of TOOLS) {
		if (refusal(definition.schema.function.name) === null) registry.register(definition);
	}
	return registry;
}

/**
 * The executor handed to core. Calls to tools that aren't offered are
 * refused. When the request is cancelled, settles any
 * card this call is waiting on (diff counts as rejected, question as
 * unanswered) so core's tool loop can stop instead of waiting for a click
 * that won't come; a later click on that card is then ignored.
 */
export function createToolExecutor(ui: ToolUi, refusal: ToolRefusal): ToolExecutor {
	return async (call, signal) => {
		const handler = HANDLERS.get(call.name);
		// Unknown tools return an error result so the model can recover.
		if (!handler) return fail(call, `Unknown tool: ${call.name}`);
		// A refused tool isn't offered, but a model can still name it (from
		// earlier in the conversation, or by guessing), so refuse it here too.
		const refused = refusal(call.name);
		if (refused !== null) return fail(call, refused);

		const onAbort = () => ui.cancel(call.id);
		signal.addEventListener('abort', onAbort, { once: true });
		try {
			return await handler(call, stoppable(ui, signal), signal);
		} finally {
			signal.removeEventListener('abort', onAbort);
		}
	};
}

/** Refuses approval once the user has pressed Stop, even if a mode would give it. */
function stoppable(ui: ToolUi, signal: AbortSignal): ToolUi {
	return {
		...ui,
		requestApproval: async (request) => !signal.aborted && (await ui.requestApproval(request)),
	};
}
