/** What one request to the server took. */
export interface RequestStats {
	/** Tokens the model wrote; undefined if the server didn't say. */
	tokens?: number;
	/** From sending the request to the end of the reply. */
	totalMs: number;
	/** The part of that spent writing; undefined if it couldn't be told apart. */
	writingMs?: number;
}

/** What a whole reply took. A reply that uses tools makes several requests. */
export interface ReplyStats {
	/** Tokens the model wrote, including its thinking and tool calls. */
	tokens: number;
	/** Time the model was working. Leaves out running tools and waiting for the user. */
	ms: number;
	/** Speed while writing, so not counting the time to read the prompt. */
	tokensPerSecond?: number;
}

/** Undefined if any request has no token count, e.g. a stopped one: the total would be wrong. */
export function replyStats(requests: readonly RequestStats[]): ReplyStats | undefined {
	if (requests.length === 0) return undefined;
	let tokens = 0;
	let ms = 0;
	let timedTokens = 0;
	let writingMs = 0;
	for (const request of requests) {
		if (request.tokens === undefined) return undefined;
		tokens += request.tokens;
		ms += request.totalMs;
		if (request.writingMs) {
			timedTokens += request.tokens;
			writingMs += request.writingMs;
		}
	}
	return {
		tokens,
		ms,
		...(writingMs > 0 ? { tokensPerSecond: (timedTokens * 1000) / writingMs } : {}),
	};
}
