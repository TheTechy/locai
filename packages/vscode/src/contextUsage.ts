import type { Usage } from '@locai/core';

/**
 * Tokens the conversation occupies after a reply. `undefined` means unknown.
 * A reply that reports no usage (cancelled, or a server that doesn't support
 * it) keeps the last known figure, except the 0 of an empty chat, which a
 * reply has just made wrong.
 */
export function contextUsedAfter(usage: Usage | undefined, previous: number | undefined): number | undefined {
	if (usage?.promptTokens !== undefined) return usage.promptTokens + (usage.completionTokens ?? 0);
	return previous || undefined;
}

/** "4.1K / 32.8K" for the composer. `total` is 0 when the server's limit is unknown. */
export function formatContextUsage(used: number | undefined, total: number): string {
	if (total > 0) return `${used === undefined ? '–' : formatTokens(used)} / ${formatTokens(total)}`;
	return used ? `${formatTokens(used)} tokens` : '';
}

/** What to tell the user when the server ran out of tokens. `maxTokens` is their setting, 0 if unset. */
export function cutOffNotice(maxTokens: number): string {
	return maxTokens > 0
		? `This reply was cut short, probably by your locai.maxTokens setting (${maxTokens}). Raise it, or ask the model to continue.`
		: "This reply was cut short: the context is full, or it reached the server's own limit. Use /compact to free up context, then ask the model to continue.";
}

/** 950 -> "950"; 32768 -> "32.8K"; 1000000 -> "1M". */
function formatTokens(n: number): string {
	if (n >= 1_000_000) return `${oneDecimal(n / 1_000_000)}M`;
	if (n >= 1000) return `${oneDecimal(n / 1000)}K`;
	return String(n);
}

function oneDecimal(n: number): string {
	return n.toFixed(1).replace(/\.0$/, '');
}
