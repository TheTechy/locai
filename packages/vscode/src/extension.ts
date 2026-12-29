/**
 * VS Code adapter: thin shell only.
 * Translates IDE events (webview messages, commands, settings) into
 * @locai/core calls, and core events into webview rendering.
 * All thinking stays in core.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as os from 'os';
import * as stream from 'stream';
import * as vscode from 'vscode';
import {
	Attachment,
	ClientSettings,
	conversationTitle,
	conversationToMarkdown,
	isImageUrl,
	LocaiClient,
	shouldAutoCompact,
	testConnection,
	transcriptItems,
} from '@locai/core';
import { Bookmark, parseBookmark } from './bookmarks';
import { ChatStore } from './chatStore';
import { describeConnection } from './connectionReport';
import { EditorTracker } from './editorTracker';
import { INSTRUCTIONS_FILE, ProjectInstructionsResult, readProjectInstructions } from './projectInstructions';
import { PendingRequests } from './pendingRequests';
import { MODES, needsApproval, parseMode, PermissionMode, planRefusal } from './permissionModes';
import { formatReplyStats } from './replyStatsText';
import { contextUsedAfter, cutOffNotice, formatContextUsage } from './contextUsage';
import { parseServerProps, ServerProps } from './serverProps';
import { createToolExecutor, createToolRegistry, ToolUi } from './tools';
import { disabledToolMessage, isToolEnabled } from './toolToggles';

let client: LocaiClient | null = null;
let panel: vscode.WebviewPanel | null = null;

/** Output channel for debugging network/fetch issues. Created lazily. */
let outputChannel: vscode.OutputChannel | null = null;

/**
 * Debug logging: only writes when locai.debug is enabled (default off).
 * Kept for diagnosing connectivity/stream issues without code changes —
 * flip the setting, reproduce, and read the "locai" Output channel.
 */
function log(message: string): void {
	if (!vscode.workspace.getConfiguration('locai').get<boolean>('debug', false)) {
		return;
	}
	if (!outputChannel) {
		outputChannel = vscode.window.createOutputChannel('locai');
	}
	outputChannel.appendLine(`[${new Date().toISOString()}] ${message}`);
}

/**
 * What the server's /props endpoint last said. Kept with its endpoint;
 * null = not yet detected (or detection failed).
 */
let detectedProps: { endpoint: string; props: ServerProps } | null = null;

/** Identifies the panel to VS Code; also in package.json's activationEvents. */
const PANEL_TYPE = 'locai.chat';

let chatStore: ChatStore | null = null;

/** The chat on screen; null until a new chat has its first message. */
let currentChat: { id: string; title: string; bookmarks: Bookmark[] } | null = null;

/** The file the user was last in, offered as an attachment. */
let editorTracker: EditorTracker | null = null;

/** How much the model may do without asking. */
let mode: PermissionMode = 'manual';

/**
 * Where the mode is remembered, per project. Not a setting: a project's own
 * settings file could then loosen it for whoever opens the project.
 */
let modeStorage: vscode.Memento | null = null;
const MODE_KEY = 'permissionMode';

/** The project's AGENTS.md as last read; see refreshProjectInstructions. */
let projectInstructions: ProjectInstructionsResult = {};

/** Reopening the last chat; set on first use so it happens once per session. */
let restoring: Promise<void> | null = null;

/** Tokens the current conversation occupies; undefined = not reported. */
let contextUsed: number | undefined = 0;

/**
 * The chat whose automatic compacting was stopped or failed. It isn't tried
 * again there, or every message would run into it and never be sent.
 */
let autoCompactGaveUpOn: string | undefined;

/**
 * Approvals awaiting the user's click, keyed by callId.
 * The webview's 'approvalResponse' message settles them; a cancelled one counts
 * as rejected. Kept module-level so the message handler can reach it.
 */
const pendingApprovals = new PendingRequests<boolean>(false);

/**
 * ask_user prompts awaiting an answer from the inline card, keyed by callId.
 * The webview's 'askUserResponse' message settles them; a cancelled one
 * resolves with an empty answer.
 */
const pendingUserPrompts = new PendingRequests<string>('');

/** The chat-panel cards tools can show, backed by the pending maps above. */
const toolUi: ToolUi = {
	requestApproval(request) {
		const automatic = !needsApproval(mode, request);
		const approved = automatic ? Promise.resolve(true) : pendingApprovals.wait(request.callId);
		// Shown either way, so the user can always see what was changed.
		panel?.webview.postMessage({ type: 'approval', ...request, automatic });
		return approved;
	},
	showCommandOutput(callId, output) {
		panel?.webview.postMessage({ type: 'commandOutput', callId, output });
	},
	showCommandEnd(callId, result) {
		panel?.webview.postMessage({ type: 'commandEnd', callId, result });
	},
	askUser(callId, question, options) {
		const answer = pendingUserPrompts.wait(callId);
		panel?.webview.postMessage({ type: 'askUser', callId, question, options });
		return answer;
	},
	cancel(callId) {
		pendingApprovals.cancel(callId);
		pendingUserPrompts.cancel(callId);
	},
};

