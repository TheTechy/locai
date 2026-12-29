import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeConnection, modelNameProblem } from '../src/connectionReport';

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
			'locai is connected to 192.168.1.10:8001. The server has Llama-4-8B, but locai.model is "Qwen4-35B-A3B".',
		suggestedModels: ['Llama-4-8B'],
	});
});

test('connected with no model configured: suggest what the server has', () => {
	const report = describeConnection({ ok: true, url: URL, models: ['Llama-4-8B', 'Other'] }, '');
	assert.deepEqual(report.suggestedModels, ['Llama-4-8B', 'Other']);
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

test("Ollama's :latest is the same model as the bare name", () => {
	const report = describeConnection({ ok: true, url: URL, models: ['gemma4:e4b', 'gemma4-local:latest'] }, 'gemma4-local');
	assert.equal(report.suggestedModels, undefined);
	assert.match(report.message, /model gemma4-local\.$/);
	assert.ok(describeConnection({ ok: true, url: URL, models: ['gemma4:e4b'] }, 'gemma4').suggestedModels);
});

test('a reply refused over the model name says so plainly', () => {
	// Ollama 0.40's own words.
	const missing = 'LLM endpoint returned 400: {"error":{"message":"model is required","type":"invalid_request_error"}}';
	const unknown = 'LLM endpoint returned 404: {"error":{"message":"model \'nope\' not found","type":"not_found_error"}}';
	assert.match(modelNameProblem(missing, '') ?? '', /needs a model name/);
	assert.match(modelNameProblem(unknown, 'nope') ?? '', /doesn't have a model called "nope"/);
});

test('other failures are left as they are', () => {
	for (const message of [
		'LLM endpoint returned 400: {"error":{"message":"the request exceeds the available context size of this model"}}',
		'LLM endpoint returned 404: 404 page not found',
		'LLM endpoint returned 500: model runner has unexpectedly stopped',
		'Could not reach the LLM endpoint at http://host: ECONNREFUSED',
	]) {
		assert.equal(modelNameProblem(message, ''), null, message);
	}
});
