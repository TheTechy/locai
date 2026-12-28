/**
 * Earlier prompts, brought back with the arrow keys as in a terminal. No DOM
 * here, so it can be unit-tested from Node; chat.js fills the message box.
 */
// @ts-check
(function () {
	const MAX_PROMPTS = 100;

	function createPromptHistory() {
		/** Oldest first. @type {string[]} */
		let prompts = [];
		/** The prompt on show; prompts.length when it is the user's own draft. */
		let index = 0;
		let draft = '';

		/** @param {string} prompt */
		function add(prompt) {
			if (prompt && prompt !== prompts[prompts.length - 1]) prompts.push(prompt);
			prompts = prompts.slice(-MAX_PROMPTS);
			index = prompts.length;
		}

		/** @param {string[]} all Oldest first. */
		function set(all) {
			prompts = [];
			index = 0;
			all.forEach(add);
		}

		/**
		 * What the message box should show after a key, or null to let the key
		 * move the cursor as usual.
		 * @param {string} key
		 * @param {string} text What the box shows now.
		 * @param {number} start Where the selection starts.
		 * @param {number} [end] Where it ends; the same place if nothing is selected.
		 */
		function move(key, text, start, end = start) {
			// Once edited, an earlier prompt is a draft like any other.
			const browsing = index < prompts.length && text === prompts[index];
			if (!browsing) index = prompts.length;
			// Either end while browsing, so repeated presses keep going.
			const atEdge = start === 0 || (browsing && start === text.length);
			if (start !== end || !atEdge) return null;

			if (key === 'ArrowUp' && index > 0) {
				if (!browsing) draft = text;
				index--;
				return prompts[index];
			}
			if (key === 'ArrowDown' && browsing) {
				index++;
				return index === prompts.length ? draft : prompts[index];
			}
			return null;
		}

		return { add, set, move };
	}

	const api = { createPromptHistory };
	// @ts-ignore -- `module` exists only when loaded by Node (tests).
	if (typeof module === 'object' && module.exports) module.exports = api;
	else /** @type {any} */ (globalThis).locaiPromptHistory = api;
})();
