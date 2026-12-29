import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocaiClient } from '../src/client';
import { DEFAULT_SYSTEM_PROMPT } from '../src/types';
import type { CoreEvent, ToolCall, ToolResult } from '../src/types';

/** SSE body in which the model requests two tool calls. */
const TWO_TOOL_CALLS_SSE =
	'data: ' +
	JSON.stringify({
		choices: [
			{
				delta: {
					tool_calls: [
						{ index: 0, id: 'call_1', function: { name: 'ask_user', arguments: '{}' } },
						{ index: 1, id: 'call_2', function: { name: 'write_file', arguments: '{}' } },
					],
				},
			},
		],
	}) +
	'\n\ndata: [DONE]\n\n';

test('cancelling while a tool waits for the user stops the tool loop', { timeout: 2000 }, async () => {
	let requests = 0;
	const fakeFetch = (async () => {
		requests++;
		return new Response(TWO_TOOL_CALLS_SSE, { status: 200 });
	}) as typeof fetch;

	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch });
	const events: CoreEvent['type'][] = [];
	client.on('*', (e) => events.push(e.type));

	const executed: string[] = [];
	let toolStarted!: () => void;
	const started = new Promise<void>((resolve) => (toolStarted = resolve));

	// Stands in for an approval card: settles only when the request is cancelled.
	client.setToolExecutor((call: ToolCall, signal: AbortSignal) => {
		executed.push(call.name);
		toolStarted();
		return new Promise<ToolResult>((resolve) => {
			signal.addEventListener('abort', () =>
				resolve({ callId: call.id, name: call.name, content: 'cancelled', isError: true })
			);
		});
	});

	const sending = client.send({ text: 'hi' });
	await started;
	client.cancel();
	await sending;

	assert.deepEqual(executed, ['ask_user'], 'remaining tool calls are not executed');
	assert.equal(requests, 1, 'no further request is sent to the model');
	assert.ok(events.includes('done'), 'done is emitted so the UI ends the stream');
	assert.ok(!events.includes('error'), 'a user cancel is not reported as an error');
});

test('tool calls run in order when not cancelled', { timeout: 2000 }, async () => {
	let requests = 0;
	const fakeFetch = (async () => {
		requests++;
		const body = requests === 1 ? TWO_TOOL_CALLS_SSE : 'data: [DONE]\n\n';
		return new Response(body, { status: 200 });
	}) as typeof fetch;

	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch });
	const executed: string[] = [];
	client.setToolExecutor(async (call) => {
		executed.push(call.name);
		return { callId: call.id, name: call.name, content: 'ok', isError: false };
	});

	await client.send({ text: 'hi' });

	assert.deepEqual(executed, ['ask_user', 'write_file']);
	assert.equal(requests, 2, 'results are sent back to the model');
});

// ---- history stays well-formed however a turn ends ------------------------

function sseEvent(delta: Record<string, unknown>): string {
	return 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n';
}

/** Response whose body streams `chunks`, then stays open until aborted. */
function hangingResponse(chunks: string[], signal: AbortSignal | null | undefined): Response {
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			signal?.addEventListener('abort', () => controller.error(new Error('Request aborted')));
		},
	});
	return new Response(body, { status: 200 });
}

/** Tool executor that settles only when the request is cancelled. */
function waitingExecutor(onStart: () => void) {
	return (call: ToolCall, signal: AbortSignal) => {
		onStart();
		return new Promise<ToolResult>((resolve) => {
			signal.addEventListener('abort', () =>
				resolve({ callId: call.id, name: call.name, content: 'declined', isError: true })
			);
		});
	};
}

/** Roles and tool-call links, for comparing histories at a glance. */
function shape(client: LocaiClient): string[] {
	return client.getHistory().map((m) => {
		if (m.toolCalls) return `assistant calls ${m.toolCalls.map((c) => c.id).join(',')}`;
		if (m.role === 'tool') return `tool ${m.toolCallId}: ${m.content}`;
		return `${m.role}: ${m.content}`;
	});
}

