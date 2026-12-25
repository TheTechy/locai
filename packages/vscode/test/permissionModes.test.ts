import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import * as core from '@locai/core';
import type { ToolDefinition } from '@locai/core';
import { MODES, needsApproval, parseMode, planRefusal } from '../src/permissionModes';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'locai-modes-')));
const edit = (...names: string[]) => ({ kind: 'file' as const, paths: names.map((name) => path.join(root, name)) });
const command = { kind: 'command' as const, paths: [] };

test('manual and plan ask about everything', () => {
	for (const mode of ['manual', 'plan'] as const) {
		assert.equal(needsApproval(mode, edit('a.ts')), true);
		assert.equal(needsApproval(mode, command), true);
	}
});

test('accept edits lets file changes through, but not commands', () => {
	assert.equal(needsApproval('acceptEdits', edit('src/new/a.ts')), false);
	assert.equal(needsApproval('acceptEdits', edit('a.ts', 'b.ts')), false);
	assert.equal(needsApproval('acceptEdits', command), true);
});

test('anything with a warning asks in every mode', () => {
	for (const { id } of MODES) {
		assert.equal(needsApproval(id, { ...command, warning: 'careful' }), true, id);
		assert.equal(needsApproval(id, { ...edit('a.ts'), warning: 'careful' }), true, id);
	}
});

test('files that can run commands or change settings always ask', () => {
	for (const name of ['.vscode/settings.json', '.vscode', '.VSCode/tasks.json', '.git/hooks/pre-commit', 'sub/.git/config', 'my.code-workspace']) {
		assert.equal(needsApproval('acceptEdits', edit(name)), true, name);
		assert.equal(needsApproval('acceptEdits', edit('a.ts', name)), true, `moving to ${name}`);
	}
	assert.equal(needsApproval('acceptEdits', edit('.gitignore')), false);
});

test('a link to a protected folder does not get round that', { skip: process.platform === 'win32' }, () => {
	fs.mkdirSync(path.join(root, '.vscode'));
	fs.symlinkSync(path.join(root, '.vscode'), path.join(root, 'innocent'));
	assert.equal(needsApproval('acceptEdits', edit('innocent/settings.json')), true);
});

test('a file change that names no file asks', () => {
	assert.equal(needsApproval('acceptEdits', { kind: 'file', paths: [] }), true);
});

test('an unknown saved mode falls back to manual', () => {
	for (const value of [undefined, null, 'auto', 'Plan', 1, {}]) assert.equal(parseMode(value), 'manual');
	for (const { id } of MODES) assert.equal(parseMode(id), id);
});

test('plan mode offers exactly the tools that change nothing', () => {
	const names = Object.values(core)
		.filter((value): value is ToolDefinition => typeof value === 'object' && value !== null && 'schema' in value)
		.map((tool) => tool.schema.function.name);
	assert.deepEqual(names.filter((name) => planRefusal(name) === null).sort(), [
		'ask_user', 'copy_path', 'diagnostics', 'find_path', 'grep', 'list_directory', 'read_file',
	]);
	assert.match(planRefusal('write_file')!, /write_file.*plan mode/i);
	assert.notEqual(planRefusal('some_future_tool'), null);
});
