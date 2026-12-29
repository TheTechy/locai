/**
 * Which files can be attached to a message. No DOM here, so it can be
 * unit-tested from Node; chat.js reads the files and shows the result.
 */
// @ts-check
(function () {
	const MAX_ATTACHMENT_BYTES = 1024 * 1024;
	/** Higher than for text, as images are resized before they are sent. */
	const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

	/** Images the panel can open. Servers may only read the first two. */
	const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

	/**
	 * Longest side sent, in pixels. Bigger mostly costs time and context.
	 * Smaller images are enlarged: models can look at them in less detail,
	 * and Gemma 4 E4B sometimes missed them altogether.
	 */
	const IMAGE_SIDE = 1536;
	/** Beyond this, enlarging a tiny icon only adds blur and tokens. */
	const MAX_ENLARGEMENT = 4;

	/** @param {string | undefined} type The file's MIME type. */
	function isImage(type) {
		return type !== undefined && IMAGE_TYPES.includes(type);
	}

	/** @param {string | undefined} type */
	function maxBytes(type) {
		return isImage(type) ? MAX_IMAGE_BYTES : MAX_ATTACHMENT_BYTES;
	}

	/**
	 * Why a file can't be attached, or null if it can.
	 * @param {{ size: number; type?: string; content?: string }} file `content` is undefined if it wasn't read.
	 */
	function attachmentProblem(file) {
		if (file.size > maxBytes(file.type)) return `It is over the ${maxBytes(file.type) / 1024 / 1024} MB limit.`;
		if (file.content === undefined) {
			return isImage(file.type)
				? 'The image could not be opened. It may be damaged.'
				: 'It could not be read. Folders can’t be attached.';
		}
		if (!isImage(file.type) && !isText(file.content)) {
			return 'Only text files and PNG, JPEG or WebP images can be attached.';
		}
		return null;
	}

	/**
	 * How to send an image: its size, and whether it has to be redrawn or
	 * the file can go as it is.
	 * @param {{ type: string; size: number; width: number; height: number }} image
	 */
	function imagePlan({ type, size, width, height }) {
		const scale = Math.min(MAX_ENLARGEMENT, IMAGE_SIDE / Math.max(width, height));
		return {
			width: Math.max(1, Math.round(width * scale)),
			height: Math.max(1, Math.round(height * scale)),
			redraw: scale !== 1 || size > MAX_ATTACHMENT_BYTES || type === 'image/webp',
		};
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

	const api = { attachmentProblem, imagePlan, isImage, maxBytes, IMAGE_TYPES, MAX_ATTACHMENT_BYTES, MAX_IMAGE_BYTES };
	// @ts-ignore -- `module` exists only when loaded by Node (tests).
	if (typeof module === 'object' && module.exports) module.exports = api;
	else /** @type {any} */ (globalThis).locaiAttachments = api;
})();