test('cancel mid-reply keeps the partial reply and ends without an error', { timeout: 2000 }, async () => {
	let streaming!: () => void;
	const started = new Promise<void>((resolve) => (streaming = resolve));
	const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
		streaming();
		return hangingResponse([sseEvent({ content: 'Partial ans' })], init?.signal);
	}) as typeof fetch;

	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch });
	const events: CoreEvent['type'][] = [];
	client.on('*', (e) => events.push(e.type));

	const sending = client.send({ text: 'question' });
	await started;
	await new Promise((resolve) => setTimeout(resolve, 10)); // let the first chunk arrive
	client.cancel();
	await sending;

	assert.deepEqual(shape(client), ['user: question', 'assistant: Partial ans']);
	assert.ok(events.includes('done'));
	assert.ok(!events.includes('error'));
});

test('a request that fails before any reply leaves no dangling user message', { timeout: 2000 }, async () => {
	const fakeFetch = (async () => new Response('boom', { status: 500 })) as typeof fetch;
	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch });
	const events: CoreEvent['type'][] = [];
	client.on('*', (e) => events.push(e.type));

	await client.send({ text: 'question' });

	assert.deepEqual(shape(client), []);
	assert.ok(events.includes('error'), 'the failure is still reported');
});

test('cancel during tool execution answers every tool call', { timeout: 2000 }, async () => {
	const fakeFetch = (async () => new Response(TWO_TOOL_CALLS_SSE, { status: 200 })) as typeof fetch;
	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch });
	let toolStarted!: () => void;
	const started = new Promise<void>((resolve) => (toolStarted = resolve));
	client.setToolExecutor(waitingExecutor(toolStarted));

	const sending = client.send({ text: 'question' });
	await started;
	client.cancel();
	await sending;

	assert.deepEqual(shape(client), [
		'user: question',
		'assistant calls call_1,call_2',
		'tool call_1: declined',
		'tool call_2: Not run: the request was cancelled.',
	]);
});

test('at the tool-call limit the model is asked for a final answer without tools', { timeout: 2000 }, async () => {
	const bodies: any[] = [];
	const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
		bodies.push(JSON.parse(init?.body as string));
		// The model keeps asking for tools until tools are switched off.
		const body = bodies.at(-1).tool_choice === 'none'
			? sseEvent({ content: 'Here is what I found.' }) + 'data: [DONE]\n\n'
			: TWO_TOOL_CALLS_SSE;
		return new Response(body, { status: 200 });
	}) as typeof fetch;
	const client = new LocaiClient({
		endpoint: 'http://localhost:8080',
		model: 'm',
		fetch: fakeFetch,
		maxToolIterations: 1,
	});
	client.setToolExecutor(async (call) => ({ callId: call.id, name: call.name, content: 'ok', isError: false }));
	const events: CoreEvent['type'][] = [];
	client.on('*', (e) => events.push(e.type));

	await client.send({ text: 'question' });

	assert.deepEqual(shape(client), [
		'user: question',
		'assistant calls call_1,call_2',
		'tool call_1: ok',
		'tool call_2: ok',
		'assistant calls call_1,call_2',
		'tool call_1: Not run: the tool-call limit was reached. Answer with what you have so far.',
		'tool call_2: Not run: the tool-call limit was reached. Answer with what you have so far.',
		'assistant: Here is what I found.',
	]);
	assert.equal(bodies.length, 3);
	assert.equal(bodies[2].tool_choice, 'none');
	assert.equal(bodies[0].tool_choice, undefined, 'earlier requests leave tool choice to the model');
	assert.ok(events.includes('done'));
	assert.ok(!events.includes('error'));
});

test('a server that ignores tool_choice none still ends with an error and valid history', { timeout: 2000 }, async () => {
	const fakeFetch = (async () => new Response(TWO_TOOL_CALLS_SSE, { status: 200 })) as typeof fetch;
	const client = new LocaiClient({
		endpoint: 'http://localhost:8080',
		model: 'm',
		fetch: fakeFetch,
		maxToolIterations: 1,
	});
	client.setToolExecutor(async (call) => ({ callId: call.id, name: call.name, content: 'ok', isError: false }));
	const errors: string[] = [];
	client.on('error', (e) => {
		if (e.type === 'error') errors.push(e.error.message);
	});

	await client.send({ text: 'question' });

	assert.equal(errors.length, 1);
	assert.match(errors[0], /Stopped after 1 tool-call iterations/);
	const answered = new Set(client.getHistory().filter((m) => m.role === 'tool').map((m) => m.toolCallId));
	for (const message of client.getHistory()) {
		for (const call of message.toolCalls ?? []) assert.ok(answered.has(call.id));
	}
	const calls = client.getHistory().flatMap((m) => m.toolCalls ?? []);
	const results = client.getHistory().filter((m) => m.role === 'tool');
	assert.equal(results.length, calls.length, 'every tool call has exactly one result');
});

