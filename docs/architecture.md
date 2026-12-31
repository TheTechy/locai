# Architecture

How locai is put together, for anyone who wants to understand or change the code.
To install or use it, start with the [README](../README.md). The rules for
contributing are in [AGENTS.md](../AGENTS.md).

## Overview

locai is a VS Code extension in two packages. **Core** does the thinking: the
conversation, the agent loop and talking to the model. The **adapter** connects core
to VS Code: the chat panel, settings, tools, approvals and saved chats.

```mermaid
flowchart TB
    subgraph vscode["VS Code"]
        panel["<b>Chat panel</b><br/>packages/vscode/media<br/>HTML, CSS and JS in a webview"]
        subgraph host["Extension host"]
            adapter["<b>Adapter</b><br/>packages/vscode/src<br/>settings, tools, approvals, saved chats"]
            core["<b>Core</b><br/>packages/core/src<br/>conversation, prompt, agent loop, streaming"]
        end
    end
    project[("Your project")]
    server["<b>Your model server</b><br/>any OpenAI-compatible server"]

    panel <-->|"messages"| adapter
    adapter -->|"method calls"| core
    core -->|"events and tool calls"| adapter
    adapter <-->|"file tools, commands"| project
    core <-->|"HTTP and SSE, using the<br/>adapter's fetch"| server
```

Three decisions shape the rest:

- **Core knows nothing about VS Code.** It is plain TypeScript with no `vscode`,
  Node-only or DOM imports, so another editor could use it with its own adapter.
- **The model is not trusted.** Everything it asks for is checked by the adapter, and
  changes and commands need the user's approval.
- **Nothing goes through a locai service.** There isn't one. locai only contacts the
  server the user has configured.

## What happens when you send a message

Here is the simplest case: you say "Hi" and the model answers without using a tool. Only
the main steps are shown. In both pictures on this page, "Extension" is the adapter.

![The path of a message. Out: send, handleSend, runTurn, buildSystemPrompt, streamChatCompletion and nodeHttpFetch, to the model server. Back: parseSSE, emit token, postMessage and renderMarkdown. Then finish and saveCurrentChat.](message-flow.webp)

With tools, the middle part repeats until the model has what it needs:

```mermaid
sequenceDiagram
    actor User
    participant Panel
    participant Adapter
    participant Core
    participant Server as Model server

    User->>Panel: Sends a message
    Panel->>Adapter: send
    Adapter->>Adapter: Re-reads AGENTS.md
    Adapter->>Core: client.send()
    loop Until the model stops asking for tools, or the limit is reached
        Core->>Server: System prompt, history and tool list
        Server-->>Core: Text and tool calls, streamed
        Core-->>Panel: token and reasoning events, through the adapter
        opt The model asked for tools
            Core->>Adapter: Runs each call in turn
            opt The tool needs approval
                Adapter->>Panel: Shows the diff or command
                User->>Panel: Accepts or declines
                Panel->>Adapter: approvalResponse
            end
            Adapter-->>Core: Result, or why it was refused
        end
    end
    Core-->>Adapter: done, then settled
    Adapter->>Adapter: Saves the chat
```

This example is a bug fix that went round the loop with `read_file`, `edit_file` and
`terminal`, in Manual mode. The tool boxes show the last of them, `terminal`. A tool that
doesn't need approval goes straight from its handler to doing the work.

![The agent loop. Your message passes through handleSend once, on its way to runTurn. runTurn adds to the chat, streamChatCompletion sends it to the model, and the model picks a tool. toolExecutor runs it, renderApproval waits for the user, and the result goes back to runTurn. When the model asks for no more tools, finish ends the reply.](tool-loop.webp)

The loop is `runTurn` in [client.ts](../packages/core/src/client.ts). Some details matter
if you change it:

- **Tool failures don't end the turn.** Errors, refusals and declined approvals go back
  to the model as results, so it can try something else.
- **Repeated failures are stopped.** A call identical to one that just failed isn't run
  again until another call succeeds. If the model keeps sending it, core asks for an
  answer with tools switched off.
- **The number of rounds is limited** by `locai.maxToolIterations` (12 by default). At
  the limit, core asks once more with tools switched off, so the user still gets an
  answer.
- **History is always left valid.** Every tool call gets a result, even if it is
  "Not run", and a message that never got a reply is removed.
- **Unreadable tool calls are asked for again.** Small models sometimes write a call the
  server can't make sense of. If it says so, as Ollama does, core sends the request
  again, up to twice, before giving up.
- **Unfinished tool calls never run.** If a reply is cut short, its tool calls may have
  incomplete arguments, such as half a file.
- **Images are kept beside the text** and sent with every request until the chat is
  compacted. The panel first makes large ones smaller and small ones bigger, as
  models can miss detail in small images. If the server says its model can't see
  images, earlier ones are replaced with a note so the chat can carry on.
- **One thing changes history at a time.** Sending, compacting and switching chats
  queue behind each other, so a cancelled reply can't end up in the next chat.

