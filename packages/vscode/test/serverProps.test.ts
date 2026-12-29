import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseServerProps } from '../src/serverProps';

test('reads the context size and whether images are accepted', () => {
	for (const vision of [true, false]) {
		assert.deepEqual(
			parseServerProps({ default_generation_settings: { n_ctx: 65536 }, modalities: { vision, audio: true } }),
			{ contextWindow: 65536, acceptsImages: vision }
		);
	}
});

test('what the server does not say is unknown, not "no"', () => {
	const unknown = { contextWindow: undefined, acceptsImages: undefined };
	for (const reply of [null, 'ok', {}, { default_generation_settings: { n_ctx: 0 }, modalities: {} }, { modalities: { vision: 'yes' } }]) {
		assert.deepEqual(parseServerProps(reply), unknown, JSON.stringify(reply));
	}
});