export function activate(context: vscode.ExtensionContext): void {
	chatStore = openChatStore(context);
	modeStorage = context.workspaceState;
	mode = parseMode(modeStorage.get(MODE_KEY));
	editorTracker = new EditorTracker(postEditorContext);
	context.subscriptions.push(editorTracker);
	context.subscriptions.push(
		vscode.commands.registerCommand('locai.openChat', () =>
			openChat(context)
		),
		vscode.commands.registerCommand('locai.clearConversation', () => startNewChat()),
		vscode.commands.registerCommand('locai.cancelRequest', () => {
			client?.cancel();
		}),
		vscode.commands.registerCommand('locai.testConnection', () => runConnectionTest())
	);

	// Rebuilds the panel if it was open when VS Code last closed. Needs the
	// matching onWebviewPanel activation event in package.json.
	context.subscriptions.push(
		vscode.window.registerWebviewPanelSerializer(PANEL_TYPE, {
			async deserializeWebviewPanel(restored) {
				// Opened by hand before VS Code got to restoring it: keep that one.
				if (panel) restored.dispose();
				else setUpPanel(context, restored);
			},
		})
	);

	// Re-apply settings (endpoint/model/system prompt) when they change.
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (e.affectsConfiguration('locai')) {
				applySettings();
				panel?.webview.postMessage({ type: 'settingsChanged' });
				postStatus();
				// Endpoint may have changed: re-detect against the new URL.
				void detectServerProps();
			}
			// A new endpoint gets checked straight away, so a typo shows up
			// now rather than on the next message.
			if (e.affectsConfiguration('locai.endpoint')) {
				void runConnectionTest();
			}
		})
	);
}

export async function deactivate(): Promise<void> {
	// Ends a reply in progress, which saves what there is of it.
	await client?.clearHistory();
	await chatStore?.idle();
	client = null;
	panel = null;
}

function openChat(context: vscode.ExtensionContext): void {
	if (panel) {
		// Wherever the user has moved it to.
		panel.reveal();
		return;
	}
	setUpPanel(
		context,
		vscode.window.createWebviewPanel(PANEL_TYPE, 'locai', vscode.ViewColumn.Two, {
			retainContextWhenHidden: true,
		})
	);
}

/** Fills in a panel, new or restored, and connects it to the client. */
function setUpPanel(context: vscode.ExtensionContext, created: vscode.WebviewPanel): void {
	panel = created;
	panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'icon.png');
	panel.webview.options = {
		enableScripts: true,
		localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
	};
	panel.webview.html = renderWebviewHtml(
		panel.webview,
		context.extensionUri
	);

	panel.onDidDispose(() => {
		panel = null;
		client?.cancel();
		pendingApprovals.cancelAll();
		pendingUserPrompts.cancelAll();
	});

	panel.webview.onDidReceiveMessage(async (msg) => {
		switch (msg.type) {
			case 'ready':
				log('Webview ready');
				ensureClient();
				applySettings();
				void detectServerProps();
				postEditorContext();
				postMode();
				restoring ??= restoreLastChat().catch((err) =>
					postNotice(`Your last chat could not be reopened: ${errorText(err)}`)
				);
				await restoring;
				postChat();
				await showErrors(postPromptHistory());
				break;
			case 'send':
				// A quick first message belongs in the reopened chat, not before it.
				await restoring;
				await handleSend(
					String(msg.text ?? ''),
					Array.isArray(msg.attachments) ? msg.attachments : []
				);
				break;
			case 'cancel':
				client?.cancel();
				break;
			case 'newChat':
				await startNewChat();
				break;
			case 'listChats':
				await showErrors(postChatList());
				break;
			case 'openChat':
				await showErrors(openSavedChat(String(msg.id ?? '')));
				break;
			case 'renameChat':
				await showErrors(renameChat(String(msg.id ?? ''), String(msg.title ?? '')));
				break;
			case 'deleteChat':
				await showErrors(deleteChat(String(msg.id ?? '')));
				break;
			case 'addBookmark':
				await showErrors(addBookmark(msg.bookmark));
				break;
			case 'removeBookmark':
				await showErrors(removeBookmark(String(msg.chatId || currentChat?.id), String(msg.id ?? '')));
				break;
			case 'listBookmarks':
				await showErrors(postBookmarkList());
				break;
			case 'openBookmark':
				await showErrors(openBookmark(String(msg.chatId ?? ''), String(msg.id ?? '')));
				break;
			case 'action':
				await runAction(String(msg.action ?? ''));
				break;
			case 'setMode':
				await setMode(parseMode(msg.mode));
				break;
			case 'attachEditorContext':
				attachEditorContext();
				break;
			case 'editPrompt':
				await vscode.commands.executeCommand('workbench.action.openSettings', 'locai.systemPrompt');
				break;
			case 'openInstructions':
				await openInstructions();
				break;
			case 'openSettings':
				await vscode.commands.executeCommand(
					'workbench.action.openSettings',
					`@ext:${context.extension.id}`
				);
				break;
			case 'approvalResponse':
				pendingApprovals.settle(String(msg.callId ?? ''), msg.approved === true);
				break;
			case 'askUserResponse':
				pendingUserPrompts.settle(String(msg.callId ?? ''), String(msg.answer ?? ''));
				break;
		}
	});
}