test('a new send waits for the cancelled one before adding to history', { timeout: 2000 }, async () => {
	let requests = 0;
	const fakeFetch = (async () => {
		requests++;
		const body = requests === 1 ? TWO_TOOL_CALLS_SSE : sseEvent({ content: 'answer' }) + 'data: [DONE]\n\n';
		return new Response(body, { status: 200 });
	}) as typeof fetch;
	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch });
	let toolStarted!: () => void;
	const started = new Promise<void>((resolve) => (toolStarted = resolve));
	client.setToolExecutor(waitingExecutor(toolStarted));

	const first = client.send({ text: 'first' });
	await started;
	const second = client.send({ text: 'second' });
	await Promise.all([first, second]);

	assert.deepEqual(shape(client), [
		'user: first',
		'assistant calls call_1,call_2',
		'tool call_1: declined',
		'tool call_2: Not run: the request was cancelled.',
		'user: second',
		'assistant: answer',
	]);
});

test('clearing mid-reply stops the reply and leaves the history empty', { timeout: 2000 }, async () => {
	// Streams one token, then stays open until the request is aborted.
	const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode(sseEvent({ content: 'partial' })));
				init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
			},
		});
		return new Response(body, { status: 200 });
	}) as typeof fetch;
	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch });
	const events: string[] = [];
	client.on('*', (e) => events.push(e.type));
	const firstToken = new Promise<void>((resolve) => client.on('token', () => resolve()));

	const sending = client.send({ text: 'hi' });
	await firstToken;
	await client.clearHistory();
	events.push('cleared');
	await sending;

	assert.deepEqual(shape(client), []);
	assert.deepEqual(events, ['token', 'done', 'settled', 'cleared'], 'the reply has ended by the time clearing finishes');
});

test('a message sent while clearing starts the new conversation', { timeout: 2000 }, async () => {
	let requests = 0;
	const fakeFetch = (async () => {
		requests++;
		const body = requests === 1 ? TWO_TOOL_CALLS_SSE : sseEvent({ content: 'answer' }) + 'data: [DONE]\n\n';
		return new Response(body, { status: 200 });
	}) as typeof fetch;
	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch });
	let toolStarted!: () => void;
	const started = new Promise<void>((resolve) => (toolStarted = resolve));
	client.setToolExecutor(waitingExecutor(toolStarted));

	const first = client.send({ text: 'first' });
	await started;
	const clearing = client.clearHistory();
	const second = client.send({ text: 'second' });
	await Promise.all([first, clearing, second]);

	assert.deepEqual(shape(client), ['user: second', 'assistant: answer']);
});

test('text before and after tool calls streams as separate paragraphs', async () => {
	let requests = 0;
	const toolCall = sseEvent({ tool_calls: [{ index: 0, id: 'c', function: { name: 'grep', arguments: '{}' } }] });
	const bodies = [
		sseEvent({ content: 'Let me ' }) + sseEvent({ content: 'look.' }) + toolCall,
		toolCall, // says nothing, so adds no gap
		sseEvent({ content: 'Found ' }) + sseEvent({ content: 'it.' }),
	];
	const client = new LocaiClient({
		endpoint: 'http://localhost:8080',
		model: 'm',
		fetch: (async () => new Response(bodies[requests++] + 'data: [DONE]\n\n')) as typeof fetch,
	});
	client.setToolExecutor(async (call) => ({ callId: call.id, name: call.name, content: 'ok', isError: false }));
	let streamed = '';
	client.on('token', (e) => {
		if (e.type === 'token') streamed += e.token;
	});

	await client.send({ text: 'hi' });

	assert.equal(streamed, 'Let me look.\n\nFound it.');
	assert.equal(client.getHistory().at(-1)?.content, 'Found it.', 'the gap is for display only');
});

