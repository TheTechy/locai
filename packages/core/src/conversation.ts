import { COMPACT_PROMPT } from './compact';
import type { ReplyStats } from './replyStats';
import { ChatMessage, isImageUrl } from './types';

/** Everything needed to save a conversation and carry on with it later. */
export interface ConversationState {
	/** What the model sees. */
	history: ChatMessage[];
	/** Earlier messages that compacting has replaced; shown, but not sent. */
	compacted: ChatMessage[];
}

/** One thing to show when redrawing a conversation. */
export type TranscriptItem =
	| { kind: 'user'; text: string; attachmentNames: string[]; images?: string[] }
	| { kind: 'assistant'; text: string; stats?: ReplyStats }
	/** The conversation was compacted here; the summary is the next item. */
	| { kind: 'compacted' };

const TITLE_MAX_LENGTH = 60;

/** A short title from the user's first message. */
export function conversationTitle(text: string, attachmentNames: string[] = []): string {
	const line = text.split('\n').find((l) => l.trim()) ?? attachmentNames[0] ?? '';
	const title = line.trim().replace(/\s+/g, ' ');
	if (title.length <= TITLE_MAX_LENGTH) return title || 'Untitled chat';
	const cut = title.slice(0, TITLE_MAX_LENGTH);
	// Prefer ending on a whole word, unless that would lose most of the title.
	const space = cut.lastIndexOf(' ');
	return `${(space > TITLE_MAX_LENGTH / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The conversation as shown to the user; a reply that used tools is one item. */
export function transcriptItems(messages: readonly ChatMessage[]): TranscriptItem[] {
	const items: TranscriptItem[] = [];
	for (const message of messages) {
		const last = items[items.length - 1];
		if (message.role === 'user' && message.content === COMPACT_PROMPT) {
			items.push({ kind: 'compacted' });
		} else if (message.role === 'user') {
			items.push({
				kind: 'user',
				text: message.source?.text ?? message.content,
				attachmentNames: message.source?.attachmentNames ?? [],
				...(message.images ? { images: message.images } : {}),
			});
		} else if (message.role === 'assistant' && message.content.trim()) {
			if (last?.kind === 'assistant') last.text += `\n\n${message.content}`;
			else items.push({ kind: 'assistant', text: message.content });
		}
		const reply = items[items.length - 1];
		if (message.stats && reply?.kind === 'assistant') reply.stats = message.stats;
	}
	return items;
}

/** Checks saved data before it is used; null if it isn't a conversation. */
export function parseConversation(value: unknown): ConversationState | null {
	if (typeof value !== 'object' || value === null) return null;
	const { history, compacted } = value as Record<string, unknown>;
	if (!isMessageList(history) || !isMessageList(compacted)) return null;
	return { history, compacted };
}

function isMessageList(value: unknown): value is ChatMessage[] {
	return Array.isArray(value) && value.every(isMessage);
}

function isMessage(value: unknown): value is ChatMessage {
	if (typeof value !== 'object' || value === null) return false;
	const m = value as Record<string, any>;
	return (
		['user', 'assistant', 'tool'].includes(m.role) &&
		typeof m.content === 'string' &&
		(m.images === undefined || (Array.isArray(m.images) && m.images.every(isImageUrl))) &&
		(m.toolCalls === undefined ||
			(Array.isArray(m.toolCalls) &&
				m.toolCalls.every(
					(c: any) => typeof c?.id === 'string' && typeof c.name === 'string' && typeof c.arguments === 'string'
				))) &&
		(m.source === undefined ||
			(typeof m.source?.text === 'string' && Array.isArray(m.source.attachmentNames))) &&
		(m.stats === undefined ||
			(typeof m.stats?.tokens === 'number' &&
				typeof m.stats.ms === 'number' &&
				['undefined', 'number'].includes(typeof m.stats.tokensPerSecond)))
	);
}
