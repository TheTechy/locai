import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextUsedAfter, cutOffNotice, formatContextUsage } from '../src/contextUsage';

test('shows used and total tokens', () => {
	assert.equal(formatContextUsage(4100, 32768), '4.1K / 32.8K');
	assert.equal(formatContextUsage(0, 32768), '0 / 32.8K');
	assert.equal(formatContextUsage(950, 128000), '950 / 128K');
	assert.equal(formatContextUsage(1500000, 2000000), '1.5M / 2M');
});

test('unknown usage is shown as a dash, not as zero', () => {
	assert.equal(formatContextUsage(undefined, 32768), '– / 32.8K');
});

test('without a known total only the usage is shown', () => {
	assert.equal(formatContextUsage(4100, 0), '4.1K tokens');
	assert.equal(formatContextUsage(0, 0), '');
	assert.equal(formatContextUsage(undefined, 0), '');
});

test('usage counts the prompt and the reply', () => {
	assert.equal(contextUsedAfter({ promptTokens: 1000, completionTokens: 200 }, 0), 1200);
	assert.equal(contextUsedAfter({ promptTokens: 1000 }, 0), 1000);
});

test('a reply without usage keeps the last figure, but never claims zero', () => {
	assert.equal(contextUsedAfter(undefined, 1200), 1200);
	assert.equal(contextUsedAfter({}, 1200), 1200);
	assert.equal(contextUsedAfter(undefined, 0), undefined);
});

test('a reply that was cut short says why, and what to do', () => {
	assert.match(cutOffNotice(500), /cut short.*locai\.maxTokens.*500/);
	assert.match(cutOffNotice(0), /cut short.*context.*\/compact/);
	assert.doesNotMatch(cutOffNotice(0), /maxTokens/);
});
