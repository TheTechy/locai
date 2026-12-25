/** A piece of text the user has marked in a chat. */
export interface Bookmark {
	id: string;
	/** Which transcript item it is in. Items are only ever added, so this stays true. */
	item: number;
	/** Where the quote starts in the item's displayed text. */
	start: number;
	/** The marked text exactly as displayed, for finding it again. */
	quote: string;
	/** The marked text with its line breaks, for the bookmark list. */
	text: string;
	/** Milliseconds since the epoch. */
	createdAt: number;
}

/** The list shows a few lines; a whole marked reply needn't be stored twice. */
const TEXT_MAX_LENGTH = 500;

/** Checks a bookmark from the webview or from disk; null if it isn't one. */
export function parseBookmark(value: unknown): Bookmark | null {
	if (typeof value !== 'object' || value === null) return null;
	const b = value as Record<string, unknown>;
	if (typeof b.id !== 'string' || typeof b.quote !== 'string' || typeof b.text !== 'string') return null;
	if (!isCount(b.item) || !isCount(b.start) || !isCount(b.createdAt) || !b.quote.trim()) return null;
	return {
		id: b.id,
		item: b.item,
		start: b.start,
		quote: b.quote,
		text: b.text.trim().slice(0, TEXT_MAX_LENGTH),
		createdAt: b.createdAt,
	};
}

/** Adds a bookmark, unless exactly that text is already marked. */
export function withBookmark(bookmarks: Bookmark[], added: Bookmark): Bookmark[] {
	const exists = bookmarks.some(
		(b) => b.item === added.item && b.start === added.start && b.quote === added.quote
	);
	return exists ? bookmarks : [...bookmarks, added];
}

function isCount(value: unknown): value is number {
	return Number.isInteger(value) && (value as number) >= 0;
}
