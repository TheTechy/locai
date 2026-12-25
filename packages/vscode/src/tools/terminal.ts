import * as os from 'os';
import * as vscode from 'vscode';
import { TERMINAL_MAX_OUTPUT_CHARS, ToolCall, ToolResult } from '@locai/core';
import { commandEnv, describeCommandResult, hasHiddenCharacters, runCommand } from '../commandRunner';
import { commandWarnings } from '../commandWarnings';
import { ToolUi, fail, ok, parseArgs } from './common';

const DEFAULT_TIMEOUT_SECONDS = 120;
const MAX_TIMEOUT_SECONDS = 3600;

/**
 * Runs a shell command in the workspace folder once the user approves it.
 * Unlike the file tools it is not confined to the workspace: a command can do
 * whatever the user's account can, so the approval is the safeguard.
 */
export async function executeTerminal(call: ToolCall, ui: ToolUi, signal: AbortSignal): Promise<ToolResult> {
	const args = parseArgs<{ command?: unknown }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for terminal.');
	if (typeof args.command !== 'string' || !args.command.trim()) {
		return fail(call, 'terminal requires a non-empty "command" argument.');
	}
	const command = args.command.trim();
	if (hasHiddenCharacters(command)) {
		return fail(call, 'The command contains invisible or control characters, so the user could not review it. Send it again without them.');
	}
	const folder = vscode.workspace.workspaceFolders?.[0];
	if (!folder) return fail(call, 'No workspace folder is open; there is nowhere to run the command.');
	const cwd = folder.uri.fsPath;

	const approved = await ui.requestApproval({
		callId: call.id,
		kind: 'command',
		toolName: call.name,
		label: cwd,
		paths: [],
		preview: command,
		warning: commandWarnings(command, { cwd, home: os.homedir() }).join(' ') || undefined,
	});
	if (!approved) {
		return fail(call, 'User declined to run the command. It was not run. Do not ask to run it again unless the user wants it.');
	}

	const timeoutMs = timeoutSeconds() * 1000;
	const result = await runCommand(command, {
		cwd,
		env: commandEnv(process.env),
		timeoutMs,
		maxOutputChars: TERMINAL_MAX_OUTPUT_CHARS,
		signal,
		onOutput: (output) => ui.showCommandOutput(call.id, output),
	});
	ui.showCommandEnd(call.id, result);

	const report = describeCommandResult(result, timeoutMs);
	return result.ended === 'exited' ? ok(call, report) : fail(call, report);
}

/** The Settings editor enforces the range, but settings.json can be edited by hand. */
function timeoutSeconds(): number {
	const seconds = vscode.workspace.getConfiguration('locai').get<unknown>('terminalTimeout');
	if (typeof seconds !== 'number' || !(seconds >= 1)) return DEFAULT_TIMEOUT_SECONDS;
	return Math.min(seconds, MAX_TIMEOUT_SECONDS);
}