test('thinking before and after a tool call streams as separate paragraphs', async () => {
	const think = (...parts: string[]) => parts.map((part) => sseEvent({ reasoning_content: part })).join('');
	const bodies = [
		think('Look at ', 'the files.') + TWO_TOOL_CALLS_SSE,
		think('Now ', 'summarise.') + sseEvent({ content: 'Done.' }) + 'data: [DONE]\n\n',
		think('A new question.') + sseEvent({ content: 'Yes.' }) + 'data: [DONE]\n\n',
	];
	let requests = 0;
	const client = new LocaiClient({
		endpoint: 'http://localhost:8080',
		model: 'm',
		fetch: (async () => new Response(bodies[requests++])) as typeof fetch,
	});
	client.setToolExecutor(async (call) => ({ callId: call.id, name: call.name, content: 'ok', isError: false }));
	let thinking = '';
	client.on('reasoning', (e) => {
		if (e.type === 'reasoning') thinking += e.token;
	});

	await client.send({ text: 'hi' });
	assert.equal(thinking, 'Look at the files.\n\nNow summarise.');

	thinking = '';
	await client.send({ text: 'again' });
	assert.equal(thinking, 'A new question.', 'the next reply starts afresh');
});

// ---- settings changes --------------------------------------------------------

/** Fake fetch that records each request's URL and parsed body. */
function recordingFetch(): { fetch: typeof fetch; requests: Array<{ url: string; body: any }> } {
	const requests: Array<{ url: string; body: any }> = [];
	const fakeFetch = (async (url: unknown, init?: RequestInit) => {
		requests.push({ url: String(url), body: JSON.parse(init?.body as string) });
		return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', {
			status: 200,
		});
	}) as typeof fetch;
	return { fetch: fakeFetch, requests };
}

test('updated settings apply to the next request', async () => {
	const { fetch, requests } = recordingFetch();
	const client = new LocaiClient({
		endpoint: 'http://old-host:8080',
		model: 'old-model',
		temperature: 0.7,
		maxTokens: 100,
		fetch,
	});

	client.updateSettings({
		endpoint: 'http://new-host:9090',
		model: 'new-model',
		temperature: 0.2,
		maxTokens: 500,
		systemPrompt: 'custom prompt',
	});
	await client.send({ text: 'hi' });

	const [request] = requests;
	assert.equal(request.url, 'http://new-host:9090/v1/chat/completions');
	assert.equal(request.body.model, 'new-model');
	assert.equal(request.body.temperature, 0.2);
	assert.equal(request.body.max_tokens, 500);
	assert.deepEqual(request.body.messages[0], { role: 'system', content: 'custom prompt' });
});

test('with no model set, the request leaves the choice to the server', async () => {
	const { fetch, requests } = recordingFetch();
	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: '', fetch });

	await client.send({ text: 'hi' });

	assert.equal('model' in requests[0].body, false);
});

test('an unset system prompt restores the default', async () => {
	const { fetch, requests } = recordingFetch();
	const client = new LocaiClient({
		endpoint: 'http://localhost:8080',
		model: 'm',
		systemPrompt: 'custom prompt',
		fetch,
	});

	client.updateSettings({ endpoint: 'http://localhost:8080', model: 'm', systemPrompt: undefined });
	await client.send({ text: 'hi' });

	assert.equal(requests[0].body.messages[0].content, DEFAULT_SYSTEM_PROMPT);
});

test('project instructions are sent with the system prompt, and can be removed', async () => {
	const { fetch, requests } = recordingFetch();
	const settings = { endpoint: 'http://localhost:8080', model: 'm', systemPrompt: 'custom prompt' };
	const client = new LocaiClient({ ...settings, fetch });

	client.updateSettings({ ...settings, projectInstructions: { source: 'AGENTS.md', text: 'Use tabs.' } });
	await client.send({ text: 'hi' });
	const sent = requests[0].body.messages[0].content;
	assert.match(sent, /^custom prompt[^]*Use tabs\./);
	assert.equal(client.getSystemPrompt(), sent);

	client.updateSettings({ ...settings, planMode: true });
	assert.match(client.getSystemPrompt(), /plan mode is on/i);

	client.updateSettings(settings);
	await client.send({ text: 'again' });
	assert.equal(requests[1].body.messages[0].content, 'custom prompt');
});

