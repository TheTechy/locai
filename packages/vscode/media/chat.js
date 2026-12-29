/**
 * Webview script: renders chat UI and relays messages to/from the
 * extension host. No LLM logic here — that lives in @locai/core.
 */
// @ts-check
(function () {
	// Injected by the webview host at runtime; typed loosely so the
	// language server accepts it in this plain-JS file.
	/** @type {() => { postMessage(message: unknown): void }} */
	const acquireVsCodeApi =
		/** @type {any} */ (globalThis).acquireVsCodeApi;
	const vscode = acquireVsCodeApi();

	const messagesEl = /** @type {HTMLElement} */ (document.getElementById('messages'));
	const inputEl = /** @type {HTMLTextAreaElement} */ (document.getElementById('input'));
	const sendBtn = /** @type {HTMLButtonElement} */ (document.getElementById('send'));
	const newChatBtn = /** @type {HTMLButtonElement} */ (document.getElementById('new-chat'));
	const actionsBtn = /** @type {HTMLButtonElement} */ (document.getElementById('actions'));
	const settingsBtn = /** @type {HTMLButtonElement} */ (document.getElementById('settings'));
	const attachBtn = /** @type {HTMLButtonElement} */ (document.getElementById('attach'));
	const attachmentsEl = /** @type {HTMLElement} */ (document.getElementById('attachments'));
	const modelEl = /** @type {HTMLElement} */ (document.getElementById('model'));
	const tokensEl = /** @type {HTMLElement} */ (document.getElementById('tokens'));

	const titleEl = /** @type {HTMLElement} */ (document.getElementById('chat-title'));
	const historyBtn = /** @type {HTMLButtonElement} */ (document.getElementById('history-toggle'));
	const bookmarksBtn = /** @type {HTMLButtonElement} */ (document.getElementById('bookmarks-toggle'));
	const listEl = /** @type {HTMLElement} */ (document.getElementById('side-list'));
	const jumpBtn = /** @type {HTMLButtonElement} */ (document.getElementById('jump-to-end'));
	const jumpLabelEl = /** @type {HTMLElement} */ (document.getElementById('jump-label'));
	const bookmarkBtn = /** @type {HTMLButtonElement} */ (document.getElementById('bookmark-button'));
	const slashMenuEl = /** @type {HTMLElement} */ (document.getElementById('slash-menu'));

	/** Whether a reply is streaming; the send button is Stop while it is. */
	let streaming = false;

	/**
	 * The part of the in-flight reply being written. A card ends the part
	 * above it and what follows starts a new one below, so the chat reads in
	 * order; null while a card is waiting. All parts share one data-item.
	 * @type {HTMLElement | null}
	 */
	let streamingEl = null;
	/** The in-flight reply's place in the saved chat. */
	let streamingItem = 0;

	/** Raw markdown accumulated for the part being written. */
	let streamingText = '';

	/** Raw reasoning/thinking text accumulated for the part being written. */
	let reasoningText = '';
	/** @type {HTMLElement | null} */
	let reasoningEl = null;

	/**
	 * Per-reply step tracking for the "Completed N steps in Xs" summary.
	 * stepCount counts tool calls in the current reply; replyStart is when
	 * the stream began; currentTool is the tool being executed right now
	 * (shown in the thinking line while gear cards may be hidden).
	 */
	let stepCount = 0;
	/** @type {number} */
	let replyStart = 0;
	/** @type {string | null} */
	let currentTool = null;
	/** @type {HTMLElement | null} */
	let thinkingEl = null;
	/** @type {ReturnType<typeof setInterval> | null} */
	let thinkingTimer = null;

	const THINKING_PHRASES = [
		'Analysing\u2026',
		'Thinking\u2026',
		'Pondering\u2026',
		'Composing\u2026',
		'Wondering\u2026',
		'Almost there\u2026',
	];

	/** Sent with the next message. An image's content is a data URL. */
	/** @type {Array<{ name: string; kind: string; content: string }>} */
	const pendingAttachments = [];

	// Markdown rendering lives in markdown.js (loaded first, and unit-tested).
	const { renderMarkdown, linkify } = /** @type {any} */ (globalThis).locaiMarkdown;

	/**
	 * @param {string} role
	 * @param {string} text
	 * @param {number} [item] Its place in the saved chat; bookmarks refer to it.
	 */
	function addMessage(role, text, item) {
		const el = document.createElement('div');
		el.className = 'message ' + role;
		if (item !== undefined) el.dataset.item = String(item);
		// Kept in the DOM (hidden via CSS) so existing selectors and any
		// future "show roles" mode keep working.
		const roleLabel = document.createElement('span');
		roleLabel.className = 'role';
		roleLabel.textContent = role;
		const body = document.createElement('span');
		body.className = 'body';
		if (role === 'assistant') {
			renderMarkdown(body, text);
		} else {
			body.textContent = text;
		}
		el.appendChild(roleLabel);
		el.appendChild(body);
		messagesEl.appendChild(el);
		scrollToEnd();
		return el;
	}

	// ---- thinking indicator -------------------------------------------------

	/** Starts the cycling thinking line inside the streaming bubble. */
	function startThinking() {
		if (!streamingEl || thinkingEl) return;
		thinkingEl = document.createElement('div');
		thinkingEl.className = 'thinking';
		// Sits above the reply body; removed when the stream ends.
		streamingEl.insertBefore(thinkingEl, streamingEl.firstChild);
		let i = 0;
		thinkingEl.textContent = THINKING_PHRASES[0];
		thinkingTimer = setInterval(() => {
			if (!thinkingEl) return;
			i = (i + 1) % THINKING_PHRASES.length;
			thinkingEl.textContent =
				currentTool ?? THINKING_PHRASES[i];
		}, 1600);
	}

	/** Starts the next part of the reply, if one isn't being written already. */
	function startReplyPart() {
		if (!streaming || streamingEl) return;
		streamingEl = addMessage('assistant', '', streamingItem);
		streamingEl.classList.add('streaming');
		streamingText = '';
		reasoningText = '';
		reasoningEl = null;
		startThinking();
	}

	/** Ends the part being written, removing it if nothing was. */
	function endReplyPart() {
		if (!streamingEl) return;
		stopThinking();
		// If reasoning never got a real reply (e.g. stream ended early),
		// mark the thinking block done so it doesn't stay animated.
		if (reasoningEl) reasoningEl.classList.add('done');
		streamingEl.classList.remove('streaming');
		if (!streamingEl.querySelector('.reasoning, .steps-summary') && !streamingText.trim()) {
			streamingEl.remove();
		}
		streamingEl = null;
		reasoningEl = null;
	}

	/** Adds a card to the chat, below what has been written so far. @param {HTMLElement} card */
	function addCard(card) {
		endReplyPart();
		messagesEl.appendChild(card);
		scrollToEnd();
	}

	function stopThinking() {
		if (thinkingTimer) {
			clearInterval(thinkingTimer);
			thinkingTimer = null;
		}
		if (thinkingEl) {
			thinkingEl.remove();
			thinkingEl = null;
		}
		currentTool = null;
	}

	/** Renders the "Completed N steps in Xs" summary line, if any. */
	function renderStepSummary() {
		if (stepCount === 0 || !streamingEl) return;
		const seconds = Math.max(1, Math.round((Date.now() - replyStart) / 1000));
		const summary = document.createElement('div');
		summary.className = 'steps-summary';
		const label =
			stepCount === 1 ? 'Completed 1 step' : `Completed ${stepCount} steps`;
		summary.textContent = `${label} in ${seconds}s`;
		// Above the reply body, where the thinking line used to be.
		streamingEl.insertBefore(summary, streamingEl.firstChild);
	}

	/** Lucide icon paths (whole-word, clock, gauge) for the figures under a reply. */
	const WHOLE_WORD = ['M4 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0', 'M10 9v6', 'M14 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0', 'M14 7v8', 'M22 17v1c0 .5-.5 1-1 1H3c-.5 0-1-.5-1-1v-1'];
	const CLOCK = ['M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0', 'M12 6v6l4 2'];
	const GAUGE = ['m12 14 4-4', 'M3.34 19a10 10 0 1 1 17.32 0'];

	/**
	 * Shows what a reply took, below its last part.
	 * @param {number} item
	 * @param {{ tokens: string; time: string; speed?: string } | undefined} stats
	 */
	function addReplyStats(item, stats) {
		const last = replyParts(item).pop();
		if (!stats || !last) return;
		const row = document.createElement('div');
		row.className = 'reply-stats';
		/** @param {string[]} icon @param {string} text @param {string} title */
		const add = (icon, text, title) => {
			const figure = document.createElement('span');
			figure.title = title;
			figure.append(iconSvg(icon), text);
			row.appendChild(figure);
		};
		add(WHOLE_WORD, stats.tokens, 'Written by the model, including its thinking and tool calls');
		add(CLOCK, stats.time, 'Time the model was working, not counting tools or waiting for you');
		if (stats.speed) add(GAUGE, stats.speed, 'Tokens per second while writing');
		last.message.appendChild(row);
		scrollToEnd();
	}

	/** False once the user scrolls up to read, so new text doesn't pull them away. */
	let followEnd = true;
	/** Where the messages were last scrolled to, to tell which way they moved. */
	let lastScrollTop = 0;

	/** How far the messages are from being scrolled to the end, in pixels. */
	function distanceFromEnd() {
		return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
	}

	/** Keeps the latest text in view, unless the user has scrolled up. */
	function scrollToEnd() {
		if (followEnd) {
			messagesEl.scrollTop = messagesEl.scrollHeight;
			lastScrollTop = messagesEl.scrollTop;
		}
		showJumpButton();
	}

	/** For something the user just did, whose result they expect to see. */
	function jumpToEnd() {
		followEnd = true;
		scrollToEnd();
	}

	/** Offers a way back down, saying so if a card there is waiting for the user. */
	function showJumpButton() {
		jumpBtn.hidden = followEnd || messagesEl.hidden;
		if (jumpBtn.hidden) return;
		const bottom = messagesEl.getBoundingClientRect().bottom;
		const waiting = [...messagesEl.querySelectorAll('.tool-call.awaiting')].some(
			(card) => card.getBoundingClientRect().top > bottom
		);
		jumpLabelEl.textContent = waiting ? 'Waiting for you' : '';
	}

	messagesEl.addEventListener('scroll', () => {
		if (messagesEl.hidden) return;
		// Being away from the end isn't enough to stop following: the chat may
		// just have grown. Only the user moves it up, by however little.
		const movedUp = messagesEl.scrollTop < lastScrollTop - 1;
		const fromEnd = distanceFromEnd();
		lastScrollTop = messagesEl.scrollTop;
		if (fromEnd < 2) followEnd = true;
		else if (movedUp) followEnd = false;
		else if (fromEnd < 40) followEnd = true;
		showJumpButton();
	});
	// Whatever makes the chat longer, or its space smaller, the end stays in view.
	new MutationObserver(scrollToEnd).observe(messagesEl, { childList: true, characterData: true, subtree: true });
	new ResizeObserver(scrollToEnd).observe(messagesEl);
	jumpBtn.addEventListener('click', jumpToEnd);

	/**
	 * Disables approval / ask_user cards still waiting when the stream ends
	 * (cancel, error, or a new send). The extension has already settled
	 * them, so a click would do nothing; make that visible.
	 */
	function cancelAwaitingCards() {
		for (const card of messagesEl.querySelectorAll('.tool-call.awaiting')) {
			for (const control of card.querySelectorAll('button, input')) {
				/** @type {HTMLButtonElement | HTMLInputElement} */ (control).disabled = true;
			}
			const statusEl = card.querySelector('.tool-call-status');
			if (statusEl) statusEl.textContent = 'cancelled';
			card.classList.remove('awaiting');
			card.classList.add('failed');
		}
	}

	/** @param {boolean} active */
	function setStreaming(active) {
		streaming = active;
		const sendLabel = active ? 'Stop' : 'Send';
		sendBtn.classList.toggle('streaming', active);
		sendBtn.title = active ? sendLabel : `${sendLabel} (Enter)`;
		sendBtn.setAttribute('aria-label', sendLabel);
		inputEl.disabled = active;
		actionsBtn.disabled = active;
		if (!active) {
			// Re-focus the textarea when the stream ends so the user can
			// keep typing without clicking back into the panel.
			inputEl.focus();
		}
		if (!active) cancelAwaitingCards();
		if (!active) {
			renderStepSummary();
			endReplyPart();
		}
	}

	// ---- slash menu ---------------------------------------------------------

	// Which actions match lives in slashMenu.js (loaded first, and unit-tested).
	const { matchActions } = /** @type {any} */ (globalThis).locaiSlashMenu;

	/** Actions on offer; empty while the menu is closed. */
	/** @type {Array<{ id: string; title: string; description: string }>} */
	let slashActions = [];
	let slashIndex = 0;

	/** @param {typeof slashActions} actions */
	function showSlashActions(actions) {
		slashActions = actions;
		slashIndex = 0;
		slashMenuEl.hidden = actions.length === 0;
		slashMenuEl.replaceChildren(
			...actions.map((action, i) => {
				const item = document.createElement('div');
				item.id = `slash-${action.id}`;
				item.className = 'slash-item';
				item.setAttribute('role', 'option');
				const title = document.createElement('span');
				title.className = 'slash-title';
				title.textContent = action.title;
				const command = document.createElement('span');
				command.className = 'slash-command';
				command.textContent = `/${action.id}`;
				const description = document.createElement('span');
				description.className = 'slash-description';
				description.textContent = action.description;
				item.append(title, command, description);
				item.addEventListener('mousemove', () => highlightSlashAction(i));
				item.addEventListener('click', () => runSlashAction(action));
				return item;
			})
		);
		highlightSlashAction(0);
	}

	/** @param {number} index */
	function highlightSlashAction(index) {
		slashIndex = index;
		Array.from(slashMenuEl.children).forEach((item, i) =>
			item.setAttribute('aria-selected', String(i === index))
		);
		// Focus stays in the message box; this tells screen readers what's selected.
		if (slashActions.length > 0) {
			inputEl.setAttribute('aria-activedescendant', `slash-${slashActions[index].id}`);
		} else {
			inputEl.removeAttribute('aria-activedescendant');
		}
	}

	/** Whether the message box holds a '/' command rather than a message. */
	function hasSlashCommand() {
		return matchActions(inputEl.value).length > 0;
	}

	/**
	 * The actions button does what typing '/' does. If there is already a
	 * draft, it offers every action and leaves the draft alone.
	 */
	function toggleSlashMenu() {
		inputEl.focus();
		if (slashActions.length > 0) {
			if (hasSlashCommand()) inputEl.value = '';
			showSlashActions([]);
			return;
		}
		if (!inputEl.value.trim()) inputEl.value = '/';
		showSlashActions(matchActions(hasSlashCommand() ? inputEl.value : '/'));
	}

	/** @param {{ id: string }} action */
	function runSlashAction(action) {
		// Opened from the button, the box may hold a draft instead of a '/' command.
		if (hasSlashCommand()) inputEl.value = '';
		showSlashActions([]);
		if (openList) setOpenList(null);
		jumpToEnd();
		inputEl.focus();
		vscode.postMessage({ type: 'action', action: action.id });
	}

	/**
	 * Handles a key while the menu is open. Returns whether it was used.
	 * @param {KeyboardEvent} e
	 */
	function handleSlashKey(e) {
		if (slashActions.length === 0 || e.isComposing) return false;
		const count = slashActions.length;
		if (e.key === 'ArrowDown') highlightSlashAction((slashIndex + 1) % count);
		else if (e.key === 'ArrowUp') highlightSlashAction((slashIndex + count - 1) % count);
		else if (e.key === 'Escape') showSlashActions([]);
		else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) runSlashAction(slashActions[slashIndex]);
		else return false;
		e.preventDefault();
		return true;
	}

	actionsBtn.addEventListener('click', toggleSlashMenu);
	inputEl.addEventListener('input', () => showSlashActions(matchActions(inputEl.value)));
	// Keep focus in the message box when the menu is clicked.
	slashMenuEl.addEventListener('mousedown', (e) => e.preventDefault());
	document.addEventListener('mousedown', (e) => {
		if (!(/** @type {HTMLElement} */ (e.target).closest('#composer'))) showSlashActions([]);
	});

	// ---- permission mode ------------------------------------------------------

	const modeBtn = /** @type {HTMLButtonElement} */ (document.getElementById('mode'));
	const modeMenuEl = /** @type {HTMLElement} */ (document.getElementById('mode-menu'));

	/** Lucide icon paths, by mode id: hand, code, list. @type {Record<string, string[]>} */
	const MODE_ICONS = {
		manual: ['M18 11V6a2 2 0 0 0-4 0', 'M14 10V4a2 2 0 0 0-4 0v2', 'M10 10.5V6a2 2 0 0 0-4 0v8', 'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15'],
		acceptEdits: ['m16 18 6-6-6-6', 'm8 6-6 6 6 6'],
		plan: ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3 6h.01', 'M3 12h.01', 'M3 18h.01'],
	};
	const CHECK = ['M20 6 9 17l-5-5'];

	/** What the extension offers. @type {Array<{ id: string; title: string; description: string }>} */
	let modes = [];
	let currentMode = '';

	/** @param {string} mode @param {typeof modes} offered */
	function showMode(mode, offered) {
		modes = offered;
		currentMode = mode;
		const { title, description } = /** @type {typeof modes[0]} */ (modes.find((m) => m.id === mode));
		const label = document.createElement('span');
		label.id = 'mode-label';
		label.textContent = title;
		modeBtn.replaceChildren(iconSvg(MODE_ICONS[mode]), label);
		modeBtn.title = `${title}: ${description} (Shift+Tab to switch)`;
		modeBtn.setAttribute('aria-label', `Permission mode: ${title}`);
		modeBtn.classList.toggle('relaxed', mode === 'acceptEdits');
	}

	/** @param {string} mode */
	function chooseMode(mode) {
		closeModeMenu();
		inputEl.focus();
		vscode.postMessage({ type: 'setMode', mode });
	}

	function closeModeMenu() {
		modeMenuEl.hidden = true;
		modeBtn.setAttribute('aria-expanded', 'false');
	}

	function openModeMenu() {
		showSlashActions([]);
		modeMenuEl.replaceChildren(
			...modes.map((mode) => {
				const item = textButton('', 'mode-item', () => chooseMode(mode.id));
				item.setAttribute('role', 'menuitemradio');
				// The mouse moves the same highlight as the arrow keys.
				item.addEventListener('mousemove', () => item.focus());
				item.setAttribute('aria-checked', String(mode.id === currentMode));
				const title = document.createElement('span');
				title.textContent = mode.title;
				const description = document.createElement('span');
				description.className = 'mode-description';
				description.textContent = mode.description;
				item.append(iconSvg(MODE_ICONS[mode.id]), title);
				if (mode.id === currentMode) item.append(iconSvg(CHECK));
				item.append(description);
				return item;
			})
		);
		modeMenuEl.hidden = false;
		modeBtn.setAttribute('aria-expanded', 'true');
		/** @type {HTMLElement} */ (modeMenuEl.querySelector('[aria-checked="true"]')).focus();
	}

	modeBtn.addEventListener('click', () => (modeMenuEl.hidden ? openModeMenu() : closeModeMenu()));
	modeMenuEl.addEventListener('keydown', (e) => {
		const items = /** @type {HTMLElement[]} */ (Array.from(modeMenuEl.children));
		const index = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
		if (e.key === 'ArrowDown') items[(index + 1) % items.length].focus();
		else if (e.key === 'ArrowUp') items[(index + items.length - 1) % items.length].focus();
		else if (e.key === 'Escape') {
			closeModeMenu();
			modeBtn.focus();
		} else return;
		e.preventDefault();
		e.stopPropagation();
	});
	document.addEventListener('mousedown', (e) => {
		if (!(/** @type {HTMLElement} */ (e.target).closest('#mode-menu, #mode'))) closeModeMenu();
	});

	// ---- chat history ---------------------------------------------------------

	const COMPACTED_TEXT = 'Conversation compacted. The model now sees only this summary and what follows.';

	/** Lucide icon paths for the row buttons. */
	const PENCIL = ['M21.17 6.83a2.83 2.83 0 0 0-4-4L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z', 'm15 5 4 4'];
	const TRASH = ['M10 11v6', 'M14 11v6', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M3 6h18', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'];

	/** @param {string[]} paths */
	function iconSvg(paths) {
		const SVG = 'http://www.w3.org/2000/svg';
		const svg = document.createElementNS(SVG, 'svg');
		svg.setAttribute('viewBox', '0 0 24 24');
		svg.setAttribute('aria-hidden', 'true');
		for (const d of paths) {
			const path = document.createElementNS(SVG, 'path');
			path.setAttribute('d', d);
			svg.appendChild(path);
		}
		return svg;
	}

	/** @param {string} label @param {string[]} paths @param {() => void} onClick */
	function iconButton(label, paths, onClick) {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'icon-btn';
		button.title = label;
		button.setAttribute('aria-label', label);
		button.appendChild(iconSvg(paths));
		button.addEventListener('click', onClick);
		return button;
	}

	/** @param {string} label @param {string} className @param {() => void} onClick */
	function textButton(label, className, onClick) {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = className;
		button.textContent = label;
		button.addEventListener('click', onClick);
		return button;
	}

	/** Which view is showing in place of the messages. @type {'history' | 'bookmarks' | 'prompt' | null} */
	let openList = null;

	/** Where the user was reading; the browser forgets it while the messages are hidden. */
	let hiddenScrollTop = 0;

	/** @param {typeof openList} list */
	function setOpenList(list) {
		if (!messagesEl.hidden) hiddenScrollTop = messagesEl.scrollTop;
		openList = list;
		// Not the previous list, which would flash up before the new one.
		listEl.replaceChildren();
		listEl.hidden = !list;
		messagesEl.hidden = !!list;
		showJumpButton();
		hideBookmarkButton();
		historyBtn.setAttribute('aria-expanded', String(list === 'history'));
		bookmarksBtn.setAttribute('aria-expanded', String(list === 'bookmarks'));
		if (list === 'history') {
			vscode.postMessage({ type: 'listChats' });
		} else if (list === 'bookmarks') {
			vscode.postMessage({ type: 'listBookmarks' });
		} else if (!list) {
			messagesEl.scrollTop = hiddenScrollTop;
			scrollToEnd();
			inputEl.focus();
		}
	}

	/** @param {string} emptyText @param {HTMLElement[]} rows */
	function renderList(emptyText, rows) {
		if (rows.length > 0) {
			listEl.replaceChildren(...rows);
			return;
		}
		const empty = document.createElement('div');
		empty.className = 'notice';
		empty.textContent = emptyText;
		listEl.replaceChildren(empty);
	}

	/** @param {{ text: string; status: string; instructionsFile?: string }} prompt */
	function showPrompt(prompt) {
		setOpenList('prompt');
		const status = document.createElement('p');
		status.textContent = prompt.status;
		const buttons = document.createElement('div');
		buttons.className = 'prompt-buttons';
		buttons.append(textButton('Edit prompt', '', () => vscode.postMessage({ type: 'editPrompt' })));
		if (prompt.instructionsFile) {
			buttons.append(
				textButton(`Open ${prompt.instructionsFile}`, 'secondary', () =>
					vscode.postMessage({ type: 'openInstructions' })
				)
			);
		}
		buttons.append(textButton('Close', 'secondary', () => setOpenList(null)));
		const text = document.createElement('pre');
		text.className = 'prompt-text';
		text.textContent = prompt.text;
		listEl.replaceChildren(status, buttons, text);
		listEl.scrollTop = 0;
	}

	/** @param {number} ms */
	function formatDate(ms) {
		return new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
	}

	/** @param {{ id: string; title: string; updatedAt: number; bookmarkCount: number }} chat @param {boolean} isCurrent */
	function chatRow(chat, isCurrent) {
		const row = document.createElement('div');
		row.className = 'chat-row';

		const showNormal = () => {
			const open = textButton('', 'chat-open', () => {
				setOpenList(null);
				vscode.postMessage({ type: 'openChat', id: chat.id });
			});
			if (isCurrent) open.setAttribute('aria-current', 'true');
			const title = document.createElement('span');
			title.className = 'chat-row-title';
			title.textContent = chat.title;
			title.title = chat.title;
			const date = document.createElement('span');
			date.className = 'chat-row-date';
			date.textContent =
				(isCurrent ? 'Current · ' : '') +
				formatDate(chat.updatedAt);
			open.append(title, date);
			row.replaceChildren(open, iconButton('Rename', PENCIL, showRename), iconButton('Delete', TRASH, showDelete));
			return open;
		};

		const showRename = () => {
			const input = document.createElement('input');
			input.type = 'text';
			input.className = 'ask-input';
			input.value = chat.title;
			input.setAttribute('aria-label', 'Chat title');
			const save = () => vscode.postMessage({ type: 'renameChat', id: chat.id, title: input.value });
			input.addEventListener('keydown', (e) => {
				if (e.isComposing) return;
				if (e.key === 'Enter') save();
				if (e.key === 'Escape') {
					e.stopPropagation();
					showNormal().focus();
				}
			});
			row.replaceChildren(
				input,
				textButton('Save', '', save),
				textButton('Cancel', 'secondary', () => showNormal().focus())
			);
			input.select();
		};

		const showDelete = () => {
			const question = document.createElement('span');
			question.className = 'chat-row-question';
			const n = chat.bookmarkCount;
			const marks = n === 0 ? '' : ` and its ${n === 1 ? 'bookmark' : `${n} bookmarks`}`;
			question.textContent = `Delete “${chat.title}”${marks}? This can’t be undone.`;
			const cancel = textButton('Cancel', 'secondary', () => showNormal().focus());
			row.replaceChildren(
				question,
				textButton('Delete', '', () => vscode.postMessage({ type: 'deleteChat', id: chat.id })),
				cancel
			);
			cancel.focus();
		};

		showNormal();
		return row;
	}

	historyBtn.addEventListener('click', () => setOpenList(openList === 'history' ? null : 'history'));
	bookmarksBtn.addEventListener('click', () => setOpenList(openList === 'bookmarks' ? null : 'bookmarks'));
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && openList && !e.defaultPrevented) setOpenList(null);
	});

	// ---- bookmarks --------------------------------------------------------------

	// Finding marked text again lives in textAnchor.js (loaded first, and unit-tested).
	const { locateQuote } = /** @type {any} */ (globalThis).locaiTextAnchor;

	/** The open chat's bookmarks. */
	/** @type {Array<{ id: string; item: number; start: number; quote: string }>} */
	let bookmarks = [];
	/** Where each one is on screen. @type {Map<string, Range>} */
	const bookmarkRanges = new Map();
	/** What the floating button does when clicked. */
	let bookmarkAction = () => {};
	/** The text the floating button belongs to. @type {Range | null} */
	let bookmarkButtonRange = null;
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let flashTimer;

	/** @param {{ id: string; text: string; createdAt: number; chatId: string; chatTitle: string }} bookmark */
	function bookmarkRow(bookmark) {
		const row = document.createElement('div');
		row.className = 'chat-row';
		const open = textButton('', 'chat-open', () => {
			setOpenList(null);
			vscode.postMessage({ type: 'openBookmark', chatId: bookmark.chatId, id: bookmark.id });
		});
		const text = document.createElement('span');
		text.className = 'bookmark-text';
		text.textContent = bookmark.text;
		const from = document.createElement('span');
		from.className = 'chat-row-title chat-row-date';
		from.textContent = `${formatDate(bookmark.createdAt)} · ${bookmark.chatTitle}`;
		open.append(text, from);
		row.append(
			open,
			iconButton('Remove bookmark', TRASH, () =>
				vscode.postMessage({ type: 'removeBookmark', chatId: bookmark.chatId, id: bookmark.id })
			)
		);
		return row;
	}

	/**
	 * A saved message as shown. Usually one part, but a reply that has just
	 * used tools is split around their cards; bookmarks treat it as one text.
	 * @param {number} item
	 */
	function replyParts(item) {
		return Array.from(messagesEl.querySelectorAll(`.message[data-item="${item}"]`), (el) => ({
			message: /** @type {HTMLElement} */ (el),
			body: /** @type {HTMLElement} */ (el.querySelector('.body')),
		}));
	}

	/** @param {Element} el */
	function textNodes(el) {
		const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
		const nodes = [];
		for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
		return nodes;
	}

	/**
	 * The range of `length` characters from `start` in the elements' joined text.
	 * @param {Element[]} els @param {number} start @param {number} length
	 */
	function textRange(els, start, length) {
		const range = document.createRange();
		let position = 0;
		let started = false;
		for (const node of els.flatMap(textNodes)) {
			const end = position + (node.nodeValue ?? '').length;
			if (!started && start < end) {
				range.setStart(node, start - position);
				started = true;
			}
			if (started && start + length <= end) {
				range.setEnd(node, start + length - position);
				return range;
			}
			position = end;
		}
		return null;
	}

	function highlightBookmarks() {
		bookmarkRanges.clear();
		for (const { id, item, start, quote } of bookmarks) {
			const bodies = replyParts(item).map((part) => part.body);
			const found = locateQuote(bodies.map((body) => body.textContent).join(''), quote, start);
			const range = found === -1 ? null : textRange(bodies, found, quote.length);
			if (range) bookmarkRanges.set(id, range);
		}
		CSS.highlights.set('bookmark', new Highlight(...bookmarkRanges.values()));
	}

	/** @param {string} id */
	function revealBookmark(id) {
		const range = bookmarkRanges.get(id);
		if (!range) {
			addNote('notice', 'The bookmarked text could not be found in this chat.');
			return;
		}
		range.startContainer.parentElement?.scrollIntoView({ block: 'center' });
		followEnd = distanceFromEnd() < 2;
		showJumpButton();
		const flash = new Highlight(range);
		flash.priority = 1;
		CSS.highlights.set('bookmark-flash', flash);
		clearTimeout(flashTimer);
		flashTimer = setTimeout(() => CSS.highlights.delete('bookmark-flash'), 1500);
	}

	/**
	 * The selected text as a new bookmark, or null if it can't be one: it has
	 * to be within a single finished message. Selecting a whole paragraph
	 * often ends at the start of the next message, so blank ends are ignored.
	 */
	function selectionAsBookmark() {
		const selection = getSelection();
		if (!selection || selection.isCollapsed || streaming) return null;
		const range = selection.getRangeAt(0);
		const parts = [];
		for (const body of messagesEl.querySelectorAll('.message .body')) {
			if (!range.intersectsNode(body)) continue;
			const part = document.createRange();
			part.selectNodeContents(body);
			if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) {
				part.setStart(range.startContainer, range.startOffset);
			}
			if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) {
				part.setEnd(range.endContainer, range.endOffset);
			}
			if (part.toString().trim()) parts.push({ body, part });
		}
		if (parts.length !== 1) return null;
		const { body, part } = parts[0];
		const item = /** @type {HTMLElement} */ (body.closest('.message')).dataset.item;
		if (item === undefined) return null;
		const before = document.createRange();
		before.selectNodeContents(body);
		before.setEnd(part.startContainer, part.startOffset);
		let start = before.toString().length;
		for (const earlier of replyParts(Number(item))) {
			if (earlier.body === body) break;
			start += (earlier.body.textContent ?? '').length;
		}
		return {
			range: part,
			bookmark: {
				item: Number(item),
				start,
				quote: part.toString(),
				text: selection.toString(),
			},
		};
	}

	/** @param {string} label @param {Range} range @param {() => void} action */
	function showBookmarkButton(label, range, action) {
		bookmarkBtn.textContent = label;
		bookmarkBtn.hidden = false;
		bookmarkAction = action;
		bookmarkButtonRange = range;
		placeBookmarkButton();
	}

	/** Puts the button beside its text; called again as the messages scroll. */
	function placeBookmarkButton() {
		if (bookmarkBtn.hidden || !bookmarkButtonRange) return;
		const near = bookmarkButtonRange.getBoundingClientRect();
		// Above the text if there's room under the header, else below it, and
		// always within the messages.
		const area = messagesEl.getBoundingClientRect();
		if (near.bottom < area.top || near.top > area.bottom) {
			hideBookmarkButton();
			return;
		}
		const { offsetWidth: width, offsetHeight: height } = bookmarkBtn;
		const above = near.top - height - 6;
		const top = above >= area.top ? above : near.bottom + 6;
		bookmarkBtn.style.top = `${Math.max(area.top, Math.min(top, area.bottom - height - 6))}px`;
		bookmarkBtn.style.left = `${Math.max(8, Math.min(near.left, innerWidth - width - 8))}px`;
	}

	function hideBookmarkButton() {
		bookmarkBtn.hidden = true;
	}

	/** Offers to bookmark the selected text, if it can be. */
	function offerBookmark() {
		const selected = selectionAsBookmark();
		if (!selected) return false;
		showBookmarkButton('Bookmark', selected.range, () => {
			vscode.postMessage({ type: 'addBookmark', bookmark: selected.bookmark });
			getSelection()?.removeAllRanges();
		});
		return true;
	}

	/** Offers to remove the bookmark at a point that was clicked. @param {MouseEvent} e */
	function offerRemoval(e) {
		for (const [id, range] of bookmarkRanges) {
			const hit = Array.from(range.getClientRects()).some(
				(r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
			);
			if (!hit) continue;
			showBookmarkButton('Remove bookmark', range, () => vscode.postMessage({ type: 'removeBookmark', id }));
			return;
		}
	}

	document.addEventListener('mousedown', (e) => {
		if (e.target !== bookmarkBtn) hideBookmarkButton();
	});
	document.addEventListener('mouseup', (e) => {
		if (e.target === bookmarkBtn) return;
		// The browser updates the selection after this event.
		setTimeout(() => {
			if (offerBookmark()) return;
			const inMessages = messagesEl.contains(/** @type {Node} */ (e.target));
			if (inMessages && getSelection()?.isCollapsed) offerRemoval(e);
		});
	});
	// Selecting with the keyboard.
	document.addEventListener('keyup', (e) => {
		if (e.shiftKey || e.key === 'Shift') offerBookmark();
	});
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') hideBookmarkButton();
	});
	messagesEl.addEventListener('scroll', placeBookmarkButton);
	// Keep the text selected while the button is clicked.
	bookmarkBtn.addEventListener('mousedown', (e) => e.preventDefault());
	bookmarkBtn.addEventListener('click', () => {
		hideBookmarkButton();
		bookmarkAction();
	});

	/** @param {string} text @param {string[]} attachmentNames @param {number} item @param {string[]} [images] */
	function addUserMessage(text, attachmentNames, item, images = []) {
		const attached = attachmentNames.length > 0 ? `[attached: ${attachmentNames.join(', ')}]` : '';
		const el = addMessage('user', [text, attached].filter(Boolean).join('\n'), item);
		if (images.length === 0) return;
		const row = document.createElement('div');
		row.className = 'message-images';
		row.append(...images.map((url) => imageElement(url, 'Attached image')));
		el.prepend(row);
		scrollToEnd();
	}

	/** @param {string} url @param {string} description */
	function imageElement(url, description) {
		const img = document.createElement('img');
		img.src = url;
		img.alt = description;
		return img;
	}

	/** Redraws the panel for another chat. @param {any[]} items */
	function showChat(items) {
		messagesEl.replaceChildren();
		toolCallCards.clear();
		commandCards.clear();
		stopThinking();
		stepCount = 0;
		compactDivider = null;
		clearAttachments();
		items.forEach((item, i) => {
			if (item.kind === 'user') addUserMessage(item.text, item.attachmentNames, i, item.images);
			else if (item.kind === 'compacted') addNote('compact-divider', COMPACTED_TEXT);
			else {
				addMessage('assistant', item.text, i);
				addReplyStats(i, item.stats);
			}
		});
		jumpToEnd();
	}

	/** Divider for the compaction in progress; its text changes when it ends. */
	/** @type {HTMLElement | null} */
	let compactDivider = null;

	/**
	 * A muted line in the conversation from locai itself, not the model.
	 * @param {string} className
	 * @param {string} text
	 */
	function addNote(className, text) {
		const el = document.createElement('div');
		el.className = className;
		el.textContent = text;
		messagesEl.appendChild(el);
		scrollToEnd();
		return el;
	}

	// Which prompt comes next lives in promptHistory.js (loaded first, and unit-tested).
	const promptHistory = /** @type {any} */ (globalThis).locaiPromptHistory.createPromptHistory();

	/**
	 * Brings back an earlier prompt with the arrow keys. Returns whether the key was used.
	 * @param {KeyboardEvent} e
	 */
	function handlePromptHistoryKey(e) {
		if (e.isComposing || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;
		const prompt = promptHistory.move(e.key, inputEl.value, inputEl.selectionStart, inputEl.selectionEnd);
		if (prompt === null) return false;
		e.preventDefault();
		inputEl.value = prompt;
		inputEl.setSelectionRange(prompt.length, prompt.length);
		inputEl.scrollTop = inputEl.scrollHeight;
		return true;
	}

	function send() {
		if (slashActions.length > 0 && hasSlashCommand()) {
			runSlashAction(slashActions[slashIndex]);
			return;
		}
		showSlashActions([]);
		const text = inputEl.value.trim();
		if ((!text && pendingAttachments.length === 0) || streaming) return;
		if (openList) setOpenList(null);
		jumpToEnd();
		vscode.postMessage({
			type: 'send',
			text,
			attachments: pendingAttachments.slice(),
		});
		promptHistory.add(text);
		inputEl.value = '';
		clearAttachments();
		// Keep the conversation fluid: focus stays (or returns to) the
		// textarea after sending, so the next prompt is one keystroke away.
		inputEl.focus();
	}

	// ---- attachments ------------------------------------------------------

	// Which files are allowed lives in attachments.js (loaded first, and unit-tested).
	const { attachmentProblem, imagePlan, isImage, maxBytes, IMAGE_TYPES } = /** @type {any} */ (globalThis).locaiAttachments;

	/** The open file or selection, offered but not attached until clicked. */
	/** @type {{ kind: string; name: string; label: string } | null} */
	let editorContext = null;

	function renderAttachments() {
		attachmentsEl.innerHTML = '';
		for (let i = 0; i < pendingAttachments.length; i++) {
			const att = pendingAttachments[i];
			const chip = document.createElement('span');
			chip.className = 'attachment-chip';
			if (att.kind === 'image') chip.append(imageElement(att.content, ''));
			chip.append(att.name);
			const remove = document.createElement('button');
			remove.type = 'button';
			remove.className = 'chip-remove';
			remove.textContent = '×';
			remove.title = 'Remove attachment';
			remove.addEventListener('click', () => {
				pendingAttachments.splice(i, 1);
				renderAttachments();
			});
			chip.appendChild(remove);
			attachmentsEl.appendChild(chip);
		}
		const offer = editorContextChip();
		if (offer) attachmentsEl.appendChild(offer);
		attachmentsEl.hidden = attachmentsEl.childElementCount === 0;
	}

	/** The chip that attaches the open file or selection; null if there's nothing to add. */
	function editorContextChip() {
		const context = editorContext;
		if (!context) return null;
		if (pendingAttachments.some((a) => a.kind === context.kind && a.name === context.name)) return null;
		const chip = textButton(`+ ${context.label}`, 'attachment-chip context-chip', () => {
			vscode.postMessage({ type: 'attachEditorContext' });
			inputEl.focus();
		});
		chip.title = `Add ${context.name} to your message`;
		return chip;
	}

	function clearAttachments() {
		pendingAttachments.length = 0;
		renderAttachments();
	}

	/** @param {Array<{ name: string; size: number; type?: string; content?: string; kind?: string }>} files */
	function addAttachments(files) {
		for (const file of files) {
			const problem = attachmentProblem(file);
			if (problem) {
				addMessage('error', `${file.name} was not attached. ${problem}`);
				jumpToEnd();
				continue;
			}
			pendingAttachments.push({
				name: file.name,
				kind: file.kind ?? (isImage(file.type) ? 'image' : 'file'),
				content: /** @type {string} */ (file.content),
			});
		}
		renderAttachments();
	}

	// Hidden file input for the add-files button (picks images and text-like files).
	const fileInput = document.createElement('input');
	fileInput.type = 'file';
	fileInput.multiple = true;
	fileInput.style.display = 'none';
	fileInput.accept = IMAGE_TYPES.join(',') + ',.txt,.md,.json,.ts,.tsx,.js,.jsx,.py,.rs,.go,.c,.cpp,.h,.css,.html,.xml,.yml,.yaml,.toml,.sh,.sql,.csv,.log,text/*';
	fileInput.addEventListener('change', () => {
		readFiles(fileInput.files).then(addAttachments);
		fileInput.value = '';
	});
	document.body.appendChild(fileInput);

	attachBtn.addEventListener('click', () => fileInput.click());

	/**
	 * Reads files as text, and images as data URLs. One that is too big or
	 * can't be read has no content.
	 * @param {FileList | null | undefined} fileList
	 */
	function readFiles(fileList) {
		return Promise.all(
			Array.from(fileList || []).map(async (f) => {
				const file = { name: f.name, size: f.size, type: f.type };
				if (f.size > maxBytes(f.type)) return file;
				try {
					return { ...file, content: await (isImage(f.type) ? readImage(f) : readAs('Text', f)) };
				} catch {
					// addAttachments tells the user that it couldn't be read.
					return file;
				}
			})
		);
	}

	/** @param {'Text' | 'DataURL'} format @param {File} file @returns {Promise<string>} */
	function readAs(format, file) {
		return new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result));
			reader.onerror = () => reject(reader.error);
			if (format === 'Text') reader.readAsText(file);
			else reader.readAsDataURL(file);
		});
	}

	/** The image as a data URL, resized or converted if need be. @param {File} file */
	async function readImage(file) {
		// Also proves that it is an image, whatever its name says.
		const bitmap = await createImageBitmap(file);
		try {
			const plan = imagePlan({ type: file.type, size: file.size, width: bitmap.width, height: bitmap.height });
			if (!plan.redraw) return await readAs('DataURL', file);
			const canvas = document.createElement('canvas');
			canvas.width = plan.width;
			canvas.height = plan.height;
			const context = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
			// JPEG has no transparency; without this it turns black.
			context.fillStyle = 'white';
			context.fillRect(0, 0, plan.width, plan.height);
			context.imageSmoothingQuality = 'high';
			context.drawImage(bitmap, 0, 0, plan.width, plan.height);
			return canvas.toDataURL('image/jpeg', 0.9);
		} finally {
			bitmap.close();
		}
	}

	inputEl.addEventListener('paste', (e) => {
		const data = e.clipboardData;
		// Some apps copy text as a picture too; the text is what was meant.
		if (!data || data.files.length === 0 || data.types.includes('text/plain')) return;
		e.preventDefault();
		readFiles(data.files).then(addAttachments);
	});

	// ---- tool calls --------------------------------------------------------

	/** id -> { cardEl, bodyEl } for in-flight/completed tool-call cards. */
	const toolCallCards = new Map();

	/** @param {{ id: string; name?: string; arguments?: string; done?: boolean }} msg */
	function upsertToolCall(msg) {
		let entry = toolCallCards.get(msg.id);
		if (!entry) {
			const card = document.createElement('div');
			card.className = 'tool-call';

			const header = document.createElement('div');
			header.className = 'tool-call-header';

			const icon = document.createElement('span');
			icon.className = 'tool-call-icon';
			icon.textContent = '⚙';

			const nameEl = document.createElement('span');
			nameEl.className = 'tool-call-name';
			nameEl.textContent = msg.name || 'tool';

			const statusEl = document.createElement('span');
			statusEl.className = 'tool-call-status';
			statusEl.textContent = 'streaming…';

			header.appendChild(icon);
			header.appendChild(nameEl);
			header.appendChild(statusEl);

			const bodyEl = document.createElement('pre');
			bodyEl.className = 'tool-call-args';

			card.appendChild(header);
			card.appendChild(bodyEl);
			addCard(card);

			entry = { cardEl: card, bodyEl, nameEl, statusEl };
			toolCallCards.set(msg.id, entry);
			// Counted here because one call arrives as many messages.
			stepCount++;
		}

		if (msg.name) entry.nameEl.textContent = msg.name;
		entry.bodyEl.textContent = formatArgs(msg.arguments ?? '');
		if (msg.done) {
			// Execution state arrives via toolResult; here we only mark the
			// argument stream as finished.
			entry.statusEl.textContent = 'ready';
			entry.cardEl.classList.add('ready');
		} else {
			entry.statusEl.textContent = 'streaming…';
		}
		scrollToEnd();
	}

	/**
	 * Asks the user to allow a file change or a command, showing exactly what
	 * will happen. A command's output is added to the same card as it runs.
	 * @param {{ callId: string; kind: 'file' | 'command'; toolName: string; label: string; preview: string; warning?: string; automatic: boolean }} msg
	 */
	function renderApproval(msg) {
		const isCommand = msg.kind === 'command';
		const card = document.createElement('div');
		card.className = `tool-call diff-approval ${msg.automatic ? 'done' : 'awaiting'}`;

		const header = document.createElement('div');
		header.className = 'tool-call-header';
		const icon = document.createElement('span');
		icon.className = 'tool-call-icon';
		icon.textContent = isCommand ? '❯' : '✎';
		const nameEl = document.createElement('span');
		nameEl.className = 'tool-call-name';
		if (isCommand) {
			// The label is the full path: too long for a heading, so it's in the tooltip.
			const folderName = msg.label.split(/[\\/]/).filter(Boolean).pop() ?? msg.label;
			nameEl.textContent = `Run in ${folderName}`;
			nameEl.title = msg.label;
		} else {
			nameEl.textContent = `${msg.toolName}: ${msg.label}`;
		}
		const statusEl = document.createElement('span');
		statusEl.className = 'tool-call-status';
		statusEl.textContent = msg.automatic ? 'accepted automatically' : 'awaiting review';
		header.append(icon, nameEl, statusEl);
		if (msg.automatic) {
			card.append(header, diffView(msg.preview));
			addCard(card);
			startReplyPart();
			return;
		}

		/** @param {boolean} approved */
		const respond = (approved) => {
			vscode.postMessage({ type: 'approvalResponse', callId: msg.callId, approved });
			acceptBtn.disabled = true;
			rejectBtn.disabled = true;
			card.classList.remove('awaiting');
			if (approved && isCommand) {
				// showCommandEnd finishes the card.
				statusEl.textContent = 'running';
				return;
			}
			statusEl.textContent = approved ? 'accepted' : 'rejected';
			card.classList.add(approved ? 'done' : 'failed');
			startReplyPart();
		};
		let needsConfirming = !!msg.warning;
		const acceptBtn = textButton(isCommand ? 'Run' : 'Accept', 'diff-accept', () => {
			if (!needsConfirming) {
				respond(true);
				return;
			}
			needsConfirming = false;
			acceptBtn.textContent = 'Yes, run it anyway';
			// Long enough that a double-click doesn't confirm by accident.
			acceptBtn.disabled = true;
			setTimeout(() => {
				if (card.classList.contains('awaiting')) acceptBtn.disabled = false;
			}, CONFIRM_DELAY_MS);
		});
		const rejectBtn = textButton('Reject', 'diff-reject', () => respond(false));
		const actions = document.createElement('div');
		actions.className = 'diff-actions';
		actions.append(acceptBtn, rejectBtn);

		if (isCommand) {
			const commandEl = document.createElement('pre');
			commandEl.className = 'command-text';
			commandEl.textContent = msg.preview;
			// Above the buttons, and never scrolled: read first, then decide.
			card.append(header, commandEl);
			if (msg.warning) {
				const warningEl = document.createElement('div');
				warningEl.className = 'command-warning';
				warningEl.textContent = `⚠ ${msg.warning}`;
				card.append(warningEl);
			}
			card.append(actions);
			commandCards.set(msg.callId, card);
		} else {
			// Buttons right under the header, so they are always visible
			// regardless of diff length or viewport size.
			card.append(header, actions, diffView(msg.preview));
		}
		addCard(card);
	}

	/** The diff line by line, so + and - lines can be coloured. @param {string} diff */
	function diffView(diff) {
		const diffEl = document.createElement('pre');
		diffEl.className = 'diff-view';
		for (const line of diff.split('\n')) {
			const lineEl = document.createElement('div');
			lineEl.className = 'diff-line';
			if (line.startsWith('+')) lineEl.classList.add('diff-add');
			else if (line.startsWith('-')) lineEl.classList.add('diff-del');
			else if (line.startsWith('@@')) lineEl.classList.add('diff-hunk');
			lineEl.textContent = line;
			diffEl.appendChild(lineEl);
		}
		return diffEl;
	}

	const CONFIRM_DELAY_MS = 800;

	/** Cards of approved commands, by call id. @type {Map<string, HTMLElement>} */
	const commandCards = new Map();

	/** @param {string} callId @param {string} output All of it so far, not just what's new. */
	function showCommandOutput(callId, output) {
		const card = commandCards.get(callId);
		if (!card) return;
		let outputEl = card.querySelector('.command-output');
		if (!outputEl) {
			outputEl = document.createElement('pre');
			outputEl.className = 'command-output';
			card.appendChild(outputEl);
		}
		outputEl.replaceChildren(...linkify(output));
		outputEl.scrollTop = outputEl.scrollHeight;
		scrollToEnd();
	}

	/** @param {string} callId @param {{ ended: string; exitCode: number | null; output: string }} result */
	function showCommandEnd(callId, result) {
		const card = commandCards.get(callId);
		if (!card) return;
		showCommandOutput(callId, result.output.trimEnd() || 'No output.');
		commandCards.delete(callId);
		const labels = { timeout: 'timed out', cancelled: 'stopped', failed: 'could not start' };
		const statusEl = /** @type {HTMLElement} */ (card.querySelector('.tool-call-status'));
		statusEl.textContent =
			/** @type {Record<string, string>} */ (labels)[result.ended] ?? `exit code ${result.exitCode ?? 'unknown'}`;
		card.classList.add(result.ended === 'exited' && result.exitCode === 0 ? 'done' : 'failed');
		startReplyPart();
	}


	/**
	 * Renders an ask_user prompt card: question, optional option buttons,
	 * and a free-text input. The user's answer is posted back as an
	 * 'askUserResponse' message; the card then shows the answer and disables
	 * further input. The toolResult message will update the tool-call card
	 * status when the executor finishes.
	 * @param {{ callId: string; question?: string; options?: string[] }} msg
	 */
	function renderUserPrompt(msg) {
		const card = document.createElement('div');
		card.className = 'tool-call ask-user';
		card.dataset.callId = msg.callId;

		const header = document.createElement('div');
		header.className = 'tool-call-header';

		const icon = document.createElement('span');
		icon.className = 'tool-call-icon';
		icon.textContent = '💬';

		const nameEl = document.createElement('span');
		nameEl.className = 'tool-call-name';
		nameEl.textContent = 'ask_user';

		const statusEl = document.createElement('span');
		statusEl.className = 'tool-call-status';
		statusEl.textContent = 'awaiting answer';

		header.appendChild(icon);
		header.appendChild(nameEl);
		header.appendChild(statusEl);

		const questionEl = document.createElement('div');
		questionEl.className = 'ask-question';
		questionEl.textContent = msg.question ?? '';

		const respond = (answer) => {
			vscode.postMessage({ type: 'askUserResponse', callId: msg.callId, answer });
			// Disable the card and show the answer; the toolResult message
			// will mark the original tool-call card done.
			for (const btn of card.querySelectorAll('button')) {
				/** @type {HTMLButtonElement} */ (btn).disabled = true;
			}
			if (input instanceof HTMLInputElement) input.disabled = true;
			statusEl.textContent = 'answered';
			card.classList.remove('awaiting');
			card.classList.add('done');
			startReplyPart();
		};

		const optionsEl = document.createElement('div');
		optionsEl.className = 'ask-options';
		const optionList = Array.isArray(msg.options) ? msg.options : [];
		for (const option of optionList) {
			const btn = document.createElement('button');
			btn.className = 'ask-option secondary';
			btn.textContent = option;
			btn.addEventListener('click', () => respond(option));
			optionsEl.appendChild(btn);
		}

		const input = document.createElement('input');
		input.type = 'text';
		input.className = 'ask-input';
		input.placeholder = 'Type an answer…';
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && input.value.trim()) {
				e.preventDefault();
				respond(input.value.trim());
			}
		});

		const submitBtn = document.createElement('button');
		submitBtn.className = 'ask-submit';
		submitBtn.textContent = 'Send';
		submitBtn.disabled = true;
		input.addEventListener('input', () => {
			submitBtn.disabled = !input.value.trim();
		});
		submitBtn.addEventListener('click', () => {
			if (input.value.trim()) respond(input.value.trim());
		});

		const inputRow = document.createElement('div');
		inputRow.className = 'ask-input-row';
		inputRow.appendChild(input);
		inputRow.appendChild(submitBtn);

		// Actions go right under the header so the answer surface is always
		// visible (same placement rule as the diff card).
		card.appendChild(header);
		card.appendChild(questionEl);
		if (optionList.length > 0) card.appendChild(optionsEl);
		card.appendChild(inputRow);
		card.classList.add('awaiting');
		addCard(card);
	}

	/** @param {string} args */
	/** @param {{ id: string; name?: string; content?: string; isError?: boolean }} msg */
	function renderToolResult(msg) {
		const entry = toolCallCards.get(msg.id);
		if (!entry) return;

		const resultEl = document.createElement('pre');
		resultEl.className = msg.isError
			? 'tool-call-result tool-call-result-error'
			: 'tool-call-result';
		resultEl.textContent = msg.content ?? '';
		entry.cardEl.appendChild(resultEl);

		entry.statusEl.textContent = msg.isError ? 'failed' : 'done';
		entry.cardEl.classList.remove('streaming');
		entry.cardEl.classList.add(msg.isError ? 'failed' : 'done');
		scrollToEnd();
	}

	/** @param {string} args */
	function formatArgs(args) {
		try {
			return JSON.stringify(JSON.parse(args), null, 2);
		} catch {
			// Partial JSON mid-stream: show raw so the user sees progress.
			return args;
		}
	}

	// Drag & drop onto the whole panel.
	window.addEventListener('dragover', (e) => {
		e.preventDefault();
		document.body.classList.add('dragover');
	});
	window.addEventListener('dragleave', (e) => {
		if (e.relatedTarget === null) document.body.classList.remove('dragover');
	});
	window.addEventListener('drop', (e) => {
		e.preventDefault();
		document.body.classList.remove('dragover');
		if (e.dataTransfer && e.dataTransfer.files.length > 0) {
			readFiles(e.dataTransfer.files).then(addAttachments);
		}
	});

	sendBtn.addEventListener('click', () => {
		if (streaming) vscode.postMessage({ type: 'cancel' });
		else send();
	});
	newChatBtn.addEventListener('click', () => {
		if (openList) setOpenList(null);
		vscode.postMessage({ type: 'newChat' });
		inputEl.focus();
	});
	settingsBtn.addEventListener('click', () => vscode.postMessage({ type: 'openSettings' }));

	inputEl.addEventListener('keydown', (e) => {
		if (handleSlashKey(e) || handlePromptHistoryKey(e)) return;
		if (e.key === 'Tab' && e.shiftKey && modes.length > 0) {
			e.preventDefault();
			const next = (modes.findIndex((mode) => mode.id === currentMode) + 1) % modes.length;
			chooseMode(modes[next].id);
			return;
		}
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			send();
		}
	});

	window.addEventListener('message', (event) => {
		const msg = event.data;
		switch (msg.type) {
			case 'userMessage':
				addUserMessage(msg.text, msg.attachmentNames, msg.item, msg.images);
				break;
			case 'notice':
				addNote('notice', msg.text);
				break;
			case 'compactStart':
				compactDivider = addNote(
					'compact-divider',
					msg.automatic
						? 'The context is nearly full. Compacting before your message is sent…'
						: 'Compacting conversation…'
				);
				break;
			case 'compactEnd':
				if (compactDivider) {
					compactDivider.textContent = msg.compacted
						? COMPACTED_TEXT
						: 'Not compacted. The conversation is unchanged.';
				}
				compactDivider = null;
				break;
			case 'promptHistory':
				promptHistory.set(msg.prompts);
				break;
			case 'unsent':
				// Back in the box, so nothing the user wrote is lost.
				inputEl.value = msg.text;
				pendingAttachments.push(...msg.attachments);
				renderAttachments();
				break;
			case 'streamStart':
				hideBookmarkButton();
				streamingItem = msg.item;
				stepCount = 0;
				replyStart = Date.now();
				setStreaming(true);
				startReplyPart();
				break;
			case 'reasoning':
				startReplyPart();
				// Reasoning models stream thinking before the real reply.
				// Show it dimmed above the body so the user sees progress.
				if (streamingEl) {
					reasoningText += msg.token;
					if (!reasoningEl) {
						// Native <details>/<summary>: the platform handles
						// collapse/expand, and CSS keys the arrow glyph and the
						// ellipsis off the [open] attribute — so the indicator can
						// never drift out of sync with the visible state. The JS
						// only builds the DOM; no toggle listener needed.
						reasoningEl = document.createElement('details');
						reasoningEl.className = 'reasoning';
						reasoningEl.open = false;
						const label = document.createElement('summary');
						label.className = 'reasoning-label';
						const arrow = document.createElement('span');
						arrow.className = 'reasoning-arrow';
						const labelText = document.createElement('span');
						labelText.className = 'reasoning-label-text';
						labelText.textContent = 'Thinking';
						label.appendChild(arrow);
						label.appendChild(labelText);
						const text = document.createElement('div');
						text.className = 'reasoning-text';
						reasoningEl.appendChild(label);
						reasoningEl.appendChild(text);
						const bodyEl = streamingEl.querySelector('.body');
						streamingEl.insertBefore(
							reasoningEl,
							bodyEl || streamingEl.firstChild
						);
					}
					const textEl = reasoningEl.querySelector('.reasoning-text');
					// Below a card, thinking starts with the break that separates it from earlier thinking.
					if (textEl) textEl.textContent = reasoningText.trimStart();
					scrollToEnd();
				}
				break;
			case 'token':
				startReplyPart();
				if (streamingEl) {
					// First real content: the thinking phase is done — collapse
					// the reasoning block and drop the cycling placeholder line.
					if (reasoningEl) {
						reasoningEl.classList.add('done');
						stopThinking();
					}
					const bodyEl = streamingEl.querySelector('.body');
					if (bodyEl) {
						streamingText += msg.token;
						// Re-render per token: cheap for typical reply sizes and
						// keeps formatting correct mid-stream.
						renderMarkdown(bodyEl, streamingText);
					}
					scrollToEnd();
				}
				break;
			case 'toolCall':
				currentTool = `Running ${msg.name || 'tool'}\u2026`;
				upsertToolCall(msg);
				break;
			case 'toolResult':
				currentTool = null;
				renderToolResult(msg);
				break;
			case 'approval':
				renderApproval(msg);
				break;
			case 'commandOutput':
				showCommandOutput(msg.callId, msg.output);
				break;
			case 'commandEnd':
				showCommandEnd(msg.callId, msg.result);
				break;
			case 'askUser':
				renderUserPrompt(msg);
				break;
			case 'streamEnd':
				setStreaming(false);
				addReplyStats(streamingItem, msg.stats);
				break;
			case 'error':
				// What streamed before a failure isn't kept, so it can't be bookmarked.
				for (const { message } of replyParts(streamingItem)) delete message.dataset.item;
				addMessage('error', msg.message);
				setStreaming(false);
				break;
			case 'chat':
				showChat(msg.items);
				break;
			case 'mode':
				showMode(msg.mode, msg.modes);
				if (openList === 'prompt') vscode.postMessage({ type: 'action', action: 'prompt' });
				break;
			case 'editorContext':
				editorContext = msg.context;
				renderAttachments();
				break;
			case 'attach':
				addAttachments([msg.attachment]);
				break;
			case 'title':
				titleEl.textContent = msg.title;
				titleEl.title = msg.title;
				break;
			case 'chatList':
				if (openList === 'history') {
					renderList(
						'No saved chats in this project yet.',
						msg.chats.map((/** @type {any} */ chat) => chatRow(chat, chat.id === msg.currentId))
					);
				}
				break;
			case 'bookmarkList':
				if (openList === 'bookmarks') {
					renderList(
						'No bookmarks in this project yet. Select some text in a chat to add one.',
						msg.bookmarks.map(bookmarkRow)
					);
				}
				break;
			case 'prompt':
				showPrompt(msg);
				break;
			case 'bookmarks':
				bookmarks = msg.bookmarks;
				highlightBookmarks();
				break;
			case 'revealBookmark':
				revealBookmark(msg.id);
				break;
			case 'itemCount':
				for (const el of messagesEl.querySelectorAll('.message[data-item]')) {
					const message = /** @type {HTMLElement} */ (el);
					if (Number(message.dataset.item) >= msg.count) delete message.dataset.item;
				}
				break;
			case 'settingsChanged':
				// The prompt on show may be the setting that changed.
				if (openList === 'prompt') vscode.postMessage({ type: 'action', action: 'prompt' });
				break;
			case 'status':
				// Hidden rather than left out, so the setting also applies to replies already shown.
				messagesEl.classList.toggle('hide-reply-stats', !msg.showReplyStats);
				modelEl.textContent = msg.model || '';
				modelEl.title = msg.model || '';
				tokensEl.textContent = msg.tokens || '';
				break;
		}
	});

	vscode.postMessage({ type: 'ready' });
	inputEl.focus();
})();
