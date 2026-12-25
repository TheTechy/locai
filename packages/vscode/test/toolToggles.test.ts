import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import * as core from '@locai/core';
import type { ToolDefinition } from '@locai/core';
import { disabledToolMessage, isToolEnabled } from '../src/toolToggles';

test('a tool set to false is disabled', () => {
	assert.equal(isToolEnabled({ write_file: false }, 'write_file'), false);
});

test('a tool set to true is enabled', () => {
	assert.equal(isToolEnabled({ write_file: true }, 'write_file'), true);
});

test('a tool missing from the setting is enabled', () => {
	assert.equal(isToolEnabled({ write_file: false }, 'read_file'), true);
});

test('a missing or malformed setting enables every tool', () => {
	for (const setting of [undefined, null, 'off', 0, [], ['write_file']]) {
		assert.equal(isToolEnabled(setting, 'write_file'), true, `setting ${JSON.stringify(setting)}`);
	}
});

test('only an exact false disables a tool', () => {
	for (const value of [0, '', 'false', null]) {
		assert.equal(isToolEnabled({ write_file: value }, 'write_file'), true, `value ${JSON.stringify(value)}`);
	}
});

test('the terminal is off unless it is exactly true', () => {
	assert.equal(isToolEnabled({ terminal: true }, 'terminal'), true);
	for (const setting of [undefined, null, 'on', [], {}, { terminal: false }, { terminal: 'true' }, { terminal: 1 }]) {
		assert.equal(isToolEnabled(setting, 'terminal'), false, `setting ${JSON.stringify(setting)}`);
	}
});

test('the disabled message names the tool and the setting', () => {
	const message = disabledToolMessage('delete_path');
	assert.match(message, /delete_path/);
	assert.match(message, /locai\.tools/);
});

test('locai.tools in package.json lists exactly the tools core defines', () => {
	// The setting's checkboxes are written out by hand; this catches a tool
	// added to or renamed in core without a matching checkbox.
	const manifest = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8'));
	const setting = manifest.contributes.configuration.properties['locai.tools'];
	const coreNames = Object.values(core)
		.filter((value): value is ToolDefinition => typeof value === 'object' && value !== null && 'schema' in value)
		.map((tool) => tool.schema.function.name)
		.sort();
	assert.deepEqual(Object.keys(setting.properties).sort(), coreNames);
	assert.deepEqual(Object.keys(setting.default).sort(), coreNames);
});
