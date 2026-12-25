/**
 * Reads the project's AGENTS.md, which core adds to the system prompt.
 * No vscode import, so it can be tested outside the IDE.
 */

import * as fs from 'fs';
import type { ProjectInstructions } from '@locai/core';
import { resolveInsideRoot } from './workspacePaths';

export const INSTRUCTIONS_FILE = 'AGENTS.md';

/** About 8,000 tokens. They are sent with every request, so they can't be unlimited. */
export const INSTRUCTIONS_MAX_CHARS = 32_000;

export interface ProjectInstructionsResult {
	/** Absent if the project has none, or they can't be used. */
	instructions?: ProjectInstructions;
	/** What the user should know if the file wasn't used in full. */
	problem?: string;
}

export async function readProjectInstructions(root: string): Promise<ProjectInstructionsResult> {
	const file = resolveInsideRoot(root, INSTRUCTIONS_FILE);
	if (!file) {
		return { problem: `${INSTRUCTIONS_FILE} was not used: it links to somewhere outside the project.` };
	}
	let text: string;
	try {
		text = await fs.promises.readFile(file, 'utf8');
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
		const reason = err instanceof Error ? err.message : String(err);
		return { problem: `${INSTRUCTIONS_FILE} could not be read: ${reason}` };
	}
	if (!text.trim()) return {};
	if (text.length <= INSTRUCTIONS_MAX_CHARS) {
		return { instructions: { source: INSTRUCTIONS_FILE, text } };
	}
	return {
		instructions: {
			source: INSTRUCTIONS_FILE,
			text: `${text.slice(0, INSTRUCTIONS_MAX_CHARS)}\n[${INSTRUCTIONS_FILE} is cut off here because it is too long.]`,
		},
		problem: `${INSTRUCTIONS_FILE} is too long, so only its first ${INSTRUCTIONS_MAX_CHARS.toLocaleString('en')} characters are used.`,
	};
}
