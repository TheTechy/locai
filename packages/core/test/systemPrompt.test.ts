import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSystemPrompt } from '../src/systemPrompt';

test('without project instructions the prompt is unchanged', () => {
	assert.equal(buildSystemPrompt('base'), 'base');
	assert.equal(buildSystemPrompt('base', { source: 'AGENTS.md', text: ' \n ' }), 'base');
});

test('project instructions follow the prompt, named by their source', () => {
	const prompt = buildSystemPrompt('base', { source: 'AGENTS.md', text: '\nUse tabs.\n' });
	assert.ok(prompt.startsWith('base\n\n'));
	assert.match(prompt, /AGENTS\.md/);
	assert.match(prompt, /<project_instructions>\nUse tabs\.\n<\/project_instructions>$/);
});

test('plan mode is explained last, and only when it is on', () => {
	const project = { source: 'AGENTS.md', text: 'Use tabs.' };
	const normal = buildSystemPrompt('base', project);
	assert.equal(buildSystemPrompt('base', project, false), normal);
	assert.doesNotMatch(normal, /plan mode/i);
	const planning = buildSystemPrompt('base', project, true);
	assert.ok(planning.startsWith(normal + '\n\n'));
	assert.match(planning.slice(normal.length), /plan mode is on/i);
	assert.match(buildSystemPrompt('base', undefined, true), /^base\n\nPlan mode is on/);
});
