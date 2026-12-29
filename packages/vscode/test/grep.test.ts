import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { compileGrepPattern, findMatchingLines, searchFiles, searchInWorker } from '../src/grep';

function lineNumbers(content: string, pattern: string): number[] {
	return findMatchingLines(content, compileGrepPattern(pattern)).map((m) => m.lineNumber);
}

test('finds matches on consecutive lines', () => {
	assert.deepEqual(lineNumbers('xxxxxxxxxx foo\nfoo\nfoo', 'foo'), [1, 2, 3]);
});

test('finds every matching line across the whole content', () => {
	const content = ['import a', 'const b', 'import c', 'import d'].join('\n');
	assert.deepEqual(lineNumbers(content, '^import'), [1, 3, 4]);
});

test('gives the same results when reused on another file', () => {
	const regex = compileGrepPattern('foo');
	findMatchingLines('a foo', regex);
	assert.deepEqual(
		findMatchingLines('foo\nbar', regex).map((m) => m.lineNumber),
		[1]
	);
});

test('returns the matching line text', () => {
	assert.deepEqual(findMatchingLines('one\n  two\nthree', compileGrepPattern('two')), [
		{ lineNumber: 2, text: '  two' },
	]);
});

test('returns no matches when nothing matches', () => {
	assert.deepEqual(lineNumbers('alpha\nbeta', 'gamma'), []);
});

test('a pattern ending in $ matches in a file with Windows line endings', () => {
	assert.deepEqual(lineNumbers('const a = 1;\r\nconst b = 2;\r\n', ';$'), [1, 2]);
});

test('returned lines from a Windows-style file carry no carriage return', () => {
	assert.deepEqual(findMatchingLines('one\r\ntwo\r\n', compileGrepPattern('two')), [
		{ lineNumber: 2, text: 'two' },
	]);
});

test('files mixing line endings keep correct line numbers', () => {
	assert.deepEqual(lineNumbers('a\nfoo\r\nb\nfoo', '^foo$'), [2, 4]);
});

test('rejects an invalid pattern', () => {
	assert.throws(() => compileGrepPattern('('), SyntaxError);
});

// ---- searching a folder -------------------------------------------------------

const LIMITS = { maxMatches: 200, maxFileBytes: 1024 * 1024, maxLineChars: 300, maxTotalChars: 20_000 };

/** Creates files under a fresh temp folder; returns its path. */
function workspace(files: Record<string, string | Buffer>): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locai-grep-'));
	for (const [rel, content] of Object.entries(files)) {
		const full = path.join(root, rel);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, content);
	}
	return root;
}

// chmod 000 has no effect for root or on Windows, so permission tests can't run there.
const canTestPermissions = process.platform !== 'win32' && process.getuid?.() !== 0;

test('finds matches across files with workspace-relative paths', async () => {
	const root = workspace({ 'a.txt': 'foo\nbar', 'src/b.ts': 'x\nfoo here' });

	const result = await searchFiles(root, root, compileGrepPattern('foo'), LIMITS);

	assert.deepEqual(result.matches.sort(), ['a.txt:1: foo', path.join('src', 'b.ts') + ':2: foo here']);
});

test('skips noisy folders such as node_modules', async () => {
	const root = workspace({ 'a.txt': 'foo', 'node_modules/x/index.js': 'foo' });

	const result = await searchFiles(root, root, compileGrepPattern('foo'), LIMITS);

	assert.deepEqual(result.matches, ['a.txt:1: foo']);
});

test('counts binary and oversized files as skipped', async () => {
	const root = workspace({
		'a.txt': 'foo',
		'image.bin': Buffer.from([0, 1, 2, 102, 111, 111]),
		'big.txt': 'foo'.repeat(100),
	});

	const result = await searchFiles(root, root, compileGrepPattern('foo'), { ...LIMITS, maxFileBytes: 50 });

	assert.deepEqual(result.matches, ['a.txt:1: foo']);
	assert.equal(result.skippedBinary, 1);
	assert.equal(result.skippedLarge, 1);
});

