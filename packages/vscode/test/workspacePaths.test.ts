import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveInsideRoot } from '../src/workspacePaths';

/**
 * A workspace folder plus a sibling "outside" folder holding a secret.
 * os.tmpdir() is itself behind a symlink on macOS (/var -> /private/var),
 * which also checks that the root is compared by its real path.
 */
function setup(): { root: string; outside: string } {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'locai-paths-'));
	const root = path.join(base, 'workspace');
	const outside = path.join(base, 'outside');
	fs.mkdirSync(path.join(root, 'src'), { recursive: true });
	fs.mkdirSync(outside);
	fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'a');
	fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
	return { root, outside };
}

test('allows an existing file inside the workspace', () => {
	const { root } = setup();
	assert.equal(resolveInsideRoot(root, 'src/a.ts'), path.join(root, 'src', 'a.ts'));
});

test('allows the workspace root itself', () => {
	const { root } = setup();
	assert.equal(resolveInsideRoot(root, '.'), root);
});

test('allows a new file in a new folder inside the workspace', () => {
	const { root } = setup();
	assert.equal(resolveInsideRoot(root, 'new/dir/b.ts'), path.join(root, 'new', 'dir', 'b.ts'));
});

test('allows a symlink that stays inside the workspace', () => {
	const { root } = setup();
	fs.symlinkSync(path.join(root, 'src'), path.join(root, 'alias'));
	assert.equal(resolveInsideRoot(root, 'alias/a.ts'), path.join(root, 'alias', 'a.ts'));
});

test('refuses ../ escapes', () => {
	const { root } = setup();
	assert.equal(resolveInsideRoot(root, '../outside/secret.txt'), null);
});

test('refuses absolute paths outside the workspace', () => {
	const { root, outside } = setup();
	assert.equal(resolveInsideRoot(root, path.join(outside, 'secret.txt')), null);
});

test('refuses a sibling folder that shares the root as a prefix', () => {
	const { root } = setup();
	fs.mkdirSync(root + '-other');
	assert.equal(resolveInsideRoot(root, '../workspace-other'), null);
});

test('refuses reading through a symlinked folder that points outside', () => {
	const { root, outside } = setup();
	fs.symlinkSync(outside, path.join(root, 'link'));
	assert.equal(resolveInsideRoot(root, 'link/secret.txt'), null);
});

test('refuses creating a file through a symlinked folder that points outside', () => {
	const { root, outside } = setup();
	fs.symlinkSync(outside, path.join(root, 'link'));
	assert.equal(resolveInsideRoot(root, 'link/new/file.txt'), null);
});

test('refuses a symlinked file that points outside', () => {
	const { root, outside } = setup();
	fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'secret-link'));
	assert.equal(resolveInsideRoot(root, 'secret-link'), null);
});

test('refuses a dangling symlink, since writing through it would create its target', () => {
	const { root, outside } = setup();
	fs.symlinkSync(path.join(outside, 'not-yet.txt'), path.join(root, 'dangling'));
	assert.equal(resolveInsideRoot(root, 'dangling'), null);
});
