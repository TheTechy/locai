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