test('stops at the match limit', async () => {
	const root = workspace({ 'a.txt': 'foo\nfoo\nfoo\nfoo' });

	const result = await searchFiles(root, root, compileGrepPattern('foo'), { ...LIMITS, maxMatches: 2 });

	assert.equal(result.matches.length, 2);
	assert.equal(result.capped, true);
});

test('a long line is cut to the part around the match', async () => {
	const root = workspace({ 'min.js': 'a'.repeat(400_000) + 'needle' + 'b'.repeat(400_000) });

	const result = await searchFiles(root, root, compileGrepPattern('needle'), LIMITS);

	const [match] = result.matches;
	assert.match(match, /^min\.js:1: …a+needleb+…$/);
	assert.ok(match.length <= 'min.js:1: '.length + 300 + 2, `${match.length} characters`);
	assert.equal(result.shortened, 1);
});

test('a long line matching at its start or end is only marked where it was cut', async () => {
	const root = workspace({ 'a.txt': 'needle' + 'b'.repeat(1000), 'b.txt': 'a'.repeat(1000) + 'needle' });

	const result = await searchFiles(root, root, compileGrepPattern('needle'), LIMITS);

	const [first, last] = result.matches.sort();
	assert.match(first, /^a\.txt:1: needleb+…$/);
	assert.match(last, /^b\.txt:1: …a+needle$/);
});

test('a match longer than the line limit is cut too', async () => {
	const root = workspace({ 'a.txt': 'a'.repeat(5000) });

	const result = await searchFiles(root, root, compileGrepPattern('a+'), LIMITS);

	assert.equal(result.matches[0], `a.txt:1: ${'a'.repeat(300)}…`);
});

test('cutting a line never leaves half an emoji', async () => {
	// Half of one is invalid text, which a server may refuse to read.
	for (const offset of ['', 'x']) {
		const root = workspace({ 'a.txt': offset + '🎉'.repeat(500) + 'needle' + '🎉'.repeat(500) });

		const result = await searchFiles(root, root, compileGrepPattern('needle'), LIMITS);

		assert.doesNotMatch(result.matches[0], /\p{Surrogate}/u);
	}
});

test('lines within the limit are returned whole', async () => {
	const line = 'foo'.padEnd(300, '.');
	const root = workspace({ 'a.txt': line });

	const result = await searchFiles(root, root, compileGrepPattern('foo'), LIMITS);

	assert.deepEqual(result.matches, [`a.txt:1: ${line}`]);
	assert.equal(result.shortened, 0);
	assert.equal(result.capped, false);
});

test('stops at the total length limit, keeping whole matches', async () => {
	const root = workspace({ 'a.txt': 'foo\n'.repeat(100) });

	const result = await searchFiles(root, root, compileGrepPattern('foo'), { ...LIMITS, maxTotalChars: 60 });

	assert.deepEqual(result.matches, ['a.txt:1: foo', 'a.txt:2: foo', 'a.txt:3: foo', 'a.txt:4: foo']);
	assert.equal(result.capped, true);
});

test('searches a single file target', async () => {
	const root = workspace({ 'a.txt': 'foo', 'b.txt': 'foo' });

	const result = await searchFiles(root, path.join(root, 'b.txt'), compileGrepPattern('foo'), LIMITS);

	assert.deepEqual(result.matches, ['b.txt:1: foo']);
});

test('a symlink to a folder is skipped without failing the search', async () => {
	const root = workspace({ 'a.txt': 'foo', 'real/b.txt': 'foo' });
	fs.symlinkSync(path.join(root, 'real'), path.join(root, 'linked'));

	const result = await searchFiles(root, root, compileGrepPattern('foo'), LIMITS);

	assert.deepEqual(result.matches.sort(), ['a.txt:1: foo', path.join('real', 'b.txt') + ':1: foo']);
});

