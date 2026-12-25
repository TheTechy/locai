import * as vscode from 'vscode';
import type { Attachment } from '@locai/core';
import { describeEditorContext, EditorContext } from './editorContext';

/** Real files and unsaved new ones; not output logs, git versions, etc. */
const SCHEMES = ['file', 'untitled'];

/**
 * Remembers the file the user was last in, and what they had selected.
 * VS Code reports no active editor while the chat panel has focus, which is
 * exactly when this is needed.
 */
export class EditorTracker implements vscode.Disposable {
	private last: { document: vscode.TextDocument; selection: vscode.Selection } | null = null;
	private readonly subscriptions: vscode.Disposable[];

	constructor(private readonly onChange: () => void) {
		this.remember(vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0]);
		this.subscriptions = [
			vscode.window.onDidChangeActiveTextEditor((editor) => this.remember(editor)),
			vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => {
				// Ignores editors changing in the background.
				const isCurrent = textEditor.document === this.last?.document;
				if (isCurrent || textEditor === vscode.window.activeTextEditor) this.remember(textEditor);
			}),
			vscode.window.tabGroups.onDidChangeTabs(({ closed }) => {
				if (closed.length > 0) this.forgetIfClosed();
			}),
			// A closing file still counts as visible when its tab closes, so
			// check again once VS Code has caught up.
			vscode.window.onDidChangeVisibleTextEditors(() => this.forgetIfClosed()),
		];
	}

	/** What would be attached now; null if no file is open. */
	current(): EditorContext | null {
		if (!this.last) return null;
		const { document, selection } = this.last;
		return describeEditorContext(vscode.workspace.asRelativePath(document.uri), selection);
	}

	/** The same with its text, unsaved changes included. */
	attachment(): Attachment | null {
		const context = this.current();
		if (!context || !this.last) return null;
		const { document, selection } = this.last;
		return {
			kind: context.kind,
			name: context.name,
			content: document.getText(context.kind === 'selection' ? selection : undefined),
		};
	}

	dispose(): void {
		for (const subscription of this.subscriptions) subscription.dispose();
	}

	private remember(editor: vscode.TextEditor | undefined): void {
		if (!editor || !SCHEMES.includes(editor.document.uri.scheme)) return;
		this.last = { document: editor.document, selection: editor.selection };
		this.onChange();
	}

	private forgetIfClosed(): void {
		if (!this.last) return;
		const { document } = this.last;
		const uri = document.uri.toString();
		const isOpen =
			vscode.window.visibleTextEditors.some((editor) => editor.document === document) ||
			vscode.window.tabGroups.all.some((group) =>
				group.tabs.some((tab) => tabUris(tab).some((tabUri) => tabUri.toString() === uri))
			);
		if (isOpen) return;
		this.last = null;
		this.onChange();
	}
}

/** The text files a tab shows: one, or both sides of a diff. */
function tabUris({ input }: vscode.Tab): vscode.Uri[] {
	if (input instanceof vscode.TabInputText) return [input.uri];
	if (input instanceof vscode.TabInputTextDiff) return [input.original, input.modified];
	return [];
}
