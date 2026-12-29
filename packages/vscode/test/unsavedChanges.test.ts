import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findUnsaved, unsavedReason } from '../src/unsavedChanges';

function workspace(): { root: string; basket: string } {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locai-unsaved-'));
	fs.mkdirSync(path.join(root, 'src'));
	const basket = path.join(root, 'src', 'basket.js');
	fs.writeFileSync(basket, 'saved');
	fs.writeFileSync(path.join(root, 'src', 'other.js'), 'saved');
	return { root, basket };
}

test('finds the unsaved version of a file, and only of that file', () => {
	const { root, basket } = workspace();
	const files = [{ path: basket, text: 'typed' }];

	assert.equal(findUnsaved(files, basket)?.text, 'typed');
	assert.equal(findUnsaved(files, path.join(root, 'src', 'other.js')), undefined);
	assert.equal(findUnsaved([], basket), undefined);
});

test('a file with unsaved changes must not be changed, and the model is told what to do', () => {
	const { root, basket } = workspace();
	const reason = unsavedReason([{ path: basket, text: 'typed' }], basket) ?? '';

	assert.match(reason, /basket\.js/);
	assert.match(reason, /Ask the user to save/);
	assert.equal(unsavedReason([{ path: basket }], path.join(root, 'src', 'other.js')), null);
	assert.equal(unsavedReason([], basket), null);
});

test('nor must a folder with such a file inside it, but a similar name is fine', () => {
	const { root, basket } = workspace();
	fs.mkdirSync(path.join(root, 'sr'));

	assert.match(unsavedReason([{ path: basket }], path.join(root, 'src')) ?? '', /basket\.js/);
	assert.equal(unsavedReason([{ path: basket }], path.join(root, 'sr')), null);
});

test('a file deleted while it was open still counts', () => {
	const { basket } = workspace();
	fs.unlinkSync(basket);
	assert.notEqual(unsavedReason([{ path: basket, text: 'typed' }], basket), null);
});

// Creating symlinks needs special rights on Windows.
test('a link to the file counts as the file', { skip: process.platform === 'win32' }, () => {
	const { root, basket } = workspace();
	const link = path.join(root, 'link.js');
	fs.symlinkSync(basket, link);
	assert.equal(findUnsaved([{ path: basket, text: 'typed' }], link)?.text, 'typed');
});

test('so does a different case, where the disk ignores case', (t) => {
	const { root, basket } = workspace();
	const upper = path.join(root, 'SRC', 'BASKET.js');
	if (!fs.existsSync(upper)) return t.skip('this disk tells upper and lower case apart');
	assert.equal(findUnsaved([{ path: basket, text: 'typed' }], upper)?.text, 'typed');
});
