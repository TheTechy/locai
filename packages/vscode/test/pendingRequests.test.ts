import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PendingRequests } from '../src/pendingRequests';

test('wait resolves with the value it is settled with', async () => {
	const pending = new PendingRequests<boolean>(false);
	const waiting = pending.wait('call_1');

	pending.settle('call_1', true);

	assert.equal(await waiting, true);
});

test('cancel resolves with the fallback value', async () => {
	const pending = new PendingRequests<boolean>(false);
	const waiting = pending.wait('call_1');

	pending.cancel('call_1');

	assert.equal(await waiting, false);
});

test('a response after cancel is ignored', async () => {
	const pending = new PendingRequests<boolean>(false);
	const waiting = pending.wait('call_1');

	pending.cancel('call_1');
	pending.settle('call_1', true);

	assert.equal(await waiting, false);
});

test('cancel only affects the given id', async () => {
	const pending = new PendingRequests<string>('');
	const first = pending.wait('call_1');
	const second = pending.wait('call_2');

	pending.cancel('call_1');
	pending.settle('call_2', 'yes');

	assert.equal(await first, '');
	assert.equal(await second, 'yes');
});

test('cancelAll resolves every pending request with the fallback', async () => {
	const pending = new PendingRequests<string>('');
	const first = pending.wait('call_1');
	const second = pending.wait('call_2');

	pending.cancelAll();

	assert.deepEqual(await Promise.all([first, second]), ['', '']);
});

test('settling or cancelling an unknown id does nothing', () => {
	const pending = new PendingRequests<boolean>(false);
	pending.settle('missing', true);
	pending.cancel('missing');
});
