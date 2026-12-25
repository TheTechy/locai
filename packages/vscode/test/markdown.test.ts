import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'path';

// ---- a minimal stand-in for the webview's DOM ----------------------------------

class FakeText {
	constructor(public textContent: string) {}
}

class FakeElement {
	children: Array<FakeElement | FakeText> = [];
	classes: string[] = [];
	href = '';
	start = 1;
	target = '';
	rel = '';
	classList = { add: (name: string) => this.classes.push(name) };

	constructor(public tag: string) {}

	appendChild<T extends FakeElement | FakeText>(node: T): T {
		this.children.push(node);
		return node;
	}

	get tagName(): string {
		return this.tag.toUpperCase();
	}

	get lastChild(): FakeElement | FakeText | null {
		return this.children.at(-1) ?? null;
	}

	get textContent(): string {
		return this.children.map((child) => child.textContent).join('');
	}

	set textContent(value: string) {
		this.children = value ? [new FakeText(value)] : [];
	}
}

(globalThis as any).document = {
	createElement: (tag: string) => new FakeElement(tag),
	createTextNode: (text: string) => new FakeText(text),
};

/** Compact HTML-like rendering of fake nodes, for readable assertions. */
function html(node: FakeElement | FakeText): string {
	if (node instanceof FakeText) return node.textContent;
	const href = node.href ? ` href="${node.href}"` : '';
	const start = node.start === 1 ? '' : ` start="${node.start}"`;
	return `<${node.tag}${href}${start}>${node.children.map(html).join('')}</${node.tag}>`;
}

// Compiled tests run from dist-test/test; the webview scripts stay in media/.
const markdown = require(path.join(__dirname, '..', '..', 'media', 'markdown.js')) as {
	parseInline(text: string): Array<FakeElement | FakeText>;
	renderMarkdown(container: FakeElement, markdown: string): void;
};

/** Renders whole lines, without the container around them. */
function blocks(...lines: string[]): string {
	const container = new FakeElement('div');
	markdown.renderMarkdown(container, lines.join('\n'));
	return container.children.map(html).join('');
}

const inline = (text: string) => markdown.parseInline(text).map(html).join('');

// ---- formatting that contains other formatting ----------------------------------

test('bold containing code renders the code, not a placeholder number', () => {
	assert.equal(
		inline('**`@locai/core`** (`packages/core`)'),
		'<strong><code>@locai/core</code></strong> (<code>packages/core</code>)'
	);
});

test('italic and strikethrough containing code render the code', () => {
	assert.equal(inline('*see `a.ts`*'), '<em>see <code>a.ts</code></em>');
	assert.equal(inline('~~old `api()`~~'), '<del>old <code>api()</code></del>');
});

test('a link whose label is code renders the code inside the link', () => {
	assert.equal(inline('[`README`](https://example.com)'), '<a href="https://example.com"><code>README</code></a>');
});

test('bold containing a link renders the link', () => {
	assert.equal(
		inline('**see [the docs](https://example.com)**'),
		'<strong>see <a href="https://example.com">the docs</a></strong>'
	);
});

test('a list item with bold code shows the package name', () => {
	const container = new FakeElement('div');
	markdown.renderMarkdown(container, '- **`@locai/core`** (`packages/core`) — the core');

	assert.equal(
		html(container),
		'<div><ul><li><strong><code>@locai/core</code></strong> (<code>packages/core</code>) — the core</li></ul></div>'
	);
});

// ---- content under list items ---------------------------------------------------

test('a code block indented under a step stays in that step, without the indent', () => {
	assert.equal(
		blocks('1. Start', '2. **Build:**', '   ```bash', '   npm install', '     --force', '   ```', '   *Then reload.*', '3. Connect'),
		'<ol><li>Start</li>' +
			'<li><strong>Build:</strong><pre><code>npm install\n  --force</code></pre><p><em>Then reload.</em></p></li>' +
			'<li>Connect</li></ol>'
	);
});

