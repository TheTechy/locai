/**
 * Shared pieces for the tool executors: result helpers, argument parsing,
 * the workspace path check, and the chat-panel cards a tool can show.
 */

import * as vscode from 'vscode';
import { ToolCall, ToolResult } from '@locai/core';
import type { CommandResult } from '../commandRunner';
import { UnsavedFile, unsavedReason } from '../unsavedChanges';
import { resolveInsideRoot } from '../workspacePaths';

/** Something a tool wants to do that is the user's decision. */
export interface ApprovalRequest {
	callId: string;
	/** 'file' = a change to workspace files, shown as a diff. */
	kind: 'file' | 'command';
	toolName: string;
	/** What it acts on: the path, or the folder a command runs in. */
	label: string;
	/** The files it changes, as absolute paths; empty for a command. */
	paths: string[];
	/** Exactly what will happen: the diff, or the command. */
	preview: string;
	/** Why this one deserves a second look; the user then has to confirm it. */
	warning?: string;
}

/**
 * What tools need from the chat panel. Implemented by the extension, so the
 * tools never talk to the webview directly.
 */
export interface ToolUi {
	/**
	 * Whether the tool may go ahead. Every action that needs permission comes
	 * through here; the permission mode decides whether the user is asked.
	 */
	requestApproval(request: ApprovalRequest): Promise<boolean>;
	/** Shows a running command's output so far, on its approval card. */
	showCommandOutput(callId: string, output: string): void;
	/** Shows how the command ended. */
	showCommandEnd(callId: string, result: CommandResult): void;
	/** Shows a question card; resolves with the user's answer. */
	askUser(callId: string, question: string, options: string[]): Promise<string>;
	/** Settles any card waiting on `callId` as declined / unanswered. */
	cancel(callId: string): void;
}

/** `signal` aborts when the user cancels; open cards are settled for the tool. */
export type ToolHandler = (call: ToolCall, ui: ToolUi, signal: AbortSignal) => Promise<ToolResult>;

export function ok(call: ToolCall, content: string): ToolResult {
	return { callId: call.id, name: call.name, content, isError: false };
}

export function fail(call: ToolCall, content: string): ToolResult {
	return { callId: call.id, name: call.name, content, isError: true };
}

/**
 * The call's JSON arguments as an object, or null if they aren't valid JSON
 * or aren't an object. An empty arguments string counts as `{}`.
 */
export function parseArgs<T extends object>(call: ToolCall): T | null {
	try {
		const parsed: unknown = JSON.parse(call.arguments || '{}');
		return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as T) : null;
	} catch {
		return null;
	}
}

export function describeError(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/**
 * Resolves a model-supplied path against the workspace folder, refusing
 * anything outside it. Returns an error result when unusable.
 */
export function resolveWorkspacePath(
	call: ToolCall,
	rawPath: unknown
): { target?: string; error?: ToolResult } {
	const folder = vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		return { error: fail(call, 'No workspace folder is open; cannot resolve a file path.') };
	}
	if (typeof rawPath !== 'string' || !rawPath.trim()) {
		return { error: fail(call, `${call.name} requires a non-empty "path" argument.`) };
	}
	// Symlinks are resolved before checking, so a link inside the workspace
	// can't be used to reach files outside it.
	const target = resolveInsideRoot(folder.uri.fsPath, rawPath);
	if (target === null) {
		return { error: fail(call, `Refusing to access outside the workspace: ${rawPath}`) };
	}
	return { target };
}

/** The files with unsaved changes in the editor. */
export function unsavedFiles(): UnsavedFile[] {
	return [
		...vscode.workspace.textDocuments
			.filter((doc) => doc.isDirty && doc.uri.scheme === 'file')
			.map((doc) => ({ path: doc.uri.fsPath, text: doc.getText() })),
		...vscode.workspace.notebookDocuments
			.filter((doc) => doc.isDirty && doc.uri.scheme === 'file')
			.map((doc) => ({ path: doc.uri.fsPath })),
	];
}

/**
 * An error result if the user has unsaved changes in `target`, or inside it if
 * it's a folder. Check before asking for approval, and again just before
 * changing anything, as the user can type while a card is open.
 */
export function refuseIfUnsaved(call: ToolCall, target: string): ToolResult | null {
	const reason = unsavedReason(unsavedFiles(), target);
	return reason === null ? null : fail(call, reason);
}