test('an unreadable folder is skipped and counted', { skip: !canTestPermissions }, async () => {
	const root = workspace({ 'a.txt': 'foo', 'locked/b.txt': 'foo' });
	fs.chmodSync(path.join(root, 'locked'), 0o000);
	try {
		const result = await searchFiles(root, root, compileGrepPattern('foo'), LIMITS);

		assert.deepEqual(result.matches, ['a.txt:1: foo']);
		assert.equal(result.skippedUnreadable, 1);
	} finally {
		fs.chmodSync(path.join(root, 'locked'), 0o755);
	}
});

test('an unreadable file is skipped and counted', { skip: !canTestPermissions }, async () => {
	const root = workspace({ 'a.txt': 'foo', 'secret.txt': 'foo' });
	fs.chmodSync(path.join(root, 'secret.txt'), 0o000);

	const result = await searchFiles(root, root, compileGrepPattern('foo'), LIMITS);

	assert.deepEqual(result.matches, ['a.txt:1: foo']);
	assert.equal(result.skippedUnreadable, 1);
});

test('a missing target fails', async () => {
	const root = workspace({});

	await assert.rejects(searchFiles(root, path.join(root, 'missing'), compileGrepPattern('foo'), LIMITS));
});

test('a symlinked file pointing outside the workspace is not searched', async () => {
	const root = workspace({ 'a.txt': 'foo' });
	const outside = workspace({ 'secret.txt': 'foo secret' });
	fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'secret-link'));

	const result = await searchFiles(root, root, compileGrepPattern('foo'), LIMITS);

	assert.deepEqual(result.matches, ['a.txt:1: foo']);
});

test('a symlinked file inside the workspace is still searched', async () => {
	const root = workspace({ 'a.txt': 'foo' });
	fs.symlinkSync(path.join(root, 'a.txt'), path.join(root, 'alias.txt'));

	const result = await searchFiles(root, root, compileGrepPattern('foo'), LIMITS);

	assert.deepEqual(result.matches.sort(), ['a.txt:1: foo', 'alias.txt:1: foo']);
});

// ---- searching off the main thread -------------------------------------------

test('searchInWorker returns the same results as searchFiles', { timeout: 5000 }, async () => {
	const root = workspace({ 'a.txt': 'foo\nbar', 'src/b.ts': 'x\nfoo here', 'image.bin': Buffer.from([0, 1]) });

	const result = await searchInWorker(root, root, 'foo', LIMITS, 5000);

	assert.deepEqual(result, await searchFiles(root, root, compileGrepPattern('foo'), LIMITS));
});

test('searchInWorker gives up on a catastrophically slow pattern without blocking', { timeout: 5000 }, async () => {
	// (a+)+$ backtracks exponentially on a run of a's that doesn't end the line:
	// about 2^40 steps here, far beyond any timeout.
	const root = workspace({ 'slow.txt': 'a'.repeat(40) + '!' });

	let ticks = 0;
	const ticker = setInterval(() => ticks++, 20);
	try {
		await assert.rejects(searchInWorker(root, root, '(a+)+$', LIMITS, 300), /timed out/);
	} finally {
		clearInterval(ticker);
	}
	assert.ok(ticks >= 5, `main thread kept running during the search (ticks: ${ticks})`);
});

test('searchInWorker reports search errors', { timeout: 5000 }, async () => {
	const root = workspace({});

	await assert.rejects(searchInWorker(root, path.join(root, 'missing'), 'foo', LIMITS, 5000), /ENOENT/);
});

test('searches what the editor shows for a file with unsaved changes', async () => {
	const root = workspace({ 'a.txt': 'old foo', 'b.txt': 'foo' });
	const unsaved = [{ path: path.join(root, 'a.txt'), text: 'typed\nnew foo' }, { path: path.join(root, 'b.txt') }];

	const result = await searchInWorker(root, root, 'foo', LIMITS, 5000, unsaved);

	assert.deepEqual(result.matches.sort(), ['a.txt:2: new foo', 'b.txt:1: foo']);
});
