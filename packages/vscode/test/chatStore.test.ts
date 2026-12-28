import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import { ChatStore, SavedChat } from '../src/chatStore';

async function makeStore(t: TestContext) {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'locai-chats-'));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	// Doesn't exist yet, as on a project's first use.
	const dir = path.join(root, 'chats');
	const unreadable: string[] = [];
	return { store: new ChatStore(dir, (file) => unreadable.push(file)), dir, unreadable };
}

function chat(id: string, updatedAt: number, extra: Partial<SavedChat> = {}): SavedChat {
	return {
		id,
		title: `Chat ${id}`,
		updatedAt,
		conversation: { history: [{ role: 'user', content: id }], compacted: [] },
		bookmarks: [],
		...extra,
	};
}

test('a project without chats has an empty list', async (t) => {
	const { store } = await makeStore(t);
	assert.deepEqual(await store.list(), []);
	assert.equal(await store.load('a'), null);
});

test('a saved chat loads as it was', async (t) => {
	const { store } = await makeStore(t);
	const saved = chat('a', 1, { contextUsed: 1200 });
	await store.save(saved);
	assert.deepEqual(await store.load('a'), saved);
});

test('the list is most recent first, and renaming keeps the order', async (t) => {
	const { store } = await makeStore(t);
	await store.save(chat('old', 1));
	await store.save(chat('new', 3));
	await store.save(chat('mid', 2));
	await store.rename('old', 'Renamed');
	assert.deepEqual(await store.list(), [
		{ id: 'new', title: 'Chat new', updatedAt: 3, bookmarks: [] },
		{ id: 'mid', title: 'Chat mid', updatedAt: 2, bookmarks: [] },
		{ id: 'old', title: 'Renamed', updatedAt: 1, bookmarks: [] },
	]);
});

test('operations take effect in the order they were asked for', async (t) => {
	const { store } = await makeStore(t);
	void store.save(chat('a', 1));
	void store.save(chat('b', 2));
	void store.remove('a');
	await store.idle();
	assert.deepEqual((await store.list()).map((c) => c.id), ['b']);
});

test('a damaged file is reported and skipped, and the rest still list', async (t) => {
	const { store, dir, unreadable } = await makeStore(t);
	await store.save(chat('good', 1));
	await fs.writeFile(path.join(dir, 'cut.json'), '{"title":"x"');
	await fs.writeFile(path.join(dir, 'odd.json'), '{"title":"x","updatedAt":1,"conversation":{}}');
	assert.deepEqual((await store.list()).map((c) => c.id), ['good']);
	assert.deepEqual(unreadable.sort(), ['cut.json', 'odd.json']);
});

test('ids that could reach outside the folder are refused, and the store carries on', async (t) => {
	const { store, dir } = await makeStore(t);
	await store.save(chat('a', 1));
	const outside = path.join(dir, '..', 'outside.json');
	await fs.writeFile(outside, 'keep');
	await assert.rejects(store.remove('../outside'), /Invalid chat id/);
	assert.equal(await fs.readFile(outside, 'utf8'), 'keep');
	assert.equal((await store.list()).length, 1);
});

test('bookmarks stay with the chat when it is saved again or renamed', async (t) => {
	const { store } = await makeStore(t);
	const mark = (id: string, start: number) => ({ id, item: 0, start, quote: 'q', text: 'q', createdAt: 1 });
	await store.save(chat('a', 1));
	await store.addBookmark('a', mark('b1', 0));
	assert.equal((await store.addBookmark('a', mark('b2', 5))).length, 2);

	await store.save(chat('a', 2));
	await store.rename('a', 'New');
	assert.deepEqual((await store.list())[0].bookmarks.map((b) => b.id), ['b1', 'b2']);

	assert.deepEqual((await store.removeBookmark('a', 'b1')).map((b) => b.id), ['b2']);
	await assert.rejects(store.addBookmark('missing', mark('b3', 0)), /not been saved/);
});

test('chats saved before bookmarks existed still load', async (t) => {
	const { store, dir } = await makeStore(t);
	await store.save(chat('a', 1));
	const { bookmarks, ...old } = JSON.parse(await fs.readFile(path.join(dir, 'a.json'), 'utf8'));
	await fs.writeFile(path.join(dir, 'a.json'), JSON.stringify(old));
	assert.deepEqual((await store.load('a'))?.bookmarks, []);
});

test('prompts come from every chat as typed, the most recently used chat last', async (t) => {
	const { store } = await makeStore(t);
	await store.save(
		chat('new', 2, {
			conversation: {
				compacted: [{ role: 'user', content: 'before compacting' }],
				history: [
					{ role: 'assistant', content: 'a reply' },
					{ role: 'user', content: 'typed, plus a file', source: { text: 'typed', attachmentNames: ['a.txt'] } },
				],
			},
		})
	);
	await store.save(chat('old', 1));
	assert.deepEqual(await store.prompts(), ['old', 'before compacting', 'typed']);

	await store.remove('new');
	assert.deepEqual(await store.prompts(), ['old']);
});
