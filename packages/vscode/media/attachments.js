/**
 * Which files can be attached to a message. No DOM here, so it can be
 * unit-tested from Node; chat.js reads the files and shows the result.
 */
// @ts-check
(function () {
	const MAX_ATTACHMENT_BYTES = 1024 * 1024;

	/**
	 * Why a file can't be attached, or null if it can.
	 * @param {{ size: number; content?: string }} file `content` is undefined if it wasn't read.
	 */
	function attachmentProblem(file) {
		if (file.size > MAX_ATTACHMENT_BYTES) return 'It is over the 1 MB limit.';
		if (file.content === undefined) return 'It could not be read. Folders can’t be attached.';
		if (!isText(file.content)) return 'Only text files can be attached.';
		return null;
	}

	/**
	 * Text has no zero characters, and few that failed to decode or are
	 * control characters. A few are fine: old encodings, coloured logs.
	 * @param {string} content
	 */
	function isText(content) {
		if (content.includes('\0')) return false;
		const suspicious = content.match(/[\x01-\x08\x0e-\x1f\ufffd]/g)?.length ?? 0;
		return suspicious <= content.length * 0.2;
	}

	const api = { attachmentProblem, MAX_ATTACHMENT_BYTES };
	// @ts-ignore -- `module` exists only when loaded by Node (tests).
	if (typeof module === 'object' && module.exports) module.exports = api;
	else /** @type {any} */ (globalThis).locaiAttachments = api;
})();
