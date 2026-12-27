/**
 * Asks the model to summarise the conversation. It stays in history as the
 * user message the summary answers, because many chat templates require user
 * and assistant messages to alternate.
 */
export const COMPACT_PROMPT = `Summarise our conversation so far. Your summary will replace the conversation, so include everything needed to carry on without it:

- what I am trying to achieve, and any preferences or constraints I gave
- decisions made, and why
- files read, created or changed, with their paths and what matters about them
- errors met and how they were resolved
- what is unfinished, and the next step

Be specific: keep exact names, paths, values and short code snippets where they matter. Leave out pleasantries and dead ends. Reply with the summary only.`;

/** Compacting later than this leaves too little room to write the summary. */
const AUTO_COMPACT_MAX_PERCENT = 90;
const AUTO_COMPACT_MIN_PERCENT = 70;

/**
 * Whether the conversation has filled enough of the context to compact it
 * before the next message. Never, if `atPercent` is 0 or either size is
 * unknown (`used` undefined, `contextWindow` 0).
 */
export function shouldAutoCompact(used: number | undefined, contextWindow: number, atPercent: number): boolean {
	if (used === undefined || contextWindow <= 0 || atPercent <= 0) return false;
	const percent = Math.min(AUTO_COMPACT_MAX_PERCENT, Math.max(AUTO_COMPACT_MIN_PERCENT, atPercent));
	return used >= (contextWindow * percent) / 100;
}