// ---- permission mode ----------------------------------------------------------

/** Takes effect at once: also for the rest of a reply in progress. */
async function setMode(chosen: PermissionMode): Promise<void> {
	mode = chosen;
	applySettings();
	postMode();
	await modeStorage?.update(MODE_KEY, mode);
}

function postMode(): void {
	panel?.webview.postMessage({ type: 'mode', mode, modes: MODES });
}

// ---- open file or selection ---------------------------------------------------

/** Tells the panel which file or selection it can offer to attach. */
function postEditorContext(): void {
	panel?.webview.postMessage({ type: 'editorContext', context: editorTracker?.current() ?? null });
}

/** Hands the panel the offered text, to send with the next message. */
function attachEditorContext(): void {
	const attachment = editorTracker?.attachment();
	if (!attachment) return;
	panel?.webview.postMessage({
		type: 'attach',
		attachment: { ...attachment, size: Buffer.byteLength(attachment.content) },
	});
}

// ---- saved chats -------------------------------------------------------------

/**
 * This project's chats. VS Code gives each workspace its own storage folder,
 * outside the project; windows with no folder open share one list.
 */
function openChatStore(context: vscode.ExtensionContext): ChatStore {
	const base = context.storageUri ?? vscode.Uri.joinPath(context.globalStorageUri, 'no-folder');
	return new ChatStore(vscode.Uri.joinPath(base, 'chats').fsPath, (file, reason) =>
		log(`Skipped saved chat ${file}: ${reason}`)
	);
}

/** Saves the chat on screen. Called when a turn ends, so history is complete. */
function saveCurrentChat(): void {
	const conversation = client!.getConversation();
	postItemCount();
	if (conversation.history.length === 0) {
		// The first message failed, so there is no chat after all.
		currentChat = null;
		postTitle();
		return;
	}
	currentChat ??= newChatInfo(firstMessageTitle());
	chatStore!
		.save({ ...currentChat, updatedAt: Date.now(), conversation, contextUsed })
		.catch((err) => postNotice(`This chat could not be saved: ${errorText(err)}`));
}

function newChatInfo(title: string): NonNullable<typeof currentChat> {
	return { id: crypto.randomUUID(), title, bookmarks: [] };
}

function firstMessageTitle(): string {
	const first = client!.getTranscript()[0];
	return conversationTitle(first.source?.text ?? first.content, first.source?.attachmentNames);
}

/** Leaves the current chat, which is already saved, for an empty one. */
async function startNewChat(): Promise<void> {
	cancelPendingCards();
	// Ends any reply in progress first, so it is saved with the old chat.
	await client?.clearHistory();
	currentChat = null;
	contextUsed = 0;
	postChat();
}

async function openSavedChat(id: string): Promise<void> {
	if (id === currentChat?.id) return;
	const chat = await chatStore!.load(id);
	if (!chat) {
		postNotice('That chat could not be opened. It may be damaged or deleted.');
		return;
	}
	cancelPendingCards();
	await client!.loadConversation(chat.conversation);
	currentChat = { id: chat.id, title: chat.title, bookmarks: chat.bookmarks };
	contextUsed = chat.contextUsed;
	postChat();
}

async function renameChat(id: string, title: string): Promise<void> {
	const trimmed = title.trim();
	if (trimmed) {
		if (id === currentChat?.id) {
			currentChat.title = trimmed;
			postTitle();
		}
		await chatStore!.rename(id, trimmed);
	}
	await postChatList();
}

async function deleteChat(id: string): Promise<void> {
	// Leaving the chat first saves it, so the delete has to come after.
	if (id === currentChat?.id) await startNewChat();
	await chatStore!.remove(id);
	await postChatList();
	// Its prompts go with it.
	await postPromptHistory();
}

// ---- bookmarks ---------------------------------------------------------------

async function addBookmark(value: unknown): Promise<void> {
	const bookmark = parseBookmark({ ...(value as object), id: crypto.randomUUID(), createdAt: Date.now() });
	const chat = currentChat;
	if (!bookmark || !chat) return;
	chat.bookmarks = await chatStore!.addBookmark(chat.id, bookmark);
	postBookmarks();
}