test('updating settings keeps the conversation', async () => {
	const { fetch, requests } = recordingFetch();
	const client = new LocaiClient({ endpoint: 'http://old-host:8080', model: 'old-model', fetch });

	await client.send({ text: 'first' });
	client.updateSettings({ endpoint: 'http://new-host:9090', model: 'new-model' });
	await client.send({ text: 'second' });

	const sent = requests[1].body.messages.map((m: { role: string; content: string }) => `${m.role}: ${m.content}`);
	assert.deepEqual(sent.slice(1), ['user: first', 'assistant: ok', 'user: second']);
});

// ---- listener errors ------------------------------------------------------------

test('a throwing listener is reported and does not break the stream', async () => {
	const { fetch } = recordingFetch();
	const reported: unknown[] = [];
	const client = new LocaiClient({
		endpoint: 'http://localhost:8080',
		model: 'm',
		fetch,
		onListenerError: (err) => reported.push(err),
	});
	const tokens: string[] = [];
	client.on('token', () => {
		throw new Error('listener bug');
	});
	client.on('token', (e) => {
		if (e.type === 'token') tokens.push(e.token);
	});

	await client.send({ text: 'hi' });

	assert.deepEqual(tokens, ['ok'], 'other listeners still receive events');
	assert.equal(reported.length, 1);
	assert.match((reported[0] as Error).message, /listener bug/);
});

test('updateSettings changes the tool-call limit', { timeout: 2000 }, async () => {
	const bodies: any[] = [];
	const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
		bodies.push(JSON.parse(init?.body as string));
		const body = bodies.at(-1).tool_choice === 'none' ? sseEvent({ content: 'done' }) + 'data: [DONE]\n\n' : TWO_TOOL_CALLS_SSE;
		return new Response(body, { status: 200 });
	}) as typeof fetch;
	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch, maxToolIterations: 5 });
	client.setToolExecutor(async (call) => ({ callId: call.id, name: call.name, content: 'ok', isError: false }));

	client.updateSettings({ endpoint: 'http://localhost:8080', model: 'm', maxToolIterations: 2 });
	await client.send({ text: 'question' });

	// Two tool rounds, the request that hits the limit, then the final answer.
	assert.equal(bodies.length, 4);
	assert.equal(bodies[3].tool_choice, 'none');
});

test('done reports the token usage the server was asked for', async () => {
	let requestBody: Record<string, unknown> = {};
	const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		// Usage arrives in its own chunk, after the reply and with no choices.
		return new Response(
			'data: {"choices":[{"delta":{"content":"hi"}}],"usage":null}\n\n' +
				'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\n' +
				'data: [DONE]\n\n',
			{ status: 200 }
		);
	}) as typeof fetch;
	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch });
	const usages: unknown[] = [];
	client.on('done', (e) => {
		if (e.type === 'done') usages.push(e.usage);
	});

	await client.send({ text: 'hi' });

	assert.deepEqual(requestBody.stream_options, { include_usage: true });
	assert.deepEqual(usages, [{ promptTokens: 12, completionTokens: 3 }]);
});

// ---- a model that repeats a failed call ------------------------------------

/**
 * Runs one message against a model that makes the given calls, one per
 * request, then says "Finished.". Tools fail when `fails` says so.
 */
async function runCalls(
	calls: Array<[name: string, args: string]>,
	fails: (name: string, executed: string[]) => boolean
) {
	const bodies: Array<{ tool_choice?: string }> = [];
	const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body));
		bodies.push(body);
		const next = body.tool_choice === 'none' ? undefined : calls[bodies.length - 1];
		const delta = next
			? { tool_calls: [{ index: 0, id: `call_${bodies.length}`, function: { name: next[0], arguments: next[1] } }] }
			: { content: 'Finished.' };
		return new Response(sseEvent(delta) + 'data: [DONE]\n\n', { status: 200 });
	}) as typeof fetch;

	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch, maxToolIterations: 12 });
	const errors: string[] = [];
	client.on('error', (e) => e.type === 'error' && errors.push(e.error.message));
	const executed: string[] = [];
	client.setToolExecutor(async (call) => {
		const isError = fails(call.name, executed);
		executed.push(call.name);
		return { callId: call.id, name: call.name, content: isError ? 'failed' : 'ok', isError };
	});
	await client.send({ text: 'hi' });
	const results = client.getHistory().filter((m) => m.role === 'tool').map((m) => m.content);
	return { client, bodies, errors, executed, results };
}

