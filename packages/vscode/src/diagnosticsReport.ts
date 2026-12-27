import { DIAGNOSTICS_MAX_ENTRIES } from '@locai/core';

/**
 * VS Code only has diagnostics for files a language extension has looked at,
 * often just the open ones. Models take a bare "none" as an all-clear.
 */
const NO_PROBLEMS =
	'No problems reported. This does not prove there are none: VS Code may not have checked files that are not open. ' +
	"The project's own type-check or tests are the way to be sure.";

/** What the diagnostics tool tells the model, given one line per problem. */
export function diagnosticsReport(problems: string[]): string {
	if (problems.length === 0) return NO_PROBLEMS;
	if (problems.length <= DIAGNOSTICS_MAX_ENTRIES) return problems.join('\n');
	return [...problems.slice(0, DIAGNOSTICS_MAX_ENTRIES), `... capped at ${DIAGNOSTICS_MAX_ENTRIES} entries.`].join('\n');
}