async function removeBookmark(chatId: string, id: string): Promise<void> {
	const left = await chatStore!.removeBookmark(chatId, id);
	if (chatId === currentChat?.id) {
		currentChat.bookmarks = left;
		postBookmarks();
	}
	await postBookmarkList();
}

/** Opens the bookmark's chat, if it isn't open already, and scrolls to the text. */
async function openBookmark(chatId: string, id: string): Promise<void> {
	await openSavedChat(chatId);
	if (chatId === currentChat?.id) panel?.webview.postMessage({ type: 'revealBookmark', id });
}

/** The open chat's bookmarks, for highlighting. */
function postBookmarks(): void {
	panel?.webview.postMessage({ type: 'bookmarks', bookmarks: currentChat?.bookmarks ?? [] });
}

/** Every bookmark in this project, newest first. */
async function postBookmarkList(): Promise<void> {
	const chats = await chatStore!.list();
	const bookmarks = chats
		.flatMap((chat) =>
			chat.bookmarks.map(({ id, text, createdAt }) => ({
				id,
				text,
				createdAt,
				chatId: chat.id,
				chatTitle: chat.title,
			}))
		)
		.sort((a, b) => b.createdAt - a.createdAt);
	panel?.webview.postMessage({ type: 'bookmarkList', bookmarks });
}

function itemCount(): number {
	return transcriptItems(client!.getTranscript()).length;
}

/**
 * Tells the panel how many messages were kept. Anything shown beyond that
 * (e.g. a failed message) isn't in the chat, so can't be bookmarked.
 */
function postItemCount(): void {
	panel?.webview.postMessage({ type: 'itemCount', count: itemCount() });
}

/** Reopens the project's most recent chat, once per session. */
async function restoreLastChat(): Promise<void> {
	const [latest] = await chatStore!.list();
	if (latest) await openSavedChat(latest.id);
}

function cancelPendingCards(): void {
	pendingApprovals.cancelAll();
	pendingUserPrompts.cancelAll();
}

/** Redraws the panel with the current chat. */
function postChat(): void {
	const items = transcriptItems(client!.getTranscript()).map((item) =>
		item.kind === 'assistant' && item.stats ? { ...item, stats: formatReplyStats(item.stats) } : item
	);
	panel?.webview.postMessage({ type: 'chat', items });
	postBookmarks();
	postTitle();
	postStatus();
}

function postTitle(): void {
	panel?.webview.postMessage({ type: 'title', title: currentChat?.title ?? 'New chat' });
}

async function postChatList(): Promise<void> {
	const chats = (await chatStore!.list()).map(({ bookmarks, ...chat }) => ({
		...chat,
		bookmarkCount: bookmarks.length,
	}));
	panel?.webview.postMessage({ type: 'chatList', chats, currentId: currentChat?.id });
}

