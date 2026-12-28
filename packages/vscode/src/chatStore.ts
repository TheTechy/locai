import * as fs from 'fs/promises';
import * as path from 'path';
import { ConversationState, parseConversation, transcriptItems } from '@locai/core';
import { Bookmark, parseBookmark, withBookmark } from './bookmarks';

export interface ChatInfo {
	id: string;
	title: string;
	/** Milliseconds since the epoch. */
	updatedAt: number;
	bookmarks: Bookmark[];
}

export interface SavedChat extends ChatInfo {
	conversation: ConversationState;
	/** Tokens the conversation occupies; absent = not known. */
	contextUsed?: number;
}

/** Ids come from the webview and become file names, so only plain ones are allowed. */
const ID_PATTERN = /^[a-z0-9-]+$/i;

/**
 * A project's saved chats, one JSON file each. Operations run one at a time,
 * in the order they were asked for, so e.g. a delete can't be undone by a
 * save that was already under way.
 */
export class ChatStore {
	private last: Promise<unknown> = Promise.resolve();

	/** `onUnreadable` is told about files that are skipped because they are damaged. */
	constructor(
		private readonly dir: string,
		private readonly onUnreadable: (file: string, reason: string) => void
	) {}

	/** Every chat, most recently used first. */
	list(): Promise<ChatInfo[]> {
		return this.enqueue(async () => {
			const chats: ChatInfo[] = [];
			for (const file of await this.files()) {
				const chat = await this.read(file);
				if (chat) chats.push({
						id: chat.id,
						title: chat.title,
						updatedAt: chat.updatedAt,
						bookmarks: chat.bookmarks,
					});
			}
			return chats.sort((a, b) => b.updatedAt - a.updatedAt);
		});
	}

	/** What the user typed in every chat, oldest first, by when each chat was last used. */
	prompts(): Promise<string[]> {
		return this.enqueue(async () => {
			const chats: Array<{ updatedAt: number; prompts: string[] }> = [];
			for (const file of await this.files()) {
				const chat = await this.read(file);
				if (!chat) continue;
				const { compacted, history } = chat.conversation;
				chats.push({
					updatedAt: chat.updatedAt,
					prompts: transcriptItems([...compacted, ...history]).flatMap((item) =>
						item.kind === 'user' && item.text ? [item.text] : []
					),
				});
			}
			return chats.sort((a, b) => a.updatedAt - b.updatedAt).flatMap((chat) => chat.prompts);
		});
	}

	/** The chat, or null if it is missing or damaged. */
	load(id: string): Promise<SavedChat | null> {
		return this.enqueue(() => this.read(this.fileFor(id)));
	}

	/** Saves the conversation; the chat keeps the bookmarks it has. */
	save(chat: Omit<SavedChat, 'bookmarks'>): Promise<void> {
		return this.enqueue(async () => {
			const existing = await this.read(this.fileFor(chat.id));
			await this.write({ ...chat, bookmarks: existing?.bookmarks ?? [] });
		});
	}

	/** Returns the chat's bookmarks with this one added. */
	addBookmark(chatId: string, bookmark: Bookmark): Promise<Bookmark[]> {
		return this.changeBookmarks(chatId, (bookmarks) => withBookmark(bookmarks, bookmark));
	}

	/** Returns the bookmarks the chat has left. */
	removeBookmark(chatId: string, id: string): Promise<Bookmark[]> {
		return this.changeBookmarks(chatId, (bookmarks) => bookmarks.filter((b) => b.id !== id));
	}

	/** Changes only the title, so the chat keeps its place in the list. */
	rename(id: string, title: string): Promise<void> {
		return this.enqueue(async () => {
			const chat = await this.read(this.fileFor(id));
			if (chat) await this.write({ ...chat, title });
		});
	}

	remove(id: string): Promise<void> {
		return this.enqueue(() => fs.rm(path.join(this.dir, this.fileFor(id)), { force: true }));
	}

	/** Resolves once everything asked for so far has finished. */
	async idle(): Promise<void> {
		await this.last;
	}

	private changeBookmarks(chatId: string, change: (bookmarks: Bookmark[]) => Bookmark[]): Promise<Bookmark[]> {
		return this.enqueue(async () => {
			const chat = await this.read(this.fileFor(chatId));
			if (!chat) throw new Error('the chat has not been saved');
			const bookmarks = change(chat.bookmarks);
			await this.write({ ...chat, bookmarks });
			return bookmarks;
		});
	}

	private enqueue<T>(work: () => Promise<T>): Promise<T> {
		const result = this.last.then(work);
		// The caller sees a failure; the queue carries on after it.
		this.last = result.catch(() => undefined);
		return result;
	}

	private fileFor(id: string): string {
		if (!ID_PATTERN.test(id)) throw new Error(`Invalid chat id: ${id}`);
		return `${id}.json`;
	}

	private async files(): Promise<string[]> {
		try {
			return (await fs.readdir(this.dir)).filter((name) => name.endsWith('.json'));
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []; // nothing saved yet
			throw err;
		}
	}

	private async read(file: string): Promise<SavedChat | null> {
		let text: string;
		try {
			text = await fs.readFile(path.join(this.dir, file), 'utf8');
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
			throw err;
		}
		try {
			const data = JSON.parse(text);
			const conversation = parseConversation(data.conversation);
			if (!conversation || typeof data.title !== 'string' || typeof data.updatedAt !== 'number') {
				throw new Error('not a saved chat');
			}
			return {
				id: path.basename(file, '.json'),
				title: data.title,
				updatedAt: data.updatedAt,
				conversation,
				bookmarks: Array.isArray(data.bookmarks)
					? data.bookmarks.map(parseBookmark).filter((b: Bookmark | null) => b !== null)
					: [],
				...(typeof data.contextUsed === 'number' ? { contextUsed: data.contextUsed } : {}),
			};
		} catch (err) {
			this.onUnreadable(file, err instanceof Error ? err.message : String(err));
			return null;
		}
	}

	private async write(chat: SavedChat): Promise<void> {
		const file = path.join(this.dir, this.fileFor(chat.id));
		await fs.mkdir(this.dir, { recursive: true });
		// Write beside, then rename: a crash midway can't damage the saved chat.
		const temporary = `${file}.tmp`;
		await fs.writeFile(temporary, JSON.stringify(chat), { mode: 0o600 });
		await fs.rename(temporary, file);
	}
}