test('a call that has just failed is not run again', { timeout: 2000 }, async () => {
	const { executed, results, bodies } = await runCalls(
		// The same arguments, spaced differently.
		[['move_path', '{"source":"a"}'], ['move_path', '{ "source": "a" }'], ['read_file', '{}']],
		(name) => name === 'move_path'
	);

	assert.deepEqual(executed, ['move_path', 'read_file']);
	assert.match(results[1], /^Not run: .*already failed/);
	assert.ok(bodies.every((b) => b.tool_choice === undefined), 'the model may still use other tools');
});

test('a model that keeps repeating a failed call is asked to answer without tools', { timeout: 2000 }, async () => {
	const { client, executed, bodies, errors, results } = await runCalls(
		Array.from({ length: 10 }, (): [string, string] => ['terminal', '{"command":"npm test"}']),
		() => true
	);

	assert.deepEqual(executed, ['terminal']);
	assert.equal(bodies.length, 4, 'the failed call, two repeats, then the final answer');
	assert.equal(bodies[3].tool_choice, 'none');
	assert.match(results[2], /tools are now switched off/, 'the model is told why it has to answer');
	assert.equal(client.getHistory().at(-1)?.content, 'Finished.');
	assert.deepEqual(errors, []);
});

test('a failed call may be tried again once another call has succeeded', { timeout: 2000 }, async () => {
	const { executed } = await runCalls(
		[['edit_file', '{}'], ['read_file', '{}'], ['edit_file', '{}']],
		(name, before) => name === 'edit_file' && !before.includes('read_file')
	);

	assert.deepEqual(executed, ['edit_file', 'read_file', 'edit_file']);
});

test('a failed call with different arguments is run', { timeout: 2000 }, async () => {
	const { executed } = await runCalls(
		[['grep', '{"pattern":"("}'], ['grep', '{"pattern":"a"}'], ['grep', '{"pattern":"b"}']],
		() => true
	);

	assert.deepEqual(executed, ['grep', 'grep', 'grep']);
});

test('a call that succeeded may be repeated', { timeout: 2000 }, async () => {
	const { executed } = await runCalls(
		[['terminal', '{}'], ['terminal', '{}'], ['terminal', '{}']],
		() => false
	);

	assert.deepEqual(executed, ['terminal', 'terminal', 'terminal']);
});

test('identical calls sent together do not count as ignoring the refusal', { timeout: 2000 }, async () => {
	const calls = [0, 1, 2].map((index) => ({ index, id: `call_${index}`, function: { name: 'grep', arguments: '{}' } }));
	const bodies: any[] = [];
	const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
		bodies.push(JSON.parse(String(init?.body)));
		const delta = bodies.length === 1 ? { tool_calls: calls } : { content: 'Finished.' };
		return new Response(sseEvent(delta) + 'data: [DONE]\n\n', { status: 200 });
	}) as typeof fetch;
	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch });
	let runs = 0;
	client.setToolExecutor(async (call) => {
		runs++;
		return { callId: call.id, name: call.name, content: 'failed', isError: true };
	});

	await client.send({ text: 'hi' });

	assert.equal(runs, 1);
	assert.equal(bodies[1].tool_choice, undefined, 'the model may still use tools');
});

// ---- replies the server didn't finish ---------------------------------------

/** Sends one message to a server replying with `bodies` in turn; tools always succeed. */
async function sendTo(bodies: Array<string | ReadableStream<Uint8Array>>) {
	let requests = 0;
	const fakeFetch = (async () => new Response(bodies[requests++], { status: 200 })) as typeof fetch;
	const client = new LocaiClient({ endpoint: 'http://localhost:8080', model: 'm', fetch: fakeFetch });
	const ran: string[] = [];
	client.setToolExecutor(async (call) => {
		ran.push(call.name);
		return { callId: call.id, name: call.name, content: 'ok', isError: false };
	});
	const errors: string[] = [];
	const done: Array<boolean | undefined> = [];
	client.on('*', (e) => {
		if (e.type === 'error') errors.push(e.error.message);
		if (e.type === 'done') done.push(e.cutOff);
	});
	await client.send({ text: 'question' });
	return { client, ran, errors, done, requests };
}

const finishedWith = (reason: string) =>
	'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: reason }] }) + '\n\n';