test('blank lines around an indented code block do not break up the list', () => {
	assert.equal(
		blocks('1. Build:', '', '   ```', '   npm test', '', '   npm start', '   ```', '', '2. Connect'),
		'<ol><li>Build:<pre><code>npm test\n\nnpm start</code></pre></li><li>Connect</li></ol>'
	);
});

test('an indented code block outside a list is still a code block', () => {
	assert.equal(blocks('Run:', '  ```', '  ls', '  ```'), '<p>Run:</p><pre><code>ls</code></pre>');
});

test('steps keep their numbers after a code block that is not indented', () => {
	assert.equal(
		blocks('1. Build:', '```', 'npm test', '```', '2. Connect'),
		'<ol><li>Build:</li></ol><pre><code>npm test</code></pre><ol start="2"><li>Connect</li></ol>'
	);
});

test('text between list items stays between them', () => {
	assert.equal(blocks('- one', 'note', '- two'), '<ul><li>one</li></ul><p>note</p><ul><li>two</li></ul>');
	assert.equal(blocks('- one', '', 'note'), '<ul><li>one</li></ul><p>note</p>');
});

test('wrapped lines do not run their words together', () => {
	assert.equal(blocks('one', 'two'), '<p>one\ntwo</p>');
	assert.equal(blocks('- item', '  more', '  text'), '<ul><li>item<p>more\ntext</p></li></ul>');
});

test('a more deeply indented fence inside a code block is part of the code', () => {
	assert.equal(
		blocks('```', '1. Build:', '   ```', '   ls', '   ```', '```', 'after'),
		'<pre><code>1. Build:\n   ```\n   ls\n   ```</code></pre><p>after</p>'
	);
});

test('a code block still being written is shown as code', () => {
	assert.equal(blocks('1. Build:', '   ```bash', '   npm i'), '<ol><li>Build:<pre><code>npm i</code></pre></li></ol>');
});

// ---- nested lists ----------------------------------------------------------------

test('indented bullets are nested, to any depth, and come back out', () => {
	assert.equal(
		blocks('- a', '  - b', '    - c', '  - d', '- e'),
		'<ul><li>a<ul><li>b<ul><li>c</li></ul></li><li>d</li></ul></li><li>e</li></ul>'
	);
});

test('coming out several levels at once returns to the outer list', () => {
	assert.equal(blocks('- a', '  - b', '    - c', '- d'), '<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>');
});

test('bullets under a numbered step do not restart the numbering', () => {
	assert.equal(
		blocks('1. one', '   - x', '   - y', '2. two', '', '   * z', '', '3. three'),
		'<ol><li>one<ul><li>x</li><li>y</li></ul></li><li>two<ul><li>z</li></ul></li><li>three</li></ol>'
	);
});

test('tabs nest bullets too', () => {
	assert.equal(blocks('- a', '\t- b', '- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
});

test('a list that is indented as a whole is not nested', () => {
	assert.equal(blocks('  - a', '  - b', '- c'), '<ul><li>a</li><li>b</li><li>c</li></ul>');
});

test('a one-space slip in the indent does not start a new level', () => {
	assert.equal(blocks('- a', ' - b', '- c'), '<ul><li>a</li><li>b</li><li>c</li></ul>');
});

test('indented text and code go to the item they line up with', () => {
	assert.equal(
		blocks('1. one', '   - x', '     more on x', '', '   back to one', '   ```', '   ls', '   ```', '2. two'),
		'<ol><li>one<ul><li>x<p>more on x</p></li></ul><p>back to one</p><pre><code>ls</code></pre></li><li>two</li></ol>'
	);
});

// ---- behaviour that must not change ---------------------------------------------

test('code content is shown literally, not formatted', () => {
	assert.equal(inline('`**not bold**`'), '<code>**not bold**</code>');
});

test('plain text, including digits, is untouched', () => {
	assert.equal(inline('version 0 and 12 items'), 'version 0 and 12 items');
});

test('only http and https links become links', () => {
	assert.equal(inline('[x](javascript:alert(1))'), '[x](javascript:alert(1))');
});