/** Earlier prompts in this project, for the arrow keys. The panel adds new ones itself. */
async function postPromptHistory(): Promise<void> {
	panel?.webview.postMessage({ type: 'promptHistory', prompts: await chatStore!.prompts() });
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Runs an action chosen from the panel's '/' menu (see media/slashMenu.js). */
async function runAction(action: string): Promise<void> {
	ensureClient();
	switch (action) {
		case 'clear':
			await startNewChat();
			break;
		case 'compact':
			await compactConversation({ automatic: false });
			break;
		case 'export':
			await exportConversation();
			break;
		case 'prompt':
			await postPrompt();
			break;
	}
}

/** Reports a failed saved-chat operation in the panel. */
async function showErrors(work: Promise<void>): Promise<void> {
	try {
		await work;
	} catch (err) {
		log(`Saved chats: ${errorText(err)}`);
		postNotice(`Something went wrong with your saved chats: ${errorText(err)}`);
	}
}

/** Shows a line from locai itself in the panel, keeping the user's focus there. */
function postNotice(text: string): void {
	panel?.webview.postMessage({ type: 'notice', text });
}

/**
 * Re-reads AGENTS.md, so edits to it apply from the next message. A problem
 * with it is reported once, not on every message.
 */
async function refreshProjectInstructions(): Promise<void> {
	const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	const previousProblem = projectInstructions.problem;
	projectInstructions = root ? await readProjectInstructions(root) : {};
	const { problem } = projectInstructions;
	if (problem && problem !== previousProblem) postNotice(problem);
	client!.updateSettings(clientSettings());
}

/** Shows the system prompt in the panel, exactly as the model gets it. */
async function postPrompt(): Promise<void> {
	await refreshProjectInstructions();
	const { instructions, problem } = projectInstructions;
	panel?.webview.postMessage({
		type: 'prompt',
		text: client!.getSystemPrompt(),
		status:
			problem ??
			(instructions
				? `Includes this project’s ${INSTRUCTIONS_FILE}.`
				: `This project has no ${INSTRUCTIONS_FILE}. Add one to its top folder to give the model project instructions.`),
		instructionsFile: instructions ? INSTRUCTIONS_FILE : undefined,
	});
}

async function openInstructions(): Promise<void> {
	const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
	if (!folder) return;
	try {
		await vscode.window.showTextDocument(vscode.Uri.joinPath(folder, INSTRUCTIONS_FILE));
	} catch (err) {
		postNotice(`${INSTRUCTIONS_FILE} could not be opened: ${errorText(err)}`);
	}
}

/** Resolves to whether the conversation was compacted. */
async function compactConversation(options: { automatic: boolean }): Promise<boolean> {
	if (client!.getHistory().length === 0) {
		postNotice('There is no conversation to compact yet.');
		return false;
	}
	// The summary streams into the panel like any reply, below a divider.
	const item = itemCount();
	panel?.webview.postMessage({ type: 'compactStart', automatic: options.automatic });
	// The divider is an item too, so the summary comes after it.
	panel?.webview.postMessage({ type: 'streamStart', item: item + 1 });
	const compacted = await client!.compact();
	if (!compacted) postItemCount();
	panel?.webview.postMessage({ type: 'compactEnd', compacted });
	return compacted;
}

/**
 * Compacts a nearly full chat before the next message. Resolves to whether to
 * go on and send it: not if compacting was stopped or failed.
 */
async function autoCompact(): Promise<boolean> {
	const cfg = readSettings();
	const chatId = currentChat?.id;
	if (chatId !== undefined && chatId === autoCompactGaveUpOn) return true;
	if (!shouldAutoCompact(contextUsed, resolveContextWindow(cfg), cfg.autoCompactAt)) return true;

	log(`Compacting automatically: ${contextUsed} tokens used`);
	if (await compactConversation({ automatic: true })) return true;
	autoCompactGaveUpOn = chatId;
	return false;
}

async function exportConversation(): Promise<void> {
	const transcript = client!.getTranscript();
	if (transcript.length === 0) {
		postNotice('There is no conversation to export yet.');
		return;
	}
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, '0');
	const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
	const folder = vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(os.homedir());
	const target = await vscode.window.showSaveDialog({
		defaultUri: vscode.Uri.joinPath(folder, `locai-conversation-${date}.md`),
		filters: { Markdown: ['md'] },
	});
	if (!target) return;
	try {
		const markdown = conversationToMarkdown(transcript, { model: modelLabel(readSettings().model), date });
		await vscode.workspace.fs.writeFile(target, Buffer.from(markdown, 'utf8'));
		postNotice(`Exported to ${vscode.workspace.asRelativePath(target)}`);
	} catch (err) {
		postNotice(`Export failed: ${errorText(err)}`);
	}
}

function ensureClient(): void {
	if (client) return;
	const settings = clientSettings();
	log(`Creating client: endpoint=${settings.endpoint} model=${settings.model}`);
	client = new LocaiClient({
		...settings,
		// The extension host's bundled fetch hangs on some LAN connections
		// (see nodeHttpFetch). Route through the Node-http shim instead.
		fetch: nodeHttpFetch(15_000),
		onListenerError: (err) =>
			log(`Event listener threw: ${err instanceof Error ? err.stack ?? err.message : String(err)}`),
	});

	// Offer the file tools and run their calls through the loop in core.
	client.setTools(createToolRegistry(toolRefusal));
	client.setToolExecutor(createToolExecutor(toolUi, toolRefusal));

	// Core events -> webview rendering. This is pure translation; no logic.
	client.on('token', (e) => {
		if (e.type === 'token') {
			panel?.webview.postMessage({ type: 'token', token: e.token });
		}
	});
	client.on('reasoning', (e) => {
		if (e.type === 'reasoning') {
			panel?.webview.postMessage({ type: 'reasoning', token: e.token });
		}
	});
	client.on('toolCall', (e) => {
		if (e.type === 'toolCall') {
			if (!vscode.workspace.getConfiguration('locai').get<boolean>('showToolCalls', false)) return;
			// Core already accumulates deltas; forward snapshots so the
			// UI streams progressively.
			panel?.webview.postMessage({
				type: 'toolCall',
				id: e.id,
				name: e.name,
				arguments: e.arguments,
				done: false,
			});
		}
	});
	client.on('toolResult', (e) => {
		if (e.type === 'toolResult') {
			// Sent whatever the setting, so a card already on screen still
			// finishes if the setting is turned off. Without a card, the panel ignores it.
			panel?.webview.postMessage({
				type: 'toolResult',
				id: e.result.callId,
				name: e.result.name,
				content: e.result.content,
				isError: e.result.isError,
			});
		}
	});
	client.on('done', (e) => {
		if (e.type === 'done') {
			contextUsed = contextUsedAfter(e.usage, contextUsed);
			postStatus();
			const { stats } = e.message;
			panel?.webview.postMessage({ type: 'streamEnd', stats: stats && formatReplyStats(stats) });
			if (e.cutOff) postNotice(cutOffNotice(readSettings().maxTokens));
		}
	});
	client.on('settled', (e) => {
		if (e.type === 'settled') {
			if (e.compacted) {
				// The smaller size isn't known until the server counts the next request.
				contextUsed = undefined;
				autoCompactGaveUpOn = undefined;
				postStatus();
			}
			saveCurrentChat();
		}
	});
	client.on('error', (e) => {
		if (e.type === 'error') {
			log(`Core error: ${e.error.message}`);
			panel?.webview.postMessage({
				type: 'error',
				message: e.error.message,
			});
			panel?.webview.postMessage({ type: 'streamEnd' });
		}
	});
}

