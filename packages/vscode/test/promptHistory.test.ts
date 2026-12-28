import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'path';

interface PromptHistory {
	set(prompts: string[]): void;
	add(prompt: string): void;
	move(key: string, text: string, start: number, end?: number): string | null;
}
const { createPromptHistory } = require(path.join(__dirname, '../../media/promptHistory.js')) as {
	createPromptHistory(): PromptHistory;
};

/** A message box, with the cursor left at the end after each change as in the panel. */
function box(prompts: string[], text = '', cursor = 0) {
	const history = createPromptHistory();
	history.set(prompts);
	const press = (key: string) => {
		const shown = history.move(key, state.text, state.cursor);
		if (shown === null) return null;
		state.text = shown;
		state.cursor = shown.length;
		return shown;
	};
	const state = { history, text, cursor, up: () => press('ArrowUp'), down: () => press('ArrowDown') };
	return state;
}

test('up goes back through the prompts and stops at the oldest', () => {
	const b = box(['one', 'two']);
	assert.deepEqual([b.up(), b.up(), b.up()], ['two', 'one', null]);
	assert.equal(b.text, 'one');
});

test('down comes forward again, ending at the draft', () => {
	const b = box(['one', 'two'], 'my draft', 0);
	b.up();
	b.up();
	assert.deepEqual([b.down(), b.down(), b.down()], ['two', 'my draft', null]);
});

test('the arrows move the cursor as usual inside a message', () => {
	assert.equal(box(['one'], 'a draft', 7).up(), null);
	assert.equal(box(['one'], 'a draft', 3).up(), null);
	assert.equal(box(['one'], '', 0).down(), null);

	const b = box(['one', 'line 1\nline 2']);
	b.up();
	b.cursor = 9;
	assert.equal(b.up(), null);
	b.cursor = 0;
	assert.equal(b.up(), 'one');
});

test('selected text is left alone', () => {
	const { history } = box(['one']);
	assert.equal(history.move('ArrowUp', 'draft', 0, 5), null);
});

test('an edited prompt becomes the draft', () => {
	const b = box(['one', 'two']);
	b.up();
	b.text = 'two, but better';
	b.cursor = b.text.length;
	assert.equal(b.up(), null);
	assert.equal(b.down(), null);
	b.cursor = 0;
	assert.equal(b.up(), 'two');
	assert.equal(b.down(), 'two, but better');
});

test('a sent prompt is the first one back', () => {
	const b = box(['one', 'two']);
	b.up();
	b.up();
	b.history.add('three');
	b.text = '';
	b.cursor = 0;
	assert.deepEqual([b.up(), b.up()], ['three', 'two']);
});

test('repeats in a row and empty prompts are skipped', () => {
	const b = box(['one', 'two', 'two', '', 'two']);
	assert.deepEqual([b.up(), b.up(), b.up()], ['two', 'one', null]);
});

test('only the last 100 are kept', () => {
	const b = box(Array.from({ length: 150 }, (_, i) => `prompt ${i}`));
	let count = 0;
	while (b.up() !== null) count++;
	assert.equal(count, 100);
	assert.equal(b.text, 'prompt 50');
});
