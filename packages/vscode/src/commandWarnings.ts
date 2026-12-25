/**
 * Spots commands that commonly do lasting damage, so their approval card can
 * say so. This is a help against slips, not a security barrier: there are
 * endless ways to write a harmful command, and scripts are not looked into.
 * Reads commands as sh does, so it is of little use for Windows' cmd.exe.
 * No vscode import, so it can be tested outside the IDE.
 */

import * as path from 'path';

interface Context {
	/** The folder the command starts in: the project. */
	cwd: string;
	home: string;
}

interface Word {
	text: string;
	/** Its value depends on something only the shell knows, e.g. a variable. */
	unknown: boolean;
}

/** One program with its arguments. */
interface Command {
	words: Word[];
	/** Whether it is fed by the command before it, through a pipe. */
	piped: boolean;
}

const OUTSIDE = 'This deletes files outside your project.';
const PROJECT = 'This deletes everything in your project folder.';
const GIT_HISTORY = 'This deletes your project’s git history.';
const UNKNOWN = 'This deletes files, but locai can’t tell which ones.';
const ADMIN = 'This runs as administrator.';
const FORCE_PUSH = 'This can overwrite work on the remote repository.';
const UNCOMMITTED = 'This can throw away uncommitted changes.';
const DOWNLOAD = 'This runs a script straight from the internet.';
const DISK = 'This can erase a disk.';

/** Words that come before the program that is really run. */
const PREFIXES = new Set(['env', 'command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{']);
const SHELL = /^(ba|z|da|k|fi)?sh$/;
const INTERPRETER = /^((ba|z|da|k|fi)?sh|python[\d.]*|node|perl|ruby)$/;
const DOWNLOADER = /^(curl|wget)$/;

export function commandWarnings(command: string, context: Context): string[] {
	const warnings = new Set<string>();
	inspect(command, context, warnings);
	return [...warnings];
}

function inspect(source: string, context: Context, warnings: Set<string>): void {
	const { commands, nested } = parse(source, context);
	for (const inner of nested) inspect(inner, context, warnings);

	/** Where the commands run, following any cd; null once that is unknown. */
	let folder: string | null = context.cwd;
	let downloading = false;
	for (const { words, piped } of commands) {
		const { program, args, viaXargs } = unwrap(words, warnings);
		downloading = DOWNLOADER.test(program) || (piped && downloading);
		if (piped && downloading && INTERPRETER.test(program)) warnings.add(DOWNLOAD);
		if (SHELL.test(program)) {
			if (/(^|[^\w-])(curl|wget)\s/.test(nested.join('\n')) && args.length > 0) warnings.add(DOWNLOAD);
			const script = args[args.findIndex((arg) => /^-\w*c$/.test(arg.text)) + 1];
			if (script && args.some((arg) => /^-\w*c$/.test(arg.text))) inspect(script.text, context, warnings);
		}

		if (program === 'cd' || program === 'pushd') folder = changeFolder(folder, args[0], context);
		else if (/^(rm|rmdir|unlink|shred)$/.test(program)) {
			if (viaXargs) warnings.add(UNKNOWN);
			for (const target of operands(args)) checkDeletion(target, folder, context, warnings);
		} else if (program === 'find') checkFind(args, folder, context, warnings);
		else if (program === 'git') checkGit(args, warnings);
		else if (
			/^mkfs/.test(program) ||
			(program === 'dd' && args.some((arg) => arg.text.startsWith('of=/dev/'))) ||
			(program === 'diskutil' && args.some((arg) => /^(erase|partition|zero|secureErase)/i.test(arg.text)))
		) {
			warnings.add(DISK);
		}
	}
}

/** The program a command really runs, past the likes of `sudo`, `env` and `A=1`. */
function unwrap(words: Word[], warnings: Set<string>): { program: string; args: Word[]; viaXargs: boolean } {
	let viaXargs = false;
	let i = 0;
	let wrapped = false;
	for (; i < words.length; i++) {
		const { text } = words[i];
		const name = programName(text);
		if (name === 'sudo' || name === 'doas') {
			warnings.add(ADMIN);
			wrapped = true;
			// sudo's own options that take a value.
			while (/^-[ugpCh]$/.test(words[i + 1]?.text ?? '')) i += 2;
		} else if (name === 'xargs') {
			viaXargs = wrapped = true;
		} else if (PREFIXES.has(name)) {
			wrapped = true;
		} else if (!/^\w+=/.test(text) && !(wrapped && text.startsWith('-'))) {
			break;
		}
	}
	return { program: programName(words[i]?.text ?? ''), args: words.slice(i + 1), viaXargs };
}

