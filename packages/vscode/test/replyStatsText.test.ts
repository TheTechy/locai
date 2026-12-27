import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatReplyStats } from '../src/replyStatsText';

test('shows tokens, time and speed', () => {
	assert.deepEqual(formatReplyStats({ tokens: 100, ms: 5512, tokensPerSecond: 18.02 }), {
		tokens: '100 tokens',
		time: '5.5s',
		speed: '18.0 t/s',
	});
	assert.equal(formatReplyStats({ tokens: 1, ms: 100 }).tokens, '1 token');
	assert.equal(formatReplyStats({ tokens: 12345, ms: 100 }).tokens, '12,345 tokens');
});

test('times of a minute or more are in minutes and seconds', () => {
	const time = (ms: number) => formatReplyStats({ tokens: 1, ms }).time;
	assert.equal(time(59_940), '59.9s');
	assert.equal(time(59_960), '1m 0s');
	assert.equal(time(102_000), '1m 42s');
	assert.equal(time(119_600), '2m 0s');
});

test('an unknown speed is left out', () => {
	assert.ok(!('speed' in formatReplyStats({ tokens: 5, ms: 100 })));
});
