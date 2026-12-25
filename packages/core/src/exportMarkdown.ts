import { COMPACT_PROMPT } from './compact';
import type { ChatMessage } from './types';

export interface ExportInfo {
	model: string;
	/** Date shown in the header, e.g. "2026-12-22". */
	date: string;
}

/**
 * A readable Markdown record of a conversation. Attachments and tool calls
 * are listed by name only: their contents would swamp the text, and may hold
 * more than the user means to share.
 */
export function conversationToMarkdown(messages: readonly ChatMessage[], info: ExportInfo): string {
	const blocks = ['# locai conversation', `Exported ${info.date} · Model: ${info.model}`];
	// Replies that used tools span several assistant messages; they share a heading.
	let inReply = false;

	for (const message of messages) {
		if (message.role === 'user') {
			inReply = false;
			if (message.content === COMPACT_PROMPT) {
				blocks.push('---', '## Conversation compacted');
				inReply = true;
				continue;
			}
			blocks.push('## You');
			const text = message.source ? message.source.text : message.content;
			if (text) blocks.push(text);
			if (message.source) blocks.push(`Attached: ${codeList(message.source.attachmentNames)}`);
		} else if (message.role === 'assistant') {
			if (!inReply) blocks.push('## locai');
			inReply = true;
			if (message.content.trim()) blocks.push(message.content.trim());
			if (message.toolCalls) {
				blocks.push(`Tools used: ${codeList(message.toolCalls.map((call) => call.name))}`);
			}
		}
	}
	return blocks.join('\n\n') + '\n';
}

function codeList(names: string[]): string {
	return names.map((name) => `\`${name}\``).join(', ');
}
