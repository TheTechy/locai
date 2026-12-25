/**
 * Glob matching for find_path. No vscode import, so it can be tested
 * outside the IDE.
 */

/**
 * Compiles a glob pattern (as the model would write it, e.g. a pattern
 * ending in .ts with a double-star prefix) into a matcher against
 * workspace-relative paths. Supports double-star (any number of
 * directories), single star (any chars except /), question mark (single
 * char), character classes including [!x] negation, and {a,b}
 * alternatives (which may nest). No external dependency — the project
 * keeps deps minimal and this covers the patterns a local model
 * realistically uses.
 */
export function createGlobMatcher(pattern: string): (relPath: string) => boolean {
	const normalized = pattern.replace(/\\/g, '/');
	const regexSource = globToRegexSource(normalized);
	const regex = new RegExp(`^${regexSource}$`);
	return (relPath: string) => regex.test(relPath.replace(/\\/g, '/'));
}

function globToRegexSource(glob: string): string {
	let out = '';
	let i = 0;
	while (i < glob.length) {
		const char = glob[i];
		if (char === '*' && glob[i + 1] === '*') {
			// "**/" matches zero or more directory segments; bare "**" matches anything.
			if (glob[i + 2] === '/') {
				out += '(?:[^/]+/)*';
				i += 3;
			} else {
				out += '.*';
				i += 2;
			}
		} else if (char === '*') {
			out += '[^/]*';
			i++;
		} else if (char === '?') {
			out += '[^/]';
			i++;
		} else if (char === '[') {
			const close = glob.indexOf(']', i + 1);
			if (close === -1) {
				out += '\\[';
				i++;
			} else {
				const body = glob.slice(i + 1, close);
				// [!x] is glob's negation; like * and ?, a class never matches "/".
				out += body.startsWith('!') || body.startsWith('^') ? `[^/${body.slice(1)}]` : `[${body}]`;
				i = close + 1;
			}
		} else if (char === '{') {
			const close = findClosingBrace(glob, i);
			if (close === -1) {
				out += '\\{';
				i++;
			} else {
				// {a,b}: either alternative; each one is itself a glob.
				const alternatives = splitTopLevel(glob.slice(i + 1, close));
				out += `(?:${alternatives.map(globToRegexSource).join('|')})`;
				i = close + 1;
			}
		} else if ('.+^${}()|\\'.includes(char)) {
			out += `\\${char}`;
			i++;
		} else {
			out += char;
			i++;
		}
	}
	return out;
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