### Events

Core reports progress through events, which the adapter turns into panel messages.

| Event | Meaning |
|---|---|
| `token` | Some of the reply |
| `reasoning` | Some of the model's thinking, if the server sends it separately |
| `toolCall` | A tool call, as it streams in |
| `toolResult` | A tool has finished or been refused |
| `done` | The reply ended, was cancelled, or ran out of tokens (`cutOff`) |
| `error` | The request failed, or the server stopped before finishing its reply |
| `settled` | History is complete, so this is when to save |

`settled` follows `done` or `error` after every message. After compacting, it is only
sent if the conversation was replaced.

## Core

| File | What it does |
|---|---|
| [client.ts](../packages/core/src/client.ts) | `LocaiClient`: history, the agent loop, cancelling and compacting |
| [transport.ts](../packages/core/src/transport.ts) | Sends requests and reads the streamed reply |
| [systemPrompt.ts](../packages/core/src/systemPrompt.ts) | Builds the full system prompt |
| [tools.ts](../packages/core/src/tools.ts) | What the model is told about each tool, and most tool limits |
| [conversation.ts](../packages/core/src/conversation.ts) | Titles, the transcript, and checking saved chats |
| [compact.ts](../packages/core/src/compact.ts) | The request for a summary |
| [replyStats.ts](../packages/core/src/replyStats.ts) | Tokens, time and speed of a reply, over all its requests |
| [connection.ts](../packages/core/src/connection.ts) | The connection test |
| [exportMarkdown.ts](../packages/core/src/exportMarkdown.ts) | Markdown export |
| [types.ts](../packages/core/src/types.ts) | Shared types, events and the default prompt |

### The system prompt

The prompt has up to three parts, in this order:

1. The `locai.systemPrompt` setting, or the built-in prompt if that is empty.
2. The project's `AGENTS.md`, if it has one, up to 32,000 characters.
3. The plan mode instructions, if plan mode is on.

It stays the same between requests unless one of those changes. That matters for speed,
because servers such as llama.cpp can reuse the work they did on an unchanged start.
Typing `/prompt` in the chat shows the prompt exactly as it is sent.

### Compacting

`/compact` asks the model to summarise the conversation, and the summary then replaces
the history the model sees. The original messages are kept separately, so the user can
still read, export and save the whole chat. A summary that is stopped, fails or runs out
of room is thrown away, and the conversation stays as it was.

It also happens automatically, when a message is sent and the context is at least
`locai.autoCompactAt` percent full. The summary has to fit in the space left, so the
limit can't be set above 90%. If it doesn't succeed, the message goes back in the box,
and that chat isn't compacted automatically again until `/compact` works. Nothing is
compacted partway through a reply.

## Adapter

[extension.ts](../packages/vscode/src/extension.ts) sets up the panel, passes messages
between it and core, and applies settings. The rest is in small modules, most of which
don't import `vscode` so they can be tested without it.

| Area | Files |
|---|---|
| Tools | [tools/](../packages/vscode/src/tools/), one file per tool, listed in `index.ts` |
| Permissions | `permissionModes.ts`, `pendingRequests.ts`, `toolToggles.ts` |
| Paths and files | `workspacePaths.ts`, `fileFilters.ts`, `fileWrites.ts`, `edits.ts`, `moves.ts`, `diff.ts` |
| Searching | `glob.ts`, `grep.ts`, `grepWorker.ts` |
| Commands | `commandRunner.ts`, `commandWarnings.ts` |
| Chats | `chatStore.ts`, `bookmarks.ts`, `contextUsage.ts`, `replyStatsText.ts` |
| Project and editor | `projectInstructions.ts`, `editorContext.ts`, `editorTracker.ts` |
| Connection | `nodeHttpFetch.ts`, `connectionReport.ts`, `serverProps.ts` |

### The chat panel

The panel is plain HTML, CSS and JavaScript in
[media/](../packages/vscode/media/), shipped as it is written. It has no direct access
to files, settings or the network, and does everything by sending messages to the
adapter. Its content security policy only runs scripts carrying a one-time code, and
model output is inserted as text, never as HTML.

## Tools

Each tool has two halves. Core holds its **definition**, which is what the model sees.
The adapter holds its **handler**, which does the work. `tools/index.ts` pairs them in
one list, used both to offer tools and to run them.

| Tool | What it does | Asks first | In plan mode |
|---|---|---|---|
| `read_file` | Reads a file, or some of its lines | No | Yes |
| `list_directory` | Lists a folder | No | Yes |
| `find_path` | Finds files by name pattern | No | Yes |
| `grep` | Searches inside files | No | Yes |
| `diagnostics` | Reads the Problems panel | No | Yes |
| `ask_user` | Asks the user a question | No | Yes |
| `copy_path` | Copies a path to the clipboard | No | Yes |
| `create_directory` | Creates a folder | No | No |
| `edit_file` | Changes part of a file | Yes | No |
| `write_file` | Creates or overwrites a file | Yes | No |
| `move_path` | Moves or renames a file or folder | Yes | No |
| `delete_path` | Moves a file to the Trash | Yes | No |
| `terminal` | Runs a shell command | Always | No |

