import type { ReplyStats } from '@locai/core';

/** The figures under a reply, ready to show. */
export interface ReplyStatsText {
	tokens: string;
	time: string;
	/** Missing if the speed isn't known. */
	speed?: string;
}

export function formatReplyStats(stats: ReplyStats): ReplyStatsText {
	return {
		tokens: `${stats.tokens.toLocaleString('en')} ${stats.tokens === 1 ? 'token' : 'tokens'}`,
		time: formatDuration(stats.ms),
		...(stats.tokensPerSecond === undefined ? {} : { speed: `${stats.tokensPerSecond.toFixed(1)} t/s` }),
	};
}

/** 5512 -> "5.5s"; 102000 -> "1m 42s". */
function formatDuration(ms: number): string {
	const tenths = Math.round(ms / 100);
	if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
	const seconds = Math.round(ms / 1000);
	return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
