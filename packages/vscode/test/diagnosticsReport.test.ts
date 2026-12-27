import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DIAGNOSTICS_MAX_ENTRIES } from '@locai/core';
import { diagnosticsReport } from '../src/diagnosticsReport';

test('problems are listed one per line', () => {
	assert.equal(diagnosticsReport(['error a.ts:1:1: x', 'warning b.ts:2:1: y']), 'error a.ts:1:1: x\nwarning b.ts:2:1: y');
});

test('no problems is not reported as proof that there are none', () => {
	const report = diagnosticsReport([]);
	assert.match(report, /^No problems reported/);
	assert.match(report, /may not have checked/);
	assert.match(report, /type-check or tests/);
});

test('a long list is cut short, and says so', () => {
	const entries = (count: number) => Array.from({ length: count }, (_, i) => `error a.ts:${i + 1}:1: x`);
	const report = diagnosticsReport(entries(DIAGNOSTICS_MAX_ENTRIES + 1)).split('\n');
	assert.equal(report.length, DIAGNOSTICS_MAX_ENTRIES + 1);
	assert.match(report[report.length - 1], /capped/);
	assert.doesNotMatch(diagnosticsReport(entries(DIAGNOSTICS_MAX_ENTRIES)), /capped/);
});
