/**
 * The '/' actions and how typed text matches them. No DOM here, so it can be
 * unit-tested from Node; chat.js draws the menu.
 */
// @ts-check
(function () {
	/** `id` is both what the user types after '/' and what the extension runs. */
	const ACTIONS = [
		{ id: 'clear', title: 'Clear Conversation', description: 'Start an empty chat; this one stays in your history' },
		{ id: 'compact', title: 'Compact Conversation', description: 'Replace older messages with a summary to free up context' },
		{ id: 'export', title: 'Export Conversation', description: 'Save this chat as a Markdown file' },
		{ id: 'prompt', title: 'System Prompt', description: 'See exactly what the model is told, and change it' },
	];

	/**
	 * Actions to offer for the message box's text: none unless it is '/'
	 * followed by the start of an action's name.
	 * @param {string} text
	 */
	function matchActions(text) {
		if (!text.startsWith('/')) return [];
		const typed = text.slice(1).trimEnd().toLowerCase();
		return ACTIONS.filter((action) => action.id.startsWith(typed));
	}

	const api = { matchActions };
	// @ts-ignore -- `module` exists only when loaded by Node (tests).
	if (typeof module === 'object' && module.exports) module.exports = api;
	else /** @type {any} */ (globalThis).locaiSlashMenu = api;
})();