/** macOS ignores case in file names, so RM runs rm. */
function programName(text: string): string {
	return path.posix.basename(text).toLowerCase();
}

/** Arguments that aren't options. */
function operands(args: Word[]): Word[] {
	const end = args.findIndex((arg) => arg.text === '--');
	const isOption = (arg: Word, i: number) => arg.text.startsWith('-') && (end === -1 || i <= end);
	return args.filter((arg, i) => !isOption(arg, i));
}

function changeFolder(folder: string | null, to: Word | undefined, context: Context): string | null {
	if (!to) return context.home;
	if (to.unknown || to.text === '-' || folder === null) return null;
	return path.posix.resolve(folder, to.text);
}

function checkDeletion(target: Word, folder: string | null, context: Context, warnings: Set<string>): void {
	if (target.unknown || (folder === null && !target.text.startsWith('/'))) {
		warnings.add(UNKNOWN);
		return;
	}
	// Deleting `x/*` empties x, which is as bad as deleting it.
	const resolved = path.posix.resolve(folder ?? '/', target.text.replace(/(^|\/)(\*+|\.\*)\/*$/, '$1.'));
	const emptiesFolder = /(^|\/)(\*+|\.\*)\/*$/.test(target.text);
	if (resolved === context.cwd) warnings.add(PROJECT);
	else if (!resolved.startsWith(context.cwd + '/')) warnings.add(OUTSIDE);
	else if (resolved === `${context.cwd}/.git` || (emptiesFolder && resolved.startsWith(`${context.cwd}/.git/`))) {
		warnings.add(GIT_HISTORY);
	}
}

function checkFind(args: Word[], folder: string | null, context: Context, warnings: Set<string>): void {
	const run = args.findIndex((arg) => /^-(exec|execdir|ok|okdir)$/.test(arg.text));
	const deletes = args.some((arg) => arg.text === '-delete') || (run !== -1 && programName(args[run + 1]?.text ?? '') === 'rm');
	if (!deletes) return;
	const firstTest = args.findIndex((arg) => /^[-(!]/.test(arg.text));
	const roots = args.slice(0, firstTest);
	// Searching the project for certain files is normal; with no test it deletes the lot.
	const isFiltered = args.some((arg) => /^-(i?name|i?path|i?regex|type|size|empty|m?time|mmin|newer)/.test(arg.text));
	for (const root of roots.length > 0 ? roots : [{ text: '.', unknown: false }]) {
		const found = new Set<string>();
		checkDeletion(root, folder, context, found);
		for (const warning of found) if (!(isFiltered && warning === PROJECT)) warnings.add(warning);
	}
}

function checkGit(args: Word[], warnings: Set<string>): void {
	let i = 0;
	// Options before the subcommand; -C and -c take a value.
	while (args[i]?.text.startsWith('-')) i += /^-[cC]$/.test(args[i].text) ? 2 : 1;
	const subcommand = args[i]?.text;
	const rest = args.slice(i + 1).map((arg) => arg.text);
	const has = (long: RegExp, short: string) =>
		rest.some((arg) => long.test(arg) || (/^-[a-zA-Z]+$/.test(arg) && arg.includes(short)));

	if (subcommand === 'push' && (has(/^--(force|mirror)/, 'f') || rest.some((arg) => arg.startsWith('+')))) {
		warnings.add(FORCE_PUSH);
	}
	if (
		(subcommand === 'reset' && rest.includes('--hard')) ||
		(subcommand === 'clean' && has(/^--force$/, 'f')) ||
		(subcommand === 'checkout' && (has(/^--force$/, 'f') || rest.includes('--') || rest.includes('.'))) ||
		(subcommand === 'restore' && (!has(/^--staged$/, 'S') || has(/^--worktree$/, 'W')))
	) {
		warnings.add(UNCOMMITTED);
	}
}

/**
 * Splits a command line into commands and words, handling quotes, escapes,
 * comments and redirections. `nested` holds the commands inside `$(...)`,
 * backticks and `<(...)`.
 */
function parse(source: string, { cwd, home }: Context): { commands: Command[]; nested: string[] } {
	const commands: Command[] = [];
	const nested: string[] = [];
	let words: Word[] = [];
	let word: Word | null = null;
	let piped = false;
	let isRedirectTarget = false;

	const add = (text: string, unknown = false) => {
		word ??= { text: '', unknown: false };
		word.text += text;
		word.unknown ||= unknown;
	};
	const endWord = () => {
		if (word && !isRedirectTarget) words.push(word);
		if (word) isRedirectTarget = false;
		word = null;
	};
	const endCommand = (pipesOn = false) => {
		endWord();
		isRedirectTarget = false;
		if (words.length > 0) commands.push({ words, piped });
		words = [];
		piped = pipesOn;
	};
	/** Reads a `$` or backtick expression at `i`; returns the index of its last character. */
	const expand = (i: number): number => {
		if (source[i] === '`' || source.startsWith('$(', i)) {
			const start = source[i] === '`' ? i + 1 : i + 2;
			const end = source[i] === '`' ? source.indexOf('`', start) : closingParen(source, start);
			const stop = end === -1 ? source.length : end;
			nested.push(source.slice(start, stop));
			add('', true);
			return stop;
		}
		const variable = /^\$(?:(\w+)|\{(\w+)\})/.exec(source.slice(i));
		const name = variable?.[1] ?? variable?.[2];
		if (name === 'HOME') add(home);
		else if (name === 'PWD') add(cwd);
		else add('$', true);
		return i + (variable?.[0].length ?? 1) - 1;
	};

	for (let i = 0; i < source.length; i++) {
		const char = source[i];
		if (char === "'") {
			const end = source.indexOf("'", i + 1);
			const stop = end === -1 ? source.length : end;
			add(source.slice(i + 1, stop));
			i = stop;
		} else if (char === '"') {
			add('');
			for (i++; i < source.length && source[i] !== '"'; i++) {
				if (source[i] === '\\') add(source[++i] ?? '');
				else if (source[i] === '$' || source[i] === '`') i = expand(i);
				else add(source[i]);
			}
		} else if (char === '\\') {
			i++;
			if (source[i] !== '\n') add(source[i] ?? '');
		} else if (char === '$' || char === '`') {
			i = expand(i);
		} else if (char === '#' && !word) {
			const end = source.indexOf('\n', i);
			i = (end === -1 ? source.length : end) - 1;
		} else if (char === '>' || char === '<') {
			// The number in `2>` isn't an argument.
			if (word && /^\d+$/.test((word as Word).text)) word = null;
			endWord();
			if (source[i + 1] === '(') {
				const end = closingParen(source, i + 2);
				const stop = end === -1 ? source.length : end;
				nested.push(source.slice(i + 2, stop));
				add('', true);
				i = stop;
			} else {
				while (/[<>&|]/.test(source[i + 1] ?? '')) i++;
				isRedirectTarget = true;
			}
		} else if (char === '|') {
			const isPipe = source[i + 1] !== '|';
			if (!isPipe || source[i + 1] === '&') i++;
			endCommand(isPipe);
		} else if (/[;&\n()]/.test(char)) {
			endCommand();
		} else if (/\s/.test(char)) {
			endWord();
		} else if (char === '~' && !word) {
			// ~name is someone else's home folder.
			if (/^~([/\s;&|)]|$)/.test(source.slice(i))) add(home);
			else add('/~');
		} else {
			// {a,b} expands to several words.
			add(char, char === '{' && /^\{[^}\s]*,/.test(source.slice(i)));
		}
	}
	endCommand();
	return { commands, nested };
}

/** The index of the bracket closing one opened just before `start`; -1 if none. */
function closingParen(source: string, start: number): number {
	let depth = 1;
	for (let i = start; i < source.length; i++) {
		if (source[i] === '(') depth++;
		else if (source[i] === ')' && --depth === 0) return i;
	}
	return -1;
}
