/**
 * Markdown renderer for the chat webview. Loaded before chat.js, which uses
 * it through globalThis.locaiMarkdown; also loadable from Node so it can be
 * unit-tested with a stand-in document.
 */
// @ts-check
(function () {
	// ---- markdown rendering -------------------------------------------------
	//
	// Tiny, dependency-free markdown renderer built entirely with DOM APIs
	// (the webview CSP forbids inline scripts and trustedTypes is off, so
	// innerHTML with model output is not an option). Everything the parser
	// emits is either escaped text or a whitelisted element. The only model
	// output that reaches an attribute is a link's address, checked by linkTo.
	//
	// Supported: #–#### headings, - / * / 1. lists (nested by indent),
	// fenced ``` blocks (in list items too), tables, blockquotes, hr, and inline code, bold,
	// italic, strikethrough, and links and plain addresses (http/https only).

	const CODE_FENCE_RE = /^(\s*)```([a-zA-Z0-9+-]*)\s*$/;
	const HEADING_RE = /^(#{1,4})\s+(.*)$/;
	const HR_RE = /^(-{3,}|\*{3,}|_{3,})$/;
	const UL_RE = /^\s*[-*]\s+(.*)$/;
	const OL_RE = /^\s*(\d+)[.)]\s+(.*)$/;
	const INDENTED_RE = /^(\t| {2,})/;
	const QUOTE_RE = /^>\s?(.*)$/;
	const LINK_RE = /\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)\)/g;
	// Stops at invisible characters, which could change how an address reads.
	const ADDRESS_RE = /\bhttps?:\/\/[^\s<>"'`*\p{C}]+/gu;
	const CODE_RE = /`([^`\n]+)`/g;
	const BOLD_RE = /\*\*([^*\n]+)\*\*/g;
	const ITALIC_RE = /\*([^*\n]+)\*/g;
	const STRIKE_RE = /~~([^~\n]+)~~/g;

	/**
	 * An empty link to `address`, or null if it isn't valid or is disguised:
	 * http://localhost:5173@evil.com looks local but goes to evil.com.
	 * @param {string} address
	 */
	function linkTo(address) {
		let url;
		try {
			url = new URL(address);
		} catch {
			return null;
		}
		if (url.username || url.password) return null;
		const a = document.createElement('a');
		a.href = address;
		// The label can say anything, so hovering shows the real address, with
		// lookalike letters in the site's name spelled out (xn--...).
		a.title = url.href;
		// Model-generated links open externally; never navigate the webview.
		a.target = '_blank';
		a.rel = 'noopener';
		return a;
	}

	/** Drops the punctuation of the sentence around an address. @param {string} match */
	function trimAddress(match) {
		let address = match;
		for (;;) {
			const unopened = address.endsWith(')') && address.split(')').length > address.split('(').length;
			if (!unopened && !/[.,;:!?\]}~]$/.test(address)) return address;
			address = address.slice(0, -1);
		}
	}

	/**
	 * Plain text as nodes, with its web addresses as links.
	 * @param {string} text
	 */
	function linkify(text) {
		/** @type {Array<Node>} */
		const nodes = [];
		let end = 0;
		for (const match of text.matchAll(ADDRESS_RE)) {
			const address = trimAddress(match[0]);
			const a = linkTo(address);
			if (!a) continue;
			a.textContent = address;
			if (match.index > end) nodes.push(document.createTextNode(text.slice(end, match.index)));
			nodes.push(a);
			end = match.index + address.length;
		}
		if (end < text.length) nodes.push(document.createTextNode(text.slice(end)));
		return nodes;
	}

	/** Parses one inline span into DOM nodes (no HTML ever created here). */
	function parseInline(text) {
		// Each formatted span is swapped for a placeholder token as soon as
		// it is built, so later passes can't re-process it (e.g. ** inside
		// code), and so an outer span can hold it (e.g. code inside bold).
		/** @type {Array<Node>} */
		const stash = [];
		// Placeholders use \x01/\x02 rather than NUL: a lone \u0000 inside a
		// regex literal is a syntax error under the "u" flag and is easy to
		// mangle through tooling; these control chars are equally safe.
		const keep = (node) => {
			stash.push(node);
			return `\x01${stash.length - 1}\x02`;
		};

		/**
		 * Turns a string that may contain placeholders into nodes: plain runs
		 * become text nodes, placeholders become their stashed nodes.
		 * (String.split with a capture group would leak the digits as
		 * standalone items, so walk it instead.)
		 * @param {string} str
		 */
		const expand = (str) => {
			/** @type {Array<Node>} */
			const nodes = [];
			const PLACEHOLDER_RE = /\x01(\d+)\x02/;
			let rest = str;
			while (rest.length > 0) {
				const m = PLACEHOLDER_RE.exec(rest);
				if (!m) {
					nodes.push(document.createTextNode(rest));
					break;
				}
				if (m.index > 0) nodes.push(document.createTextNode(rest.slice(0, m.index)));
				nodes.push(stash[Number(m[1])]);
				rest = rest.slice(m.index + m[0].length);
			}
			return nodes;
		};

		/**
		 * An element whose content may already hold placeholders (e.g. code
		 * inside bold), so the nested nodes are expanded, not shown as text.
		 * @param {HTMLElement} node
		 * @param {string} content
		 */
		const fill = (node, content) => {
			for (const child of expand(content)) node.appendChild(child);
			return node;
		};

		/** @param {string} tag @param {string} content */
		const wrap = (tag, content) => fill(document.createElement(tag), content);

		// Code first: its content is literal, so later passes must not touch it.
		let s = String(text).replace(CODE_RE, (_, code) => {
			const node = document.createElement('code');
			for (const child of linkify(code)) node.appendChild(child);
			return keep(node);
		});
		s = s.replace(LINK_RE, (match, label, href) => {
			const a = linkTo(href);
			if (!a) return match;
			fill(a, label);
			// Code in the label may hold a link of its own; keep only this one.
			for (const code of a.children) code.textContent = code.textContent;
			return keep(a);
		});
		s = s.replace(ADDRESS_RE, (match) => {
			const address = trimAddress(match);
			const a = linkTo(address);
			if (!a) return match;
			a.textContent = address;
			return keep(a) + match.slice(address.length);
		});
		s = s.replace(BOLD_RE, (_, t) => keep(wrap('strong', t)));
		s = s.replace(ITALIC_RE, (_, t) => keep(wrap('em', t)));
		s = s.replace(STRIKE_RE, (_, t) => keep(wrap('del', t)));

		return expand(s);
	}

	/** @param {string} text */
	function appendInline(el, text) {
		for (const node of parseInline(text)) el.appendChild(node);
	}

	/** Width of the leading whitespace, with a tab as four spaces. @param {string} line */
	function indentOf(line) {
		return /^\s*/.exec(line)[0].replace(/\t/g, '    ').length;
	}

	function isTableRow(line) {
		return line.trim().startsWith('|');
	}

	/** '@|a|b|c' -> ['a', 'b', 'c'] */
	function splitTableRow(line) {
		return line
			.trim()
			.replace(/^\||\|$/g, '')
			.split('|')
			.map((cell) => cell.trim());
	}

	/**
	 * Renders markdown text into `container` (cleared first) using DOM nodes.
	 * @param {HTMLElement} container
	 * @param {string} markdown
	 */
	function renderMarkdown(container, markdown) {
		container.textContent = '';
		const lines = String(markdown).split('\n');
		/** The open lists, outermost first, with how far each is indented. @type {Array<{ el: HTMLElement; indent: number }>} */
		let lists = [];
		/** @type {HTMLElement | null} */
		let paraEl = null;
		/** @type {HTMLElement | null} */
		let quoteEl = null;

		const endBlock = () => {
			lists = [];
			paraEl = null;
			quoteEl = null;
		};
		const getPara = () => {
			if (!paraEl || quoteEl) {
				paraEl = document.createElement('p');
				(containerElForPara()).appendChild(paraEl);
			}
			return paraEl;
		};
		/** Paragraphs inside a blockquote live in the quote element. */
		const containerElForPara = () => quoteEl ?? container;

		/** Indented lines belong to the list item above them. @param {string} line */
		const parentFor = (line) => {
			if (!INDENTED_RE.test(line)) lists = [];
			while (lists.length > 1 && indentOf(line) <= lists[lists.length - 1].indent) lists.pop();
			return innermostItem();
		};
		/** The item being written, or where blocks go outside a list. */
		const innermostItem = () =>
			/** @type {HTMLElement} */ (lists[lists.length - 1]?.el.lastChild ?? containerElForPara());

		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];

			// Fenced code block: consume until the closing fence.
			const fence = CODE_FENCE_RE.exec(line);
			if (fence) {
				paraEl = null;
				quoteEl = null;
				const indent = fence[1].length;
				const indentRe = new RegExp(`^\\s{0,${indent}}`);
				// A deeper fence is part of the code, such as an example of Markdown.
				const closes = (/** @type {string} */ l) => (CODE_FENCE_RE.exec(l)?.[1].length ?? Infinity) <= indent;
				const codeLines = [];
				i++;
				while (i < lines.length && !closes(lines[i])) {
					codeLines.push(lines[i].replace(indentRe, ''));
					i++;
				}
				const pre = document.createElement('pre');
				const code = document.createElement('code');
				if (fence[2]) code.classList.add('lang-' + fence[2]);
				for (const child of linkify(codeLines.join('\n'))) code.appendChild(child);
				pre.appendChild(code);
				parentFor(line).appendChild(pre);
				continue;
			}

			if (line.trim() === '') {
				// The list stays open: its next item or indented text may follow.
				paraEl = null;
				quoteEl = null;
				continue;
			}

			if (HR_RE.test(line.trim())) {
				endBlock();
				container.appendChild(document.createElement('hr'));
				continue;
			}

			const heading = HEADING_RE.exec(line);
			if (heading) {
				endBlock();
				const h = document.createElement('h' + heading[1].length);
				appendInline(h, heading[2]);
				container.appendChild(h);
				continue;
			}

			// Table: header row, separator row, then body rows.
			if (isTableRow(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
				endBlock();
				const table = document.createElement('table');
				const thead = document.createElement('thead');
				const headRow = document.createElement('tr');
				for (const cell of splitTableRow(line)) {
					const th = document.createElement('th');
					appendInline(th, cell);
					headRow.appendChild(th);
				}
				thead.appendChild(headRow);
				table.appendChild(thead);
				const tbody = document.createElement('tbody');
				i += 2;
				while (i < lines.length && isTableRow(lines[i])) {
					const row = document.createElement('tr');
					for (const cell of splitTableRow(lines[i])) {
						const td = document.createElement('td');
						appendInline(td, cell);
						row.appendChild(td);
					}
					tbody.appendChild(row);
					i++;
				}
				i--;
				table.appendChild(tbody);
				container.appendChild(table);
				continue;
			}

			const quote = QUOTE_RE.exec(line);
			if (quote) {
				lists = [];
				paraEl = null;
				if (!quoteEl) {
					quoteEl = document.createElement('blockquote');
					container.appendChild(quoteEl);
				}
				const p = document.createElement('p');
				appendInline(p, quote[1]);
				quoteEl.appendChild(p);
				continue;
			}

			const ul = UL_RE.exec(line);
			const ol = ul ? null : OL_RE.exec(line);
			if (ul || ol) {
				const tag = ul ? 'ul' : 'ol';
				const indent = indentOf(line);
				while (lists.length > 1 && indent < lists[lists.length - 1].indent) lists.pop();
				let list = lists[lists.length - 1];
				// One space is more likely a slip than a new level.
				const deeper = list && indent >= list.indent + 2;
				if (!list || deeper || list.el.tagName.toLowerCase() !== tag) {
					if (list && !deeper) lists.pop();
					const listEl = document.createElement(tag);
					// Carry on the numbering when something came between the steps.
					if (ol && Number(ol[1]) !== 1) /** @type {HTMLOListElement} */ (listEl).start = Number(ol[1]);
					innermostItem().appendChild(listEl);
					list = { el: listEl, indent };
					lists.push(list);
				}
				paraEl = null;
				quoteEl = null;
				const li = document.createElement('li');
				appendInline(li, (ul ? ul[1] : ol[2]));
				list.el.appendChild(li);
				continue;
			}

			// Plain paragraph line (blank line above starts a new one).
			const parent = parentFor(line);
			if (!paraEl || quoteEl) {
				paraEl = document.createElement('p');
				parent.appendChild(paraEl);
			} else {
				paraEl.appendChild(document.createTextNode('\n'));
			}
			appendInline(paraEl, parent === container ? line : line.trim());
		}
	}

	const api = { parseInline, linkify, renderMarkdown };
	// @ts-ignore -- `module` exists only when loaded by Node (tests).
	if (typeof module === 'object' && module.exports) module.exports = api;
	else /** @type {any} */ (globalThis).locaiMarkdown = api;
})();
