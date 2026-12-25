import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeConnection } from '../src/connectionReport';

const URL = 'http://192.168.1.10:8001/v1/models';

test('connected, and the configured model is loaded', () => {
	assert.deepEqual(describeConnection({ ok: true, url: URL, models: ['Qwen4-35B-A3B'] }, 'Qwen4-35B-A3B'), {
		ok: true,
		message: 'locai is connected to 192.168.1.10:8001, model Qwen4-35B-A3B.',
	});
});

test('connected, but the configured model is not the loaded one: suggest it', () => {
	assert.deepEqual(describeConnection({ ok: true, url: URL, models: ['Llama-4-8B'] }, 'Qwen4-35B-A3B'), {
		ok: true,
		message:
			'locai is connected to 192.168.1.10:8001. The server has Llama-4-8B loaded, but locai.model is "Qwen4-35B-A3B".',
		suggestedModel: 'Llama-4-8B',
	});
});

test('connected with no model configured: suggest the loaded one', () => {
	const report = describeConnection({ ok: true, url: URL, models: ['Llama-4-8B', 'Other'] }, '');
	assert.equal(report.suggestedModel, 'Llama-4-8B');
	assert.match(report.message, /Llama-4-8B, Other/);
	assert.match(report.message, /locai\.model is not set/);
});

test('connected, but the server lists no models', () => {
	assert.deepEqual(describeConnection({ ok: true, url: URL, models: [] }, 'Qwen4-35B-A3B'), {
		ok: true,
		message: 'locai is connected to 192.168.1.10:8001, but the server lists no models.',
	});
});

test('not connected: says where and why', () => {
	assert.deepEqual(describeConnection({ ok: false, url: URL, error: 'connect ECONNREFUSED 192.168.1.10:8001' }, 'm'), {
		ok: false,
		message: 'locai could not connect to 192.168.1.10:8001: connect ECONNREFUSED 192.168.1.10:8001',
	});
});

test('not connected to something that is not a URL: shows it as typed', () => {
	const report = describeConnection({ ok: false, url: '192.168.1.10:8001', error: 'not a valid URL' }, 'm');
	assert.equal(report.message, 'locai could not connect to 192.168.1.10:8001: not a valid URL');
});
