import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeUserContent, formatToolArguments, ToolCallAccumulator } from '../src/types';

// ---- ToolCallAccumulator --------------------------------------------------------

test('assembles a call whose arguments arrive in fragments', () => {
	const acc = new ToolCallAccumulator();
	acc.add({ index: 0, id: 'call_1', name: 'read_file', arguments: '{"pa' });
	acc.add({ index: 0, arguments: 'th":"a.ts"}' });

	assert.deepEqual(acc.getCalls(), [{ id: 'call_1', name: 'read_file', arguments: '{"path":"a.ts"}' }]);
});

test('keeps parallel calls apart by index, even when interleaved', () => {
	const acc = new ToolCallAccumulator();
	acc.add({ index: 0, id: 'call_1', name: 'read_file', arguments: '{"path":' });
	acc.add({ index: 1, id: 'call_2', name: 'grep', arguments: '{"pattern":' });
	acc.add({ index: 0, arguments: '"a.ts"}' });
	acc.add({ index: 1, arguments: '"foo"}' });

	assert.deepEqual(acc.getCalls(), [
		{ id: 'call_1', name: 'read_file', arguments: '{"path":"a.ts"}' },
		{ id: 'call_2', name: 'grep', arguments: '{"pattern":"foo"}' },
	]);
});

test('matches by id when the server sends no index', () => {
	const acc = new ToolCallAccumulator();
	acc.add({ id: 'call_1', name: 'read_file', arguments: '{' });
	acc.add({ id: 'call_2', name: 'grep', arguments: '{' });
	acc.add({ id: 'call_1', arguments: '}' });

	assert.deepEqual(acc.getCalls(), [
		{ id: 'call_1', name: 'read_file', arguments: '{}' },
		{ id: 'call_2', name: 'grep', arguments: '{' },
	]);
});

test('appends to the latest call when a delta has neither index nor id', () => {
	const acc = new ToolCallAccumulator();
	acc.add({ id: 'call_1', name: 'read_file', arguments: '{' });
	acc.add({ arguments: '}' });

	assert.deepEqual(acc.getCalls(), [{ id: 'call_1', name: 'read_file', arguments: '{}' }]);
});

test('returns copies, so callers cannot change its state', () => {
	const acc = new ToolCallAccumulator();
	const snapshot = acc.add({ index: 0, id: 'call_1', name: 'read_file', arguments: '{}' });
	snapshot.arguments = 'changed';
	acc.getCalls()[0].name = 'changed';

	assert.deepEqual(acc.getCalls(), [{ id: 'call_1', name: 'read_file', arguments: '{}' }]);
});

// ---- composeUserContent / formatToolArguments ------------------------------------

test('a turn without attachments is just the text', () => {
	assert.equal(composeUserContent('hello'), 'hello');
	assert.equal(composeUserContent('hello', []), 'hello');
});

test('attachments are appended with labelled delimiters', () => {
	const content = composeUserContent('review these', [
		{ kind: 'file', name: 'a.ts', content: 'const a = 1;' },
		{ kind: 'selection', content: 'picked text' },
	]);

	assert.ok(content.startsWith('review these'));
	assert.match(content, /--- Attachment \(file: a\.ts\) ---\nconst a = 1;\n--- End attachment ---/);
	assert.match(content, /--- Attachment \(selection\) ---\npicked text\n--- End attachment ---/);
	assert.ok(content.indexOf('a.ts') < content.indexOf('picked text'), 'attachments keep their order');
});

test('formatToolArguments pretty-prints JSON and leaves anything else alone', () => {
	assert.equal(formatToolArguments('{"path":"a.ts"}'), '{\n  "path": "a.ts"\n}');
	assert.equal(formatToolArguments('{"path":'), '{"path":');
});
