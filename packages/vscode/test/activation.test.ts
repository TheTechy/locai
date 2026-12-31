import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

test('locai loads with VS Code, so its status bar button is there from the start', () => {
	const manifest = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8'));
	assert.ok(manifest.activationEvents.includes('onStartupFinished'));
	// A chat left open is restored before startup finishes, so it needs its own event.
	assert.ok(manifest.activationEvents.includes('onWebviewPanel:locai.chat'));
});
