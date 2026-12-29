import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

test('a project cannot choose the server or turn on tools', () => {
	// VS Code ignores a "machine" setting in a project's .vscode/settings.json.
	// Without it, opening someone's project could send chats to their server.
	const manifest = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8'));
	const settings = manifest.contributes.configuration.properties;
	for (const name of ['locai.endpoint', 'locai.tools']) {
		assert.equal(settings[name].scope, 'machine', name);
	}
});