test('an error the server reports mid-reply is shown, not taken for the end', async () => {
	for (const error of [{ code: 500, message: 'out of memory' }, 'out of memory']) {
		const { client, errors, done } = await sendTo([
			sseEvent({ content: 'Partial ans' }) + `data: ${JSON.stringify({ error })}\n\ndata: [DONE]\n\n`,
		]);

		assert.equal(errors.length, 1);
		assert.match(errors[0], /out of memory/);
		assert.deepEqual(done, []);
		assert.deepEqual(shape(client), []);
	}
});

/** How Ollama reports a tool call from the model that it couldn't read. */
const UNREADABLE_CALL_SSE = `data: ${JSON.stringify({
	error: {
		message:
			'invalid arguments in call to tool "edit_file": invalid character \'o\' in literal false (expecting \'a\')\nrepair failed to produce valid JSON arguments',
	},
})}\n\n`;

test("a tool call the server couldn't read is asked for again, and the task goes on", async () => {
	const { client, ran, errors, done } = await sendTo([
		TWO_TOOL_CALLS_SSE,
		sseEvent({ reasoning: 'Fixing it.' }) + UNREADABLE_CALL_SSE,
		UNREADABLE_CALL_SSE,
		sseEvent({ content: 'Fixed.' }) + 'data: [DONE]\n\n',
	]);

	assert.deepEqual(errors, []);
	assert.equal(done.length, 1);
	assert.equal(ran.length, 2, 'tools that already ran are not run again');
	assert.deepEqual(shape(client).map((m) => String(m).split(/[ :(]/)[0]), ['user', 'assistant', 'tool', 'tool', 'assistant']);
});

test('a model that keeps writing unreadable tool calls is given up on, with the reason', async () => {
	const { errors, done, requests } = await sendTo(Array(10).fill(UNREADABLE_CALL_SSE));

	assert.equal(requests, 3);
	assert.equal(errors.length, 1);
	assert.match(errors[0], /3 times in a row.*invalid arguments in call to tool "edit_file"/s);
	assert.deepEqual(done, []);
});

test('an empty error field is not an error', async () => {
	const { errors, done } = await sendTo([
		'data: ' + JSON.stringify({ choices: [{ delta: { content: 'hi' } }], error: null }) + '\n\ndata: [DONE]\n\n',
	]);
	assert.deepEqual(errors, []);
	assert.equal(done.length, 1);
});

test('a reply that stops without being finished is an error, and its tool calls are not run', async () => {
	for (const body of [sseEvent({ content: 'Partial ans' }), TWO_TOOL_CALLS_SSE.replace('data: [DONE]\n\n', ''), '']) {
		const { ran, errors, done } = await sendTo([body]);

		assert.equal(errors.length, 1);
		assert.match(errors[0], /before finishing its reply/);
		assert.deepEqual(done, []);
		assert.deepEqual(ran, []);
	}
});

test('a connection lost mid-reply says so, with the reason', async () => {
	let sent = false;
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (sent) return controller.error(new Error('read ECONNRESET'));
			sent = true;
			controller.enqueue(new TextEncoder().encode(sseEvent({ content: 'Partial ans' })));
		},
	});

	const { errors, done } = await sendTo([body]);

	assert.equal(errors.length, 1);
	assert.match(errors[0], /connection to the server was lost.*ECONNRESET/);
	assert.deepEqual(done, []);
});

test('a finish reason ends a reply, for servers that do not send [DONE]', async () => {
	const { client, errors, done } = await sendTo([sseEvent({ content: 'Answer' }) + finishedWith('stop')]);
	assert.deepEqual(errors, []);
	assert.deepEqual(done, [false]);
	assert.deepEqual(shape(client), ['user: question', 'assistant: Answer']);
});

test('tool calls from a reply that ran out of tokens are not run', async () => {
	// Their arguments may be incomplete: half a file, or half a command.
	const { client, ran, errors, done } = await sendTo([
		sseEvent({ content: 'Writing it' }) +
			TWO_TOOL_CALLS_SSE.replace('data: [DONE]\n\n', finishedWith('length') + 'data: [DONE]\n\n'),
	]);
	assert.deepEqual(ran, []);
	assert.deepEqual(errors, []);
	assert.deepEqual(done, [true]);
	assert.deepEqual(shape(client), ['user: question', 'assistant: Writing it']);
});
