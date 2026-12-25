import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeEditorContext } from '../src/editorContext';

const at = (startLine: number, endLine: number, endCharacter = 5) => ({
	start: { line: startLine, character: 0 },
	end: { line: endLine, character: endCharacter },
});

test('with nothing selected, it is the whole file', () => {
	assert.deepEqual(describeEditorContext('src/app/main.ts', at(4, 4, 0)), {
		kind: 'file',
		name: 'src/app/main.ts',
		label: 'main.ts',
	});
});

test('a selection is named by its lines, counted from 1', () => {
	assert.deepEqual(describeEditorContext('src/main.ts', at(9, 19)), {
		kind: 'selection',
		name: 'src/main.ts (lines 10-20)',
		label: 'main.ts:10-20',
	});
});

test('a selection within one line names that line', () => {
	const { name, label } = describeEditorContext('main.ts', at(2, 2));
	assert.equal(name, 'main.ts (line 3)');
	assert.equal(label, 'main.ts:3');
});

test('a selection ending at the start of a line does not count that line', () => {
	assert.equal(describeEditorContext('main.ts', at(2, 5, 0)).label, 'main.ts:3-5');
	assert.equal(describeEditorContext('main.ts', at(2, 3, 0)).label, 'main.ts:3');
});

test('the label is the file name for Windows paths too', () => {
	assert.equal(describeEditorContext('C:\\work\\main.ts', at(0, 0, 0)).label, 'main.ts');
});
