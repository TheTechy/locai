import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findFiles } from '../src/findFiles';

/** A folder holding these empty files; returns its path. */
function workspace(...files: string[]): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locai-find-'));
	for (const rel of files) {
		fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
		fs.writeFileSync(path.join(root, rel), '');
	}
	return root;
}

const numbered = (count: number, ending: string) => Array.from({ length: count }, (_, i) => `f${i}${ending}`);

test('finds matching files at any depth, sorted, without noisy folders', async () => {
	const root = workspace('src/b.ts', 'a.ts', 'a.md', 'node_modules/x/c.ts', '.git/d.ts');
	assert.deepEqual(await findFiles(root, '**/*.ts', 10), {
		matches: ['a.ts', path.join('src', 'b.ts')],
		capped: false,
		skippedUnreadable: 0,
	});
});

test('is only capped if there are more matches, however many files there are', async () => {
	const root = workspace(...numbered(20, '.md'), ...numbered(5, '.ts'));
	const found = async (max: number) => {
		const { matches, capped } = await findFiles(root, '*.ts', max);
		return [matches.length, capped];
	};
	assert.deepEqual(await found(10), [5, false]);
	assert.deepEqual(await found(5), [5, false]);
	assert.deepEqual(await found(4), [4, true]);
});

// chmod 000 has no effect for root or on Windows.
const canTestPermissions = process.platform !== 'win32' && process.getuid?.() !== 0;

test('an unreadable folder is skipped and counted', { skip: !canTestPermissions }, async () => {
	const root = workspace('a.ts', 'locked/b.ts');
	fs.chmodSync(path.join(root, 'locked'), 0);
	try {
		assert.deepEqual(await findFiles(root, '**/*.ts', 10), { matches: ['a.ts'], capped: false, skippedUnreadable: 1 });
	} finally {
		fs.chmodSync(path.join(root, 'locked'), 0o755);
	}
});

test('a missing root is an error, not an empty result', async () => {
	await assert.rejects(findFiles(path.join(os.tmpdir(), 'locai-not-here'), '*', 10), /ENOENT/);
});