/** Applies the current settings to the client, keeping the conversation. */
function applySettings(): void {
	ensureClient();
	client!.updateSettings(clientSettings());
	// Tool toggles take effect on the next request too.
	client!.setTools(createToolRegistry(toolRefusal));
}

/** Why the model may not use the named tool: turned off in locai.tools, or not for planning. */
function toolRefusal(name: string): string | null {
	if (!isToolEnabled(vscode.workspace.getConfiguration('locai').get('tools'), name)) {
		return disabledToolMessage(name);
	}
	return mode === 'plan' ? planRefusal(name) : null;
}

/** The request settings core needs, from the user's locai settings. */
function clientSettings(): ClientSettings {
	const cfg = readSettings();
	return {
		endpoint: cfg.endpoint,
		model: cfg.model,
		// Empty means "use core's default prompt".
		systemPrompt: cfg.systemPrompt || undefined,
		projectInstructions: projectInstructions.instructions,
		planMode: mode === 'plan',
		acceptsImages: serverProps(cfg.endpoint).acceptsImages,
		temperature: cfg.temperature,
		maxTokens: cfg.maxTokens,
		// The settings UI enforces a whole number >= 1, but settings.json
		// can be edited by hand.
		maxToolIterations:
			Number.isInteger(cfg.maxToolIterations) && cfg.maxToolIterations >= 1
				? cfg.maxToolIterations
				: DEFAULT_MAX_TOOL_ITERATIONS,
	};
}

/**
 * Checks the configured endpoint and tells the user the result: the loaded
 * model on success (offering to use it if locai.model differs), or the
 * reason and a way to the setting on failure.
 */
async function runConnectionTest(): Promise<void> {
	const cfg = readSettings();
	const result = await testConnection({ endpoint: cfg.endpoint, fetch: nodeHttpFetch(5000) });
	const report = describeConnection(result, cfg.model);
	log(`Connection test: ${report.message}`);

	if (!report.ok) {
		const choice = await vscode.window.showErrorMessage(report.message, 'Open Settings');
		if (choice === 'Open Settings') {
			await vscode.commands.executeCommand('workbench.action.openSettings', 'locai.endpoint');
		}
		return;
	}
	if (!report.suggestedModel) {
		void vscode.window.showInformationMessage(report.message);
		return;
	}
	const useLabel = `Use ${report.suggestedModel}`;
	const choice = await vscode.window.showWarningMessage(report.message, useLabel);
	if (choice === useLabel) {
		await vscode.workspace
			.getConfiguration('locai')
			.update('model', report.suggestedModel, vscode.ConfigurationTarget.Global);
	}
}

/** The model's name for display. */
function modelLabel(model: string): string {
	return model || 'Default model';
}

/** Pushes the composer's model name and token usage, and what to show, to the webview. */
function postStatus(): void {
	const cfg = readSettings();
	panel?.webview.postMessage({
		type: 'status',
		model: modelLabel(cfg.model),
		tokens: formatContextUsage(contextUsed, resolveContextWindow(cfg)),
		showReplyStats: cfg.showReplyStats,
	});
}

/**
 * Resolves the context window to display: settings value wins when set;
 * otherwise use the last /props detection for the current endpoint, or 0
 * (hidden) while detection is pending/failed.
 */
function resolveContextWindow(cfg: ReturnType<typeof readSettings>): number {
	if (cfg.contextWindow > 0) return cfg.contextWindow;
	return serverProps(cfg.endpoint).contextWindow ?? 0;
}

/** What is known about the server at this endpoint; empty if nothing is. */
function serverProps(endpoint: string): ServerProps {
	return detectedProps?.endpoint === endpoint ? detectedProps.props : {};
}

/**
 * Asks the llama.cpp server's /props endpoint for its context size, for the
 * composer, and whether its model can see images. The base URL is derived
 * from the configured endpoint (strip any OpenAI-compatible path, mount
 * /props on the root). Asked before every message, as a restarted server may
 * have a new size or model. If there is no answer, the last known size stays.
 */
