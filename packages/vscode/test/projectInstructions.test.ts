import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { DEFAULT_SYSTEM_PROMPT } from '@locai/core';
import { INSTRUCTIONS_MAX_CHARS, readProjectInstructions } from '../src/projectInstructions';

let base: string;
let root: string;

beforeEach(() => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), 'locai-instructions-'));
	root = path.join(base, 'project');
	fs.mkdirSync(root);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const write = (text: string) => fs.writeFileSync(path.join(root, 'AGENTS.md'), text);

test('reads AGENTS.md from the project root', async () => {
	write('Use tabs.');
	assert.deepEqual(await readProjectInstructions(root), {
		instructions: { source: 'AGENTS.md', text: 'Use tabs.' },
	});
});

test('a project without AGENTS.md has none, and that is not a problem', async () => {
	assert.deepEqual(await readProjectInstructions(root), {});
});

test('an empty AGENTS.md counts as none', async () => {
	write('\n  \n');
	assert.deepEqual(await readProjectInstructions(root), {});
});

test('a very long file is cut, telling both the model and the user', async () => {
	write('x'.repeat(INSTRUCTIONS_MAX_CHARS + 1));
	const { instructions, problem } = await readProjectInstructions(root);
	assert.ok(instructions!.text.startsWith('x'.repeat(INSTRUCTIONS_MAX_CHARS) + '\n'));
	assert.match(instructions!.text, /cut off here/);
	assert.match(problem!, /too long/);
});

test('a link leading outside the project is refused', async () => {
	fs.writeFileSync(path.join(base, 'secret.md'), 'secret');
	fs.symlinkSync(path.join(base, 'secret.md'), path.join(root, 'AGENTS.md'));
	const { instructions, problem } = await readProjectInstructions(root);
	assert.equal(instructions, undefined);
	assert.match(problem!, /outside the project/);
});

test('an unreadable AGENTS.md is reported', async () => {
	fs.mkdirSync(path.join(root, 'AGENTS.md'));
	const { instructions, problem } = await readProjectInstructions(root);
	assert.equal(instructions, undefined);
	assert.match(problem!, /could not be read/);
});

test('the prompt shown in Settings is the one core uses by default', () => {
	const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8'));
	const setting = manifest.contributes.configuration.properties['locai.systemPrompt'];
	assert.equal(setting.default, DEFAULT_SYSTEM_PROMPT);
});
