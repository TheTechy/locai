/**
 * move_path: moves a file or folder only after the user approves it.
 * No vscode import (approval is passed in), so it can be tested outside
 * the IDE.
 */

import * as fs from 'fs';

export interface MoveOutcome {
	ok: boolean;
	/** Sent back to the model as the tool result. */
	message: string;
}

/**
 * Moves `source` to `destination` (absolute paths, already checked to be
 * inside the workspace). Refuses without asking if the source is missing
 * or the destination exists. Otherwise shows `approve` a preview and moves
 * only on approval, checking again first in case either path changed
 * while the user was reviewing. `labels` are the paths as the model wrote
 * them, used in the preview and messages. `refusal` says why the source must
 * stay where it is, if it must; it's checked before asking and before moving.
 */
export async function moveWithApproval(
	source: string,
	destination: string,
	labels: { source: string; destination: string },
	approve: (preview: string) => Promise<boolean>,
	refusal: () => string | null = () => null
): Promise<MoveOutcome> {
	try {
		const sourceKind = await kindOf(source);
		if (sourceKind === null) {
			return { ok: false, message: `Source does not exist: ${labels.source}` };
		}
		if (sourceKind === 'other') {
			return { ok: false, message: `Source is not a file or directory: ${labels.source}` };
		}
		if ((await kindOf(destination)) !== null) {
			return {
				ok: false,
				message: `Destination already exists: ${labels.destination}. Choose a different destination or delete the existing path first.`,
			};
		}

		const refusedBefore = refusal();
		if (refusedBefore !== null) return { ok: false, message: refusedBefore };

		const preview = [
			`rename from ${labels.source}`,
			`rename to ${labels.destination}`,
			...(sourceKind === 'folder' ? ['', '(folder: everything inside it moves too)'] : []),
		].join('\n');
		if (!(await approve(preview))) {
			return { ok: false, message: `User declined the move of ${labels.source}. Nothing was moved.` };
		}

		if ((await kindOf(source)) !== sourceKind || (await kindOf(destination)) !== null) {
			return {
				ok: false,
				message: `${labels.source} or ${labels.destination} changed while you were reviewing; the move was not applied. Check both paths and retry.`,
			};
		}
		const refusedSince = refusal();
		if (refusedSince !== null) return { ok: false, message: refusedSince };
		await fs.promises.rename(source, destination);
		return { ok: true, message: `Moved ${labels.source} to ${labels.destination}.` };
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return { ok: false, message: `Failed to move ${labels.source}: ${message}` };
	}
}

/** What is at `p`: null if nothing. Other stat errors propagate. */
async function kindOf(p: string): Promise<'file' | 'folder' | 'other' | null> {
	try {
		const stat = await fs.promises.stat(p);
		return stat.isFile() ? 'file' : stat.isDirectory() ? 'folder' : 'other';
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw err;
	}
}