async function detectServerProps(): Promise<void> {
	const { endpoint } = readSettings();
	const propsUrl = toPropsUrl(endpoint);
	if (!propsUrl) return;

	log(`Detecting server properties: GET ${propsUrl}`);
	let detected: ServerProps = {};
	try {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 5000);
		try {
			const res = await nodeHttpFetch(5000)(propsUrl, { signal: controller.signal });
			if (res.ok) detected = parseServerProps(await res.json());
			else log(`Props detection failed: HTTP ${res.status}`);
		} finally {
			clearTimeout(timer);
		}
	} catch (err) {
		log(`Props detection error: ${err instanceof Error ? err.message : String(err)}`);
	}

	log(`Server properties: ${JSON.stringify(detected)}`);
	const contextWindow = detected.contextWindow ?? serverProps(endpoint).contextWindow;
	detectedProps = { endpoint, props: { ...detected, contextWindow } };
	client?.updateSettings(clientSettings());
	postStatus();
}

/**
 * Derives the /props URL from a configured endpoint. Accepts either the
 * full chat-completions URL or a base URL; always mounts /props on the
 * server root (llama.cpp serves it there, not under /v1).
 */
function toPropsUrl(endpoint: string): string | null {
	try {
		const url = new URL(endpoint);
		url.pathname = '/props';
		url.search = '';
		return url.toString();
	} catch {
		return null; // Malformed endpoint; nothing to query.
	}
}

/**
 * fetch() replacement built on Node's http/https modules.
 *
 * The extension host's bundled fetch (undici under Electron/Node v24) hangs
 * forever on some LAN connections and ignores AbortController — verified
 * with activation probes on 2026-12-17: http.get reached the server in
 * ~50ms while fetch never settled and no timeout could reject it. This
 * shim uses raw sockets, honours abort signals, and returns a standard
 * Response so @locai/core stays transport-agnostic. Adapter-only.
 *
 * timeoutMs bounds time-to-response-headers only (0 = unbounded); once
 * headers arrive the body stream is untouched, so slow generations are
 * never cut short.
 */
function nodeHttpFetch(timeoutMs = 0): typeof fetch {
	return function nodeFetch(input: unknown, init?: RequestInit): Promise<Response> {
		const href =
			typeof input === 'string'
				? input
				: input instanceof URL
					? input.href
					: String((input as { url?: string })?.url ?? input);
		const url = new URL(href);
		const isHttps = url.protocol === 'https:';
		const mod = isHttps ? https : http;
		const body = typeof init?.body === 'string' ? init.body : undefined;

		const headers: Record<string, string> = {};
		const rawHeaders = init?.headers;
		if (rawHeaders) {
			if (Array.isArray(rawHeaders)) {
				for (const [k, v] of rawHeaders) headers[k] = String(v);
			} else if (rawHeaders instanceof Headers) {
				rawHeaders.forEach((v, k) => (headers[k] = v));
			} else {
				for (const [k, v] of Object.entries(rawHeaders)) {
					if (v !== undefined) headers[k] = String(v);
				}
			}
		}
		if (
			body !== undefined &&
			!Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')
		) {
			headers['Content-Length'] = String(Buffer.byteLength(body));
		}

		return new Promise<Response>((resolve, reject) => {
			let settled = false;
			const timer =
				timeoutMs > 0
					? setTimeout(() => {
						if (!settled) {
							req.destroy(
								new Error(
									`Request to ${href} timed out after ${timeoutMs / 1000}s`
								)
							);
						}
					}, timeoutMs)
					: undefined;

			const req = mod.request(
				{
					hostname: url.hostname,
					port: url.port || (isHttps ? 443 : 80),
					path: url.pathname + url.search,
					method: init?.method ?? 'GET',
					headers,
				},
				(res) => {
					settled = true;
					if (timer) clearTimeout(timer);
					const responseHeaders = new Headers();
					for (const [k, v] of Object.entries(res.headers)) {
						if (v === undefined) continue;
						if (Array.isArray(v)) {
							for (const item of v) responseHeaders.append(k, item);
						} else {
							responseHeaders.set(k, v);
						}
					}
					resolve(
						new Response(stream.Readable.toWeb(res) as ReadableStream<Uint8Array>, {
							status: res.statusCode ?? 200,
							statusText: res.statusMessage ?? '',
							headers: responseHeaders,
						})
					);
				}
			);

			const signal = init?.signal;
			const onAbort = () => req.destroy(new Error('Request aborted'));
			if (signal) {
				if (signal.aborted) onAbort();
				else signal.addEventListener('abort', onAbort, { once: true });
			}
			req.on('error', (err) => {
				settled = true;
				if (timer) clearTimeout(timer);
				signal?.removeEventListener('abort', onAbort);
				reject(err);
			});

			if (body !== undefined) req.write(body);
			req.end();
		});
	} as typeof fetch;
}

/**
 * Repo-overview style prompts need more than core's default of 5 tool-call
 * rounds; 12 leaves headroom while still stopping runaway loops, such as a
 * model retrying a move whose destination exists. Matches the
 * locai.maxToolIterations default in package.json.
 */
const DEFAULT_MAX_TOOL_ITERATIONS = 12;

