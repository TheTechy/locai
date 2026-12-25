/** Tools that can reach beyond the workspace, so the user has to choose them. */
const OPT_IN = new Set(['terminal']);

/**
 * Which tools the user has turned on, from the `locai.tools` setting: an
 * object of tool name -> boolean. Every tool is on unless its entry is
 * exactly `false`, so a missing, partial or hand-mangled setting never
 * silently takes tools away. The exceptions in OPT_IN are the other way
 * round: on only if their entry is exactly `true`.
 */
export function isToolEnabled(setting: unknown, name: string): boolean {
	const isObject = typeof setting === 'object' && setting !== null && !Array.isArray(setting);
	const value = isObject ? (setting as Record<string, unknown>)[name] : undefined;
	return OPT_IN.has(name) ? value === true : value !== false;
}

/** The result text a disabled tool returns, so the model can tell the user. */
export function disabledToolMessage(name: string): string {
	return `The ${name} tool is turned off in the user's locai.tools setting. Do not call it again; tell the user if it is needed.`;
}
