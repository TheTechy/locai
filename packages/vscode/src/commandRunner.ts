/**
 * Runs a shell command for the terminal tool: bounded in time and output, and
 * leaving nothing running behind it. No vscode import, so it can be tested
 * outside the IDE.
 */

import { ChildProcess, spawn } from 'child_process';

/** How long a command has to stop when asked, before it is forced to. */
const KILL_GRACE_MS = 2000;
/** How long to wait for the last output once the command itself has ended. */
const CLOSE_GRACE_MS = 500;
/** At most one onOutput call per this interval. */
const OUTPUT_INTERVAL_MS = 200;

export interface RunOptions {
	cwd: string;
	env: NodeJS.ProcessEnv;
	timeoutMs: number;
	maxOutputChars: number;
	/** Stops the command when aborted. */
	signal?: AbortSignal;
	/** Called with all the output so far, cut to maxOutputChars. */
	onOutput?: (output: string) => void;
}

export interface CommandResult {
	/** 'failed' = it could not be started. */
	ended: 'exited' | 'timeout' | 'cancelled' | 'failed';
	/** Null if the command was stopped or never ran. */
	exitCode: number | null;
	/** What it printed, or why it could not be started. */
	output: string;
}

export function runCommand(command: string, options: RunOptions): Promise<CommandResult> {
	const { cwd, env, timeoutMs, signal, onOutput } = options;
	const log = new OutputLog(options.maxOutputChars);
	if (signal?.aborted) return Promise.resolve({ ended: 'cancelled', exitCode: null, output: '' });

	return new Promise((resolve) => {
		const child = spawn(command, {
			cwd,
			env,
			shell: true,
			// No input: a command that asks a question fails instead of hanging.
			stdio: ['ignore', 'pipe', 'pipe'],
			// Its own process group, so everything it starts can be stopped too.
			detached: process.platform !== 'win32',
			windowsHide: true,
		});

		let ended: CommandResult['ended'] = 'exited';
		let finished = false;
		const timers: NodeJS.Timeout[] = [];
		let outputTimer: NodeJS.Timeout | undefined;

		const reportOutput = () => {
			outputTimer = undefined;
			onOutput?.(log.text());
		};
		const finish = (result: CommandResult) => {
			if (finished) return;
			finished = true;
			for (const timer of timers) clearTimeout(timer);
			signal?.removeEventListener('abort', onAbort);
			if (outputTimer) {
				clearTimeout(outputTimer);
				reportOutput();
			}
			resolve(result);
		};
		const stop = (reason: 'timeout' | 'cancelled') => {
			if (ended !== 'exited') return;
			ended = reason;
			killAll(child, 'SIGTERM');
			timers.push(setTimeout(() => killAll(child, 'SIGKILL'), KILL_GRACE_MS));
		};
		const onAbort = () => stop('cancelled');

		signal?.addEventListener('abort', onAbort, { once: true });
		timers.push(setTimeout(() => stop('timeout'), timeoutMs));

		for (const stream of [child.stdout, child.stderr]) {
			stream.setEncoding('utf8');
			stream.on('data', (text: string) => {
				if (finished) return;
				log.add(text);
				if (onOutput) outputTimer ??= setTimeout(reportOutput, OUTPUT_INTERVAL_MS);
			});
		}

		child.on('error', (err) => {
			// Also raised when a kill fails, which isn't a failure to start.
			if (child.pid === undefined) finish({ ended: 'failed', exitCode: null, output: err.message });
		});
		const finishExited = (code: number | null) => {
			// Anything it left in the background would run on unseen.
			killAll(child, 'SIGKILL');
			finish({ ended, exitCode: ended === 'exited' ? code : null, output: log.text() });
		};
		// 'close' waits for the output to end, which a background process can hold up.
		child.on('exit', (code) => timers.push(setTimeout(() => finishExited(code), CLOSE_GRACE_MS)));
		child.on('close', (code) => {
			if (child.pid !== undefined) finishExited(code);
		});
	});
}

/** Signals the command and every process it started. */
function killAll(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
	if (child.pid === undefined) return;
	if (process.platform === 'win32') {
		if (child.exitCode === null) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
		return;
	}
	try {
		process.kill(-child.pid, signal);
	} catch {
		// The whole group has already ended.
	}
}

/** Output kept to a limit: the start, and three times as much of the end, where errors usually are. */
export class OutputLog {
	private readonly headLimit: number;
	private readonly tailLimit: number;
	private head = '';
	private tail = '';
	private total = 0;

	constructor(maxChars: number) {
		this.headLimit = Math.floor(maxChars / 4);
		this.tailLimit = maxChars - this.headLimit;
	}

	add(text: string): void {
		this.total += text.length;
		const room = this.headLimit - this.head.length;
		this.head += text.slice(0, room);
		this.tail = (this.tail + text.slice(room)).slice(-this.tailLimit);
	}

	text(): string {
		const leftOut = this.total - this.head.length - this.tail.length;
		if (leftOut === 0) return cleanOutput(this.head + this.tail);
		return `${cleanOutput(this.head)}\n[... ${leftOut} characters left out ...]\n${cleanOutput(this.tail)}`;
	}
}

/** Removes colour codes, and progress lines the command drew over. */
function cleanOutput(text: string): string {
	return text
		.replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g, '')
		.replace(/\r\n/g, '\n')
		.split('\n')
		.map((line) => line.slice(line.lastIndexOf('\r') + 1))
		.join('\n');
}

const SECRET_NAME = /TOKEN|SECRET|PASSW|PASSPHRASE|CREDENTIAL|API_?KEY|(^|_)(KEY|PAT)(_|$)/i;
/** VS Code's own variables, which make some programs behave as part of it. */
const VSCODE_NAME = /^(ELECTRON|VSCODE)_/;

/** The environment for a command: no variables that look like secrets, and no colour. */
export function commandEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const kept = Object.entries(env).filter(
		([name]) => !SECRET_NAME.test(name) && !VSCODE_NAME.test(name) && name !== 'FORCE_COLOR'
	);
	return { ...Object.fromEntries(kept), NO_COLOR: '1', TERM: 'dumb' };
}

/**
 * Whether the text has invisible or direction-changing characters, which can
 * make a command look like a different one on the approval card.
 */
export function hasHiddenCharacters(text: string): boolean {
	return /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(text);
}

/** The result as the model sees it. */
export function describeCommandResult(result: CommandResult, timeoutMs: number): string {
	const output = result.output.trimEnd();
	if (result.ended === 'failed') return `The command could not be started: ${output}`;
	const outcome = {
		exited: result.exitCode === null ? 'The command was ended by the system.' : `Exit code ${result.exitCode}.`,
		timeout: `Stopped: the command was still running after the ${timeoutMs / 1000} second limit.`,
		cancelled: 'The user stopped the command.',
	}[result.ended];
	return `${outcome}\n\n${output ? `Output:\n${output}` : 'No output.'}`;
}