function readSettings() {
	const cfg = vscode.workspace.getConfiguration('locai');
	return {
		endpoint: cfg.get<string>('endpoint', 'http://localhost:8080'),
		model: cfg.get<string>('model', ''),
		systemPrompt: cfg.get<string>('systemPrompt', ''),
		temperature: cfg.get<number>('temperature', 0.7),
		maxTokens: cfg.get<number>('maxTokens', 0),
		maxToolIterations: cfg.get<number>('maxToolIterations', DEFAULT_MAX_TOOL_ITERATIONS),
		contextWindow: cfg.get<number>('contextWindow', 0),
		autoCompactAt: cfg.get<number>('autoCompactAt', 85),
		showReplyStats: cfg.get<boolean>('showReplyStats', false),
	};
}

async function handleSend(text: string, attachments: unknown[]): Promise<void> {
	ensureClient();
	const typed = attachments.filter(isAttachment);
	if (!text.trim() && typed.length === 0) return;

	log(`handleSend: ${text.slice(0, 80)}${text.length > 80 ? '…' : ''} (${typed.length} attachments)`);

	await Promise.all([refreshProjectInstructions(), detectServerProps()]);

	const images = typed.filter((a) => a.kind === 'image').map((a) => a.content);
	if (images.length > 0 && serverProps(readSettings().endpoint).acceptsImages === false) {
		panel?.webview.postMessage({ type: 'unsent', text, attachments: typed });
		postNotice(
			"Your message was not sent: the server says its model can't see images. If the model can, restart llama.cpp with its vision file (--mmproj). Otherwise, remove the image."
		);
		return;
	}

	if (!(await autoCompact())) {
		panel?.webview.postMessage({ type: 'unsent', text, attachments: typed });
		postNotice('Your message was not sent. Send it again to carry on without compacting.');
		return;
	}

	const attachmentNames = typed.map((a) => a.name ?? a.kind);
	if (!currentChat) {
		currentChat = newChatInfo(conversationTitle(text, attachmentNames));
		postTitle();
	}

	// Echo the user message (plus attachment names) into the webview immediately.
	const item = itemCount();
	panel?.webview.postMessage({ type: 'userMessage', text, attachmentNames, images, item });
	panel?.webview.postMessage({ type: 'streamStart', item: item + 1 });

	try {
		await client!.send({ text, attachments: typed });
		log('handleSend: send() resolved');
	} catch (err) {
		log(`handleSend: send() threw: ${err instanceof Error ? err.message : String(err)}`);
		throw err;
	}
}

function isAttachment(v: unknown): v is Attachment {
	return (
		typeof v === 'object' &&
		v !== null &&
		typeof (v as Attachment).content === 'string' &&
		((v as Attachment).kind !== 'image' || isImageUrl((v as Attachment).content))
	);
}

// ---- tool execution ---------------------------------------------------------

// ---- edit_file: mutating tool with in-chat diff approval -------------------

function renderWebviewHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri
): string {
	const chatHtmlPath = vscode.Uri.joinPath(extensionUri, 'media', 'chat.html');
	const nonce = getNonce();
	const body = readMediaFile(chatHtmlPath);

	// Inject the webview scripts with a CSP-safe nonce. chat.js must load
	// last: it picks up the others at startup.
	const markdownUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'media', 'markdown.js')
	);
	const slashMenuUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'media', 'slashMenu.js')
	);
	const attachmentsUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'media', 'attachments.js')
	);
	const promptHistoryUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'media', 'promptHistory.js')
	);
	const textAnchorUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'media', 'textAnchor.js')
	);
	const scriptUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'media', 'chat.js')
	);
	const csp = [
		`default-src 'none'`,
		`img-src ${webview.cspSource} data:`,
		`style-src ${webview.cspSource} 'unsafe-inline'`,
		`script-src 'nonce-${nonce}'`,
		`font-src ${webview.cspSource}`,
	].join('; ');

	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>locai</title>
<style>
${readMediaFile(vscode.Uri.joinPath(extensionUri, 'media', 'chat.css'))}
</style>
</head>
<body>
${body}
<script nonce="${nonce}" src="${markdownUri}"></script>
<script nonce="${nonce}" src="${slashMenuUri}"></script>
<script nonce="${nonce}" src="${attachmentsUri}"></script>
<script nonce="${nonce}" src="${promptHistoryUri}"></script>
<script nonce="${nonce}" src="${textAnchorUri}"></script>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function readMediaFile(uri: vscode.Uri): string {
	try {
		// Synchronous read is fine at activation time for small media files.
		return fs.readFileSync(uri.fsPath, 'utf8');
	} catch {
		return `<p>Missing media file: ${uri.fsPath}</p>`;
	}
}

/**
 * Script nonce for the webview's Content-Security-Policy. It must be
 * unpredictable, so it comes from a cryptographic source, not Math.random.
 */
function getNonce(): string {
	return crypto.randomBytes(16).toString('base64');
}
