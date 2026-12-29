/**
 * Glob matching for find_path. No vscode import, so it can be tested
 * outside the IDE.
 */

/** One step of a compiled pattern. */
interface State {
	/** Steps reachable without using up a character. */
	skipTo: State[];
	/** Moves to `next` by using up a character that passes. */
	accepts?: (char: string) => boolean;
	next?: State;
}

/**
 * Compiles a glob pattern (as the model would write it, e.g. a pattern
 * ending in .ts with a double-star prefix) into a matcher against
 * workspace-relative paths. Supports double-star (any number of
 * directories), single star (any chars except /), question mark (single
 * char), character classes including [!x] negation, and {a,b}
 * alternatives (which may nest). No external dependency — the project
 * keeps deps minimal and this covers the patterns a local model
 * realistically uses.
 *
 * It isn't turned into a regular expression, as a pattern with many stars
 * would make one backtrack for seconds or more, freezing the extension host.
 * This follows every possibility at once, reading each path only once.
 */
export function createGlobMatcher(pattern: string): (relPath: string) => boolean {
	const end: State = { skipTo: [] };
	const start = reachableFrom([compile(pattern.replace(/\\/g, '/'), end)]);
	return (relPath) => {
		let current = start;
		for (const char of relPath.replace(/\\/g, '/').split('')) {
			const next: State[] = [];
			for (const state of current) {
				if (state.accepts?.(char)) next.push(state.next!);
			}
			if (next.length === 0) return false;
			current = reachableFrom(next);
		}
		return current.has(end);
	};
}

/** `states`, and all those they can skip to. */
function reachableFrom(states: State[]): Set<State> {
	const reached = new Set(states);
	// A Set also visits what is added while looping over it.
	for (const state of reached) {
		for (const other of state.skipTo) reached.add(other);
	}
	return reached;
}

const notSlash = (char: string) => char !== '/';

/** The first step of matching `glob` and then carrying on from `next`. */
function compile(glob: string, next: State): State {
	// Each part is given the step after it, so they are joined up from the end.
	const parts: Array<(next: State) => State> = [];
	const one = (accepts: (char: string) => boolean) => parts.push((after) => ({ skipTo: [], accepts, next: after }));
	const anyNumber = (accepts: (char: string) => boolean) =>
		parts.push((after) => {
			const loop: State = { skipTo: [after], accepts };
			loop.next = loop;
			return loop;
		});

	let i = 0;
	while (i < glob.length) {
		const char = glob[i];
		if (char === '*' && glob[i + 1] === '*') {
			// "**/" matches zero or more directory segments; bare "**" matches anything.
			if (glob[i + 2] === '/') {
				parts.push(anyFolders);
				i += 3;
			} else {
				anyNumber(() => true);
				i += 2;
			}
		} else if (char === '*') {
			anyNumber(notSlash);
			i++;
		} else if (char === '?') {
			one(notSlash);
			i++;
		} else if (char === '[' && glob.includes(']', i + 1)) {
			const close = glob.indexOf(']', i + 1);
			const body = glob.slice(i + 1, close);
			// [!x] is glob's negation; like * and ?, a class never matches "/".
			const oneChar = new RegExp(body.startsWith('!') || body.startsWith('^') ? `[^/${body.slice(1)}]` : `[${body}]`);
			one((c) => oneChar.test(c));
			i = close + 1;
		} else if (char === '{' && findClosingBrace(glob, i) !== -1) {
			const close = findClosingBrace(glob, i);
			// {a,b}: either alternative; each one is itself a glob.
			const alternatives = splitTopLevel(glob.slice(i + 1, close));
			parts.push((after) => ({ skipTo: alternatives.map((alternative) => compile(alternative, after)) }));
			i = close + 1;
		} else {
			one((c) => c === char);
			i++;
		}
	}
	return parts.reduceRight((after, part) => part(after), next);
}

/** Any number of whole folder names, each with its slash, then `after`. */
function anyFolders(after: State): State {
	const start: State = { skipTo: [after], accepts: notSlash };
	const inName: State = { skipTo: [], accepts: notSlash };
	const slash: State = { skipTo: [], accepts: (char) => char === '/', next: start };
	start.next = inName;
	inName.next = inName;
	inName.skipTo.push(slash);
	return start;
}

/** Index of the "}" closing the "{" at `open`, allowing nesting; -1 if none. */
function findClosingBrace(glob: string, open: number): number {
	let depth = 0;
	for (let i = open; i < glob.length; i++) {
		if (glob[i] === '{') depth++;
		else if (glob[i] === '}' && --depth === 0) return i;
	}
	return -1;
}

/** Splits brace contents on commas that aren't inside a nested brace. */
function splitTopLevel(content: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < content.length; i++) {
		if (content[i] === '{') depth++;
		else if (content[i] === '}') depth--;
		else if (content[i] === ',' && depth === 0) {
			parts.push(content.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(content.slice(start));
	return parts;
}
