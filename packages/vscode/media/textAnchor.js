/**
 * Finds bookmarked text in a message again. No DOM here, so it can be
 * unit-tested from Node; chat.js turns the result into a highlight.
 */
// @ts-check
(function () {
	/**
	 * Where `quote` starts in `text`: the occurrence nearest to `start`, since
	 * the text may repeat and a change in rendering may shift it. -1 if absent.
	 * @param {string} text
	 * @param {string} quote
	 * @param {number} start
	 */
	function locateQuote(text, quote, start) {
		const before = text.lastIndexOf(quote, start);
		const after = text.indexOf(quote, start);
		if (before === -1 || after === -1) return Math.max(before, after);
		return start - before <= after - start ? before : after;
	}

	const api = { locateQuote };
	// @ts-ignore -- `module` exists only when loaded by Node (tests).
	if (typeof module === 'object' && module.exports) module.exports = api;
	else /** @type {any} */ (globalThis).locaiTextAnchor = api;
})();
