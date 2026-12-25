/**
 * How much the model may do without asking. The user picks a mode in the
 * chat panel. No vscode import, so it can be tested outside the IDE.
 */

import * as path from 'path';
import type { ApprovalRequest } from './tools/common';
import { realpathOfExistingPart } from './workspacePaths';

export type PermissionMode = 'manual' | 'acceptEdits' | 'plan';

/** The modes on offer, in the order Shift+Tab goes through them. */
export const MODES: ReadonlyArray<{ id: PermissionMode; title: string; description: string }> = [
	{ id: 'manual', title: 'Manual', description: 'Asks before every edit and command' },
	{ id: 'acceptEdits', title: 'Accept edits', description: 'Changes and deletes project files without asking; commands still ask' },
	{ id: 'plan', title: 'Plan', description: 'Explores and proposes a plan; changes nothing' },
];

export function parseMode(value: unknown): PermissionMode {
	return MODES.find((mode) => mode.id === value)?.id ?? 'manual';
}

export function needsApproval(
	mode: PermissionMode,
	{ kind, paths, warning }: Pick<ApprovalRequest, 'kind' | 'paths' | 'warning'>
): boolean {
	if (warning || mode !== 'acceptEdits' || kind !== 'file') return true;
	return paths.length === 0 || paths.some(isProtected);
}

/**
 * Files that can make VS Code or git run something, or change locai's own
 * settings, so editing one can amount to running a command.
 */
function isProtected(file: string): boolean {
	const real = realpathOfExistingPart(file);
	if (real === null) return true;
	return [file, real].some((name) => {
		const parts = name.toLowerCase().split(path.sep);
		return parts.includes('.git') || parts.includes('.vscode') || name.toLowerCase().endsWith('.code-workspace');
	});
}

/** Tools that change nothing in the project. A new tool is left out until added here. */
const PLAN_TOOLS = new Set(['read_file', 'list_directory', 'find_path', 'grep', 'diagnostics', 'ask_user', 'copy_path']);

/** Why plan mode refuses the named tool, for the model; null if it doesn't. */
export function planRefusal(name: string): string | null {
	if (PLAN_TOOLS.has(name)) return null;
	return `The ${name} tool is not available in plan mode. Do not call it again; describe the change in your plan instead.`;
}
