/**
 * Requests waiting on the user (diff approvals, ask_user answers), keyed by
 * tool call id. No vscode import, so it can be tested outside the IDE.
 */
export class PendingRequests<T> {
	private readonly pending = new Map<string, (value: T) => void>();

	/** `fallback` is what a cancelled request resolves with. */
	constructor(private readonly fallback: T) {}

	/** Resolves when `id` is settled or cancelled. */
	wait(id: string): Promise<T> {
		return new Promise((resolve) => this.pending.set(id, resolve));
	}

	/**
	 * Resolves `id` with the user's response. Ignored if `id` is not pending,
	 * e.g. a click on a card whose request was already cancelled.
	 */
	settle(id: string, value: T): void {
		const resolve = this.pending.get(id);
		if (!resolve) return;
		this.pending.delete(id);
		resolve(value);
	}

	cancel(id: string): void {
		this.settle(id, this.fallback);
	}

	cancelAll(): void {
		for (const id of [...this.pending.keys()]) this.cancel(id);
	}
}
