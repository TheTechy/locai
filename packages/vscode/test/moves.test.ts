import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { moveWithApproval } from '../src/moves';

function tempDir(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'locai-move-'));
}

/** A file to move, and where to move it, with the labels the model used. */
function setup(): { source: string; destination: string; labels: { source: string; destination: string } } {
	const root = tempDir();
	const source = path.join(root, 'old.txt');
	fs.writeFileSync(source, 'content');
	return {
		source,
		destination: path.join(root, 'new.txt'),
		labels: { source: 'old.txt', destination: 'new.txt' },
	};
}

const neverAsked = async (): Promise<boolean> => {
	throw new Error('approval should not be requested');
};

test('asks for approval, showing both paths, before moving anything', async () => {
	const { source, destination, labels } = setup();
	let preview = '';

	await moveWithApproval(source, destination, labels, async (shown) => {
		preview = shown;
		assert.ok(fs.existsSync(source), 'source is untouched while the user reviews');
		assert.ok(!fs.existsSync(destination));
		return true;
	});

	assert.match(preview, /rename from old\.txt/);
	assert.match(preview, /rename to new\.txt/);
});

test('moves the file once approved', async () => {
	const { source, destination, labels } = setup();

	const outcome = await moveWithApproval(source, destination, labels, async () => true);

	assert.deepEqual(outcome, { ok: true, message: 'Moved old.txt to new.txt.' });
	assert.ok(!fs.existsSync(source));
	assert.equal(fs.readFileSync(destination, 'utf8'), 'content');
});

test('moves nothing when the user declines', async () => {
	const { source, destination, labels } = setup();

	const outcome = await moveWithApproval(source, destination, labels, async () => false);

	assert.equal(outcome.ok, false);
	assert.match(outcome.message, /declined/);
	assert.ok(fs.existsSync(source));
	assert.ok(!fs.existsSync(destination));
});

test('moves a folder with its contents and says so in the preview', async () => {
	const root = tempDir();
	fs.mkdirSync(path.join(root, 'src'));
	fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'a');
	let preview = '';

	const outcome = await moveWithApproval(
		path.join(root, 'src'),
		path.join(root, 'lib'),
		{ source: 'src', destination: 'lib' },
		async (shown) => {
			preview = shown;
			return true;
		}
	);

	assert.equal(outcome.ok, true);
	assert.match(preview, /folder/);
	assert.equal(fs.readFileSync(path.join(root, 'lib', 'a.ts'), 'utf8'), 'a');
});

test('refuses without asking when the destination already exists', async () => {
	const { source, destination, labels } = setup();
	fs.writeFileSync(destination, 'existing');

	const outcome = await moveWithApproval(source, destination, labels, neverAsked);

	assert.equal(outcome.ok, false);
	assert.match(outcome.message, /already exists/);
	assert.equal(fs.readFileSync(destination, 'utf8'), 'existing');
});

test('refuses without asking when the source does not exist', async () => {
	const { source, destination, labels } = setup();
	fs.rmSync(source);

	const outcome = await moveWithApproval(source, destination, labels, neverAsked);

	assert.equal(outcome.ok, false);
});

test('does not overwrite a destination created during review', async () => {
	const { source, destination, labels } = setup();

	const outcome = await moveWithApproval(source, destination, labels, async () => {
		fs.writeFileSync(destination, 'created meanwhile');
		return true;
	});

	assert.equal(outcome.ok, false);
	assert.match(outcome.message, /while you were reviewing/);
	assert.equal(fs.readFileSync(destination, 'utf8'), 'created meanwhile');
	assert.ok(fs.existsSync(source));
});

test('reports a source removed during review', async () => {
	const { source, destination, labels } = setup();

	const outcome = await moveWithApproval(source, destination, labels, async () => {
		fs.rmSync(source);
		return true;
	});

	assert.equal(outcome.ok, false);
	assert.match(outcome.message, /while you were reviewing/);
	assert.ok(!fs.existsSync(destination));
});

test('a source that must stay put is refused without asking', async () => {
	const { source, destination, labels } = setup();

	const outcome = await moveWithApproval(source, destination, labels, neverAsked, () => 'unsaved changes');

	assert.deepEqual(outcome, { ok: false, message: 'unsaved changes' });
	assert.ok(fs.existsSync(source));
});

test('so is one that must stay put by the time the user approves', async () => {
	const { source, destination, labels } = setup();
	let typed = false;
	const approve = async () => (typed = true);

	const outcome = await moveWithApproval(source, destination, labels, approve, () => (typed ? 'unsaved changes' : null));

	assert.deepEqual(outcome, { ok: false, message: 'unsaved changes' });
	assert.ok(fs.existsSync(source));
});
