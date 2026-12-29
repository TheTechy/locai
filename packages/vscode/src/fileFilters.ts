/**
 * Filters shared by the file tools. No vscode import, so they can be used
 * by modules that are tested outside the IDE.
 */

import { isUtf8 } from 'buffer';

/**
 * Entries the model rarely needs and that bloat listings: VCS metadata,
 * dependency folders, and dotfiles. The model can still reach them via
 * read_file/write_file if explicitly named.
 */
export function isNoisyEntry(name: string): boolean {
	return (
		name === '.git' ||
		name === 'node_modules' ||
		name.startsWith('.')
	);
}

/**
 * Heuristic binary check: NUL bytes in the first 8 KB, or a high ratio of
 * non-text control characters. Good enough to keep mojibake out of context.
 */
export function isProbablyBinary(buffer: Buffer): boolean {
	const sample = buffer.subarray(0, 8192);
	let suspicious = 0;
	for (const byte of sample) {
		if (byte === 0) return true;
		// Count control chars outside the common whitespace set.
		if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) {
			suspicious++;
		}
	}
	return sample.length > 0 && suspicious / sample.length > 0.1;
}

/**
 * Why a file can't safely be changed as text, or null if it can. Reading
 * other encodings as UTF-8 loses their accented characters, so saving the
 * file again would damage lines the diff never showed.
 */
export function uneditableReason(buffer: Buffer): string | null {
	if (isProbablyBinary(buffer)) return 'it appears to be a binary file.';
	if (!isUtf8(buffer)) {
		return (
			"it isn't saved as UTF-8, so changing it could damage its accented characters. Do not retry. " +
			'Tell the user they can convert it in VS Code: click the encoding in the status bar, choose ' +
			'"Reopen with Encoding" and the one that shows the text correctly, then "Save with Encoding" and "UTF-8".'
		);
	}
	return null;
}
