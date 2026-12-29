import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGlobMatcher } from '../src/glob';

function matching(pattern: string, paths: string[]): string[] {
	const matches = createGlobMatcher(pattern);
	return paths.filter((p) => matches(p));
}

const PATHS = ['a.ts', 'a.tsx', 'b.js', 'src/a.ts', 'src/deep/b.ts', 'src/readme.md', 'test/a.test.ts'];

test('**/ matches any depth, including none', () => {
	assert.deepEqual(matching('**/*.ts', PATHS), ['a.ts', 'src/a.ts', 'src/deep/b.ts', 'test/a.test.ts']);
});

test('* stays within one folder', () => {
	assert.deepEqual(matching('*.ts', PATHS), ['a.ts']);
	assert.deepEqual(matching('src/*.ts', PATHS), ['src/a.ts']);
});

test('a trailing ** matches everything under a folder', () => {
	assert.deepEqual(matching('src/**', PATHS), ['src/a.ts', 'src/deep/b.ts', 'src/readme.md']);
});

test('? matches exactly one character', () => {
	assert.deepEqual(matching('?.ts', ['a.ts', 'ab.ts', '.ts']), ['a.ts']);
});

test('character classes match one of their characters', () => {
	assert.deepEqual(matching('[ab].*', ['a.ts', 'b.js', 'c.ts']), ['a.ts', 'b.js']);
});

test('regex characters in the pattern are literal', () => {
	assert.deepEqual(matching('*.ts', ['aXts']), []);
	assert.deepEqual(matching('a+b(1).ts', ['a+b(1).ts', 'aab1.ts']), ['a+b(1).ts']);
});

test('matches whole paths only', () => {
	assert.deepEqual(matching('a.ts', ['a.ts', 'src/a.ts', 'a.ts.bak']), ['a.ts']);
});

test('accepts Windows-style separators', () => {
	assert.deepEqual(matching('src\\*.ts', ['src\\a.ts', 'src/b.ts']), ['src\\a.ts', 'src/b.ts']);
});

// ---- braces and negated classes -------------------------------------------------

test('{a,b} matches either alternative', () => {
	assert.deepEqual(matching('**/*.{ts,tsx}', PATHS), ['a.ts', 'a.tsx', 'src/a.ts', 'src/deep/b.ts', 'test/a.test.ts']);
});

test('alternatives can be folders and contain wildcards', () => {
	assert.deepEqual(matching('{src,test}/**/*.ts', PATHS), ['src/a.ts', 'src/deep/b.ts', 'test/a.test.ts']);
	assert.deepEqual(matching('{*.js,src/*.md}', PATHS), ['b.js', 'src/readme.md']);
});

test('braces can nest', () => {
	assert.deepEqual(matching('*.{ts,{js,mjs}}', ['a.ts', 'b.js', 'c.mjs', 'd.cjs']), ['a.ts', 'b.js', 'c.mjs']);
});

test('an empty alternative matches nothing extra', () => {
	assert.deepEqual(matching('a.ts{,.bak}', ['a.ts', 'a.ts.bak', 'a.tsx']), ['a.ts', 'a.ts.bak']);
});

test('an unmatched brace and a comma outside braces are literal', () => {
	assert.deepEqual(matching('a{b', ['a{b', 'ab']), ['a{b']);
	assert.deepEqual(matching('a,b.txt', ['a,b.txt', 'a.txt']), ['a,b.txt']);
	assert.deepEqual(matching('a}b', ['a}b']), ['a}b']);
});

test('[!x] matches any one character except x, but never a folder separator', () => {
	assert.deepEqual(matching('[!a].ts', ['a.ts', 'b.ts', 'c.ts']), ['b.ts', 'c.ts']);
	assert.deepEqual(matching('src[!x]a.ts', ['src/a.ts', 'srcya.ts']), ['srcya.ts']);
});

test('a pattern with many stars is still quick on a long name', () => {
	const name = 'a'.repeat(200);
	const started = performance.now();
	for (const pattern of ['*a'.repeat(20) + 'b', '**a'.repeat(20) + 'b', '{*,*a}'.repeat(20) + 'b', '**/'.repeat(20) + 'b']) {
		assert.deepEqual(matching(pattern, [name, `${name}/${name}`, `${name}b`]).includes(name), false);
	}
	assert.ok(performance.now() - started < 1000);
});