One `read_file` call returns at most 500 lines or 20,000 characters, so that a single
read can't fill a small context. The end of the result tells the model how to continue.

"Yes" under "Asks first" means it depends on the permission mode, described below.
`terminal` is the only tool that is off by default. The steps for adding a tool are in
[AGENTS.md](../AGENTS.md#code-style-guidelines).

## Safety

Every tool call goes through the same checks:

```mermaid
flowchart TD
    call(["The model calls a tool"]) --> allowed["<b>1.</b> Is it turned on, and allowed in this mode?"]
    allowed -->|Yes| valid["<b>2.</b> Is the request valid, with any path inside the project?"]
    valid -->|Yes| approved["<b>3.</b> If it needs approval, did the user or the mode give it?"]
    approved -->|Yes| same["<b>4.</b> If it changes a file, is the file as it was when shown, with nothing unsaved in the editor?"]
    same -->|Yes| run(["It runs"])
    allowed & valid & approved & same -->|No| refuse(["Refused, and the model is told why"])
```

### Permission modes

| Mode | File changes | Commands |
|---|---|---|
| Manual | Ask | Ask |
| Accept edits | Go ahead, and are shown in the chat | Ask |
| Plan | Not available | Not available |

Even in Accept edits, locai asks before changing anything in `.git` or `.vscode`, or a
`.code-workspace` file. Those can make git or VS Code run something, so changing one can
amount to running a command.

The mode is remembered per project in VS Code's own storage. It isn't a setting, because
a project's settings file could then loosen it for whoever opens the project. For the
same reason, VS Code ignores `locai.endpoint` and `locai.tools` in a project's settings:
both have the `machine` scope in `package.json`.

### Files

File tools only work inside the project folder. Links are followed before the check, so
one that leads outside is refused. Reads and searches have size and result limits, and
`grep` runs in a separate thread with a 10 second limit, so a slow pattern can't freeze
VS Code.

### Commands

**The terminal tool isn't confined to the project.** A command starts in the project
folder but can do anything the user's account can, so approval is the safeguard. Around
it:

- Commands that look risky show a warning and must be confirmed twice. This catches
  slips; it is not a security barrier, and it doesn't understand Windows commands.
- Commands containing invisible characters are refused, as they could look like
  something else on screen.
- Environment variables that look like secrets are left out.
- Commands have a time limit and an output limit. When one ends or is stopped, locai
  also stops what it left running.

## Network

Core makes requests through a `fetch` it is given. The adapter passes in its own, built
on Node's `http` and `https`, because the extension host's version could hang on local
networks and ignore cancelling. It gives up after 15 seconds if it can't connect, but
waits up to 10 minutes for a reply to start, as some servers load the model first.

locai uses five addresses, all on the configured server:

| Address | Used for |
|---|---|
| `/v1/chat/completions` | Chatting and compacting |
| `/v1/models` | The connection test, and offering a choice of models |
| `/props` | Finding the context size and whether the model can see images, before each message (llama.cpp) |
| `/api/ps`, `/api/v1/models` | Finding the context size if `/props` doesn't say (Ollama, LM Studio). With other servers, set `locai.contextWindow` |

If the server is on another computer, the conversation and any file contents in it are
sent there. Commands the user approves can also use the network.

## Where data is kept

| What | Where |
|---|---|
| Settings | VS Code settings, under `locai.*` |
| Project instructions | `AGENTS.md` in the project's top folder |
| Chats and bookmarks | One JSON file per chat, in VS Code's storage for the project |
| Permission mode | VS Code's storage for the project |

On macOS, chats are in:

```
~/Library/Application Support/Code/User/workspaceStorage/<project id>/veylas.locai-vscode/chats/
```

With no folder open, they go in `globalStorage/veylas.locai-vscode/no-folder/chats/`
instead. Chats are saved outside the project, so they can't be committed by accident.
They are **not encrypted**, and can include attached images and the contents of files the
model has read.

VS Code treats a folder and a `.code-workspace` file as different projects, so each has
its own chats.

## Build and packaging

- **While developing,** TypeScript compiles each package to its own `dist/`. Core has to
  be built first, because the adapter uses its built output.
- **For release,** esbuild bundles the adapter and core into `extension.js`, with
  `grepWorker.js` beside it. The `.vsix` contains those, the panel files, the manifest
  and the licences, with no third-party runtime packages.
- **Tests** use Node's built-in runner and live in each package's `test/` folder. They
  don't cover the panel's behaviour inside VS Code, which has to be checked by hand.

## Known limits

- With several folders open in one window, tools and `AGENTS.md` only use the first.
- `delete_path` can't delete folders.
- Commands only see saved files, though `read_file` and `grep` show the model unsaved
  changes too.
- There is no undo, so commit before letting the model make changes.
