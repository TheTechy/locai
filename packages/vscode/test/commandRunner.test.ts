import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { commandEnv, describeCommandResult, hasHiddenCharacters, OutputLog, runCommand } from '../src/commandRunner';

const posix = { skip: process.platform === 'win32' ? 'uses sh' : false };
const cwd = fs.realpathSync(os.tmpdir());

function run(command: string, options: Partial<Parameters<typeof runCommand>[1]> = {}) {
	return runCommand(command, { cwd, env: process.env, timeoutMs: 10_000, maxOutputChars: 8000, ...options });
}

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Killed processes take a moment to disappear. */
async function assertStops(pid: number): Promise<void> {
	assert.ok(pid > 1);
	for (let i = 0; i < 40 && isRunning(pid); i++) await new Promise((r) => setTimeout(r, 50));
	assert.equal(isRunning(pid), false, `process ${pid} is still running`);
}

test('returns the output, both streams, and the exit code', posix, async () => {
	const result = await run('echo out; echo err >&2; exit 3');
	assert.equal(result.ended, 'exited');
	assert.equal(result.exitCode, 3);
	assert.match(result.output, /out/);
	assert.match(result.output, /err/);
});

test('runs in the given folder', posix, async () => {
	assert.equal((await run('pwd')).output.trim(), cwd);
});

test('a command waiting for input gets none instead of hanging', posix, async () => {
	const result = await run('read answer; echo "got:$answer"');
	assert.equal(result.ended, 'exited');
	assert.match(result.output, /got:/);
});

test('the time limit stops the command and everything it started', posix, async () => {
	const result = await run('sleep 60 & echo $!; wait', { timeoutMs: 300 });
	assert.equal(result.ended, 'timeout');
	await assertStops(Number(result.output.trim()));
});

test('cancelling stops the command', posix, async () => {
	const controller = new AbortController();
	setTimeout(() => controller.abort(), 200);
	const result = await run('echo $$; sleep 60', { signal: controller.signal });
	assert.equal(result.ended, 'cancelled');
	await assertStops(Number(result.output.trim()));
});

test('a command cancelled before it starts never runs', posix, async () => {
	const file = path.join(fs.mkdtempSync(path.join(cwd, 'locai-run-')), 'ran');
	const result = await run(`touch '${file}'`, { signal: AbortSignal.abort() });
	assert.equal(result.ended, 'cancelled');
	assert.equal(fs.existsSync(file), false);
});

test('a command that ignores the polite request is stopped anyway', posix, async () => {
	const result = await run(`trap '' TERM; echo $$; while :; do sleep 0.1; done`, { timeoutMs: 300 });
	assert.equal(result.ended, 'timeout');
	await assertStops(Number(result.output.trim()));
});

test('background processes do not outlive the command or hold it up', posix, async () => {
	const started = Date.now();
	const holdingOutput = await run('sleep 60 & echo $!');
	const redirected = await run('sleep 60 >/dev/null 2>&1 & echo $!');
	assert.ok(Date.now() - started < 5000);
	assert.equal(holdingOutput.ended, 'exited');
	await assertStops(Number(holdingOutput.output.trim()));
	await assertStops(Number(redirected.output.trim()));
});

test('a command that cannot start is reported', async () => {
	const result = await run('echo hi', { cwd: path.join(cwd, 'locai-no-such-folder') });
	assert.equal(result.ended, 'failed');
	assert.match(describeCommandResult(result, 10_000), /could not be started/);
});

test('output is reported while the command runs', posix, async () => {
	const seen: string[] = [];
	await run('echo first; sleep 0.6; echo second', { onOutput: (text) => seen.push(text) });
	assert.equal(seen[0], 'first\n');
	assert.equal(seen.at(-1), 'first\nsecond\n');
});

test('endless output is cut without slowing the time limit', posix, async () => {
	const result = await run('yes', { timeoutMs: 500 });
	assert.equal(result.ended, 'timeout');
	assert.ok(result.output.length < 8200);
});

test('long output keeps its start and more of its end', () => {
	const log = new OutputLog(100);
	log.add('START' + 'x'.repeat(500));
	log.add('y'.repeat(500) + 'END');
	const text = log.text();
	assert.ok(text.startsWith('START'));
	assert.ok(text.endsWith('END'));
	assert.match(text, /\[\.\.\. 908 characters left out \.\.\.\]/);
	assert.ok(text.indexOf('[...') < text.length / 2);
});

test('output up to the limit is kept whole', () => {
	const log = new OutputLog(100);
	log.add('a'.repeat(60));
	log.add('b'.repeat(40));
	assert.equal(log.text(), 'a'.repeat(60) + 'b'.repeat(40));
});

test('colour codes and overwritten progress lines are removed', () => {
	const log = new OutputLog(1000);
	log.add('\u001b[31mred\u001b[0m\r\n10%\r50%\r100%\ndone');
	assert.equal(log.text(), 'red\n100%\ndone');
});

test('secrets are kept out of the environment; the rest is passed on', () => {
	const env = commandEnv({
		PATH: '/bin', HOME: '/home/me', PWD: '/x', SSH_AUTH_SOCK: '/s', KEYBOARD: 'uk',
		OPENAI_API_KEY: 'x', GITHUB_TOKEN: 'x', GH_PAT: 'x', AWS_SECRET_ACCESS_KEY: 'x', PGPASSWORD: 'x', npm_config__authToken: 'x',
		ELECTRON_RUN_AS_NODE: '1', VSCODE_IPC_HOOK: 'x', FORCE_COLOR: '1',
	});
	assert.deepEqual(Object.keys(env).sort(), ['HOME', 'KEYBOARD', 'NO_COLOR', 'PATH', 'PWD', 'SSH_AUTH_SOCK', 'TERM']);
});

test('characters that could disguise a command are detected', () => {
	for (const text of ['ls \u202e fdp', 'ls\u200b', 'ls\r', 'ls \u001b[2K', 'ls\u2028', 'a\u0000b']) {
		assert.equal(hasHiddenCharacters(text), true, JSON.stringify(text));
	}
	for (const text of ['npm test', 'echo "a\n\tb"', "echo 'héllo 日本 🥕'"]) {
		assert.equal(hasHiddenCharacters(text), false, JSON.stringify(text));
	}
});

test('the model is told how the command ended', () => {
	const result = { exitCode: null, output: '' } as const;
	assert.match(describeCommandResult({ ...result, ended: 'exited', exitCode: 1, output: 'boom\n' }, 1000), /^Exit code 1\.\n\nOutput:\nboom$/);
	assert.match(describeCommandResult({ ...result, ended: 'exited', exitCode: 0 }, 1000), /^Exit code 0\.\n\nNo output\.$/);
	assert.match(describeCommandResult({ ...result, ended: 'timeout' }, 120_000), /120 second/);
	assert.match(describeCommandResult({ ...result, ended: 'cancelled' }, 1000), /user stopped/i);
});
