import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writeFileIfUnchanged } from '../src/fileWrites';

function tempDir(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'locai-test-'));
}

test('creates a new file when it still does not exist', async () => {
	const target = path.join(tempDir(), 'new.txt');

	const outcome = await writeFileIfUnchanged(target, null, 'hello');

	assert.equal(outcome, 'written');
	assert.equal(fs.readFileSync(target, 'utf8'), 'hello');
});

test('creates missing parent directories for a new file', async () => {
	const target = path.join(tempDir(), 'a', 'b', 'new.txt');

	const outcome = await writeFileIfUnchanged(target, null, 'hello');

	assert.equal(outcome, 'written');
	assert.equal(fs.readFileSync(target, 'utf8'), 'hello');
});

test('overwrites an existing file whose content is unchanged', async () => {
	const target = path.join(tempDir(), 'existing.txt');
	fs.writeFileSync(target, 'old');

	const outcome = await writeFileIfUnchanged(target, 'old', 'new');

	assert.equal(outcome, 'written');
	assert.equal(fs.readFileSync(target, 'utf8'), 'new');
});

test('overwrites an existing empty file', async () => {
	const target = path.join(tempDir(), 'empty.txt');
	fs.writeFileSync(target, '');

	const outcome = await writeFileIfUnchanged(target, '', 'new');

	assert.equal(outcome, 'written');
	assert.equal(fs.readFileSync(target, 'utf8'), 'new');
});

test('refuses when an existing file changed during review', async () => {
	const target = path.join(tempDir(), 'existing.txt');
	fs.writeFileSync(target, 'edited by someone else');

	const outcome = await writeFileIfUnchanged(target, 'old', 'new');

	assert.equal(outcome, 'changed');
	assert.equal(fs.readFileSync(target, 'utf8'), 'edited by someone else');
});

test('refuses when a new file appeared during review', async () => {
	const target = path.join(tempDir(), 'new.txt');
	fs.writeFileSync(target, 'created by someone else');

	const outcome = await writeFileIfUnchanged(target, null, 'hello');

	assert.equal(outcome, 'changed');
	assert.equal(fs.readFileSync(target, 'utf8'), 'created by someone else');
});

test('refuses when an existing file was deleted during review', async () => {
	const target = path.join(tempDir(), 'gone.txt');

	const outcome = await writeFileIfUnchanged(target, 'old', 'new');

	assert.equal(outcome, 'changed');
	assert.equal(fs.existsSync(target), false);
});
