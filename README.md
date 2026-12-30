<img src="docs/logo.svg" width="96" alt="locai logo: a house with a light on in the doorway">

# locai

**A coding agent for VS Code that runs your own local model.**

locai connects VS Code to a model running on your computer or your network. It
can explore your project, edit files, run your tests and fix what fails, asking
before it edits a file or runs a command. You control the system prompt, the tools and
the permissions, and you can see exactly what the model is told.

There are no accounts, cloud services or telemetry. locai sends your chats only
to the server you choose.

![locai runs a project's failing tests, proposes a one-line fix, and runs the tests again once it's accepted](docs/locai-demo.gif)

> **Early version.** locai is developed and tested on macOS with llama.cpp. It
> should work with other OpenAI-compatible servers, such as Ollama and LM
> Studio, but they haven't been tested. It hasn't been tested on Windows either,
> where locai won't warn you about risky Windows commands such as `del`.

## What it does

- **Works in a loop.** The model can read code, make an edit, run the tests, see
  what failed and try again.
- **Shows every change.** File edits appear as diffs and commands appear in
  full. By default, both wait for your approval.
- **Follows your project's rules.** Put an `AGENTS.md` in the project's top
  folder and locai includes it automatically.
- **Hides nothing.** Type `/prompt` to see the full system prompt, and edit it in
  Settings.
- **Keeps your chats** per project, with history, bookmarks and Markdown export.

## Getting started

You need VS Code 1.90 or later and a model server.

### 1. Start a model server

Choose a model that supports **tool calling**, or locai can only chat. For
example, with llama.cpp:

```
llama-server -m your-model.gguf --jinja -c 32768
```

`--jinja` turns on tool calling. `-c` sets the context size: how much the model
can keep in mind at once. Agent work fills it quickly, so use as much as your
computer can manage.

### 2. Install locai

Install [**locai: Local Coding Agent**](https://marketplace.visualstudio.com/items?itemName=veylas.locai-vscode)
from the VS Code Marketplace, or run:

```
code --install-extension veylas.locai-vscode
```

To build it yourself instead, see [Developing locai](#developing-locai).

### 3. Connect

Open the Command Palette and run **locai: Open Chat**. If your server isn't at
`http://localhost:8080`, click the settings icon under the message box and
change **Endpoint**:

| Server | Usual address |
|---|---|
| llama.cpp | `http://localhost:8080` |
| Ollama | `http://localhost:11434` |
| LM Studio | `http://localhost:1234` |

**Using Ollama or LM Studio?** Raise the context length to at least 32K, in its settings
or when you load the model. It can start as low as 4K, which is too small for an agent.

locai tests the connection when you change the address, and offers the
models it finds there. You can also run **locai: Test Connection** at any time.

### 4. Try it

Open a project and ask:

> What does this project do, and where does it start?

## Using locai

**Add files** with the **+** button or by dragging them in: text files up to 1 MB
each, or images. The dashed chip above the message box offers the file you have open, or
the lines you've selected. Click it to include them.

**Show it an image**, such as a screenshot of a bug, if your model can see images. Paste
it into the message box or add it like any other file: PNG, JPEG or WebP, up to 20 MB.
They're resized first, so the model gets enough detail without wasting context. With
llama.cpp, start the server with the model's vision file too: `--mmproj your-mmproj.gguf`.
Images stay in the context, and are sent again with each message, until the chat is
compacted.

**Press ↑** in the message box to bring back earlier prompts from this project, and
**↓** to return to what you were typing. If you've started a message, move the
cursor to its start first.

**Type `/`** for actions:

| Action | What it does |
|---|---|
| `/clear` | Starts a new chat; the old one stays in your history |
| `/compact` | Replaces older messages with a summary, to free up context |
| `/export` | Saves the chat as Markdown |
| `/prompt` | Shows the full system prompt |

**Bookmark** something by selecting it in the chat. The icons at the top open your
bookmarks and past chats.

To compare models or settings, turn on `locai.showReplyStats`. Under each reply
you'll see how many tokens the model wrote, how long it was working and how fast it
writes. The time leaves out running tools and waiting for you. If you stop a reply,
or your server doesn't report tokens, nothing is shown.

The numbers beside the model's name show how much of its context is in use. When
it's 85% full, locai compacts the chat before sending your next message, so that
message takes longer. This needs to know the context size: if no total is shown
after the first reply, set `locai.contextWindow`. One long task can still fill the
context before it finishes, so start a new chat for a big one. If that happens, Ollama
and LM Studio drop earlier messages without saying so.

### Permission modes

Choose a mode beside the message box, or press **Shift+Tab** to switch.

| Mode | File changes | Commands |
|---|---|---|
| **Manual** (default) | Ask first | Ask first |
| **Accept edits** | Go ahead, and are shown | Ask first |
| **Plan** | Off | Off |

Start a new model in Manual, and relax the mode as you come to trust it. Some
things ask in any mode that allows them: commands with a warning, and changes to
`.git`, `.vscode` and `.code-workspace` files. Creating an empty folder never
asks, except in Plan, where it's off.

### Letting it run commands

The terminal tool is **off by default**. To use it, open Settings, search for
`locai.tools` and tick **terminal**. Read [Staying safe](#staying-safe) first.

Commands start in your project's folder. They can't ask you for input, and they
stop after two minutes unless you change `locai.terminalTimeout`. Nothing keeps
running afterwards, so locai can't start a dev server for you.

### Settings

Click the settings icon, or search for `locai` in VS Code's Settings.

| Setting | What it controls |
|---|---|
| `locai.endpoint`, `locai.model` | Which server and model to use |
| `locai.systemPrompt` | What the model is told before every chat |
| `locai.tools` | Which tools the model may use |
| `locai.temperature` | How varied replies are; this overrides your server's own value |
| `locai.maxTokens` | The longest reply allowed; 0 leaves it to the server |
| `locai.maxToolIterations` | How many rounds of tool use one message allows |
| `locai.terminalTimeout` | How many seconds a command may run |
| `locai.contextWindow` | The context size locai works to; 0 asks the server, which works with llama.cpp, Ollama and LM Studio |
| `locai.autoCompactAt` | How full the context gets before the chat is compacted: 70–90%, or off |
| `locai.showReplyStats` | Whether tokens, time and speed are shown under each reply |
| `locai.showToolCalls` | Whether every tool call is shown in the chat, with its result |

A project's own settings can't change `locai.endpoint` or `locai.tools`, so opening
someone else's project can't redirect your chats or turn on a tool.

## Getting good results from local models

Local models are often small, and small models make more mistakes.

- **Give exact commands in `AGENTS.md`.** In a small trial, Gemma 4 E4B picked a
  command that runs a single test file 0 times out of 4 without instructions,
  and 4 out of 4 once `AGENTS.md` spelled it out.
- **Trust the cards, not the summary.** A model may say your tests passed when
  they never ran. The command's own output shows what really happened.
- **Keep `AGENTS.md` short.** It's sent with every message and uses up context.
  locai reads the first 32,000 characters.
- **Plan first.** Ask in Plan mode, check the plan, then switch modes and say "go
  ahead".
- **Ask for one thing at a time**, and start a new chat for each task.

## Staying safe

**Use locai at your own risk.** Models make mistakes, and text in a file or a web
page can mislead them.

- **A command can do anything your account can.** It isn't limited to your
  project: it could delete your files or send them somewhere. Read every command
  before you click Run.
- **Don't rely on the model to say no.** Some models refuse risky commands and
  others don't. Your approval is what protects you.
- **Warnings don't catch everything.** locai asks twice about common dangers, such
  as deleting files outside the project, `sudo` or `git push --force`. It can't
  see inside scripts. No warning doesn't mean a command is safe.
- **Commit before you let it work.** Edits are written straight to disk and locai
  has no undo. Its delete tool uses the Trash, but `rm` in a command doesn't.
- **Save your own changes first.** The model can read unsaved changes, but its file
  tools won't touch that file until you save it. Commands, such as your tests, only
  see what's saved.
- **File tools stay inside your project.** They refuse paths outside it.
- **Saved chats aren't encrypted.** They're kept in VS Code's storage on your
  computer and can include the contents of files the model has read.
- **Your server matters.** If it's on another computer, your code is sent there.

## If something goes wrong

| Problem | Try |
|---|---|
| It can't connect | Run **locai: Test Connection** and check the server is running |
| The model never uses its tools | Check the model supports tool calling and, with llama.cpp, that you used `--jinja` |
| A new version behaves like the old one | Reload the VS Code window |
| Replies stop making sense in a long chat | The context may be full: use `/compact` or start a new chat |
| Something else | Turn on `locai.debug`, try again, and look at **locai** in the Output panel |

## Not there yet

- With several folders open in one window, locai works only in the first.
- Diffs and command output aren't kept when you reopen a chat.
- There's no web access tool, and no code completion as you type.

## Developing locai

You need [Node.js](https://nodejs.org) 22 or later. Run `npm install`, then press
**F5** in VS Code to build locai and open a window running it.

```
npm run build
npm run typecheck
npm test
```

To install your own build, then **reload the VS Code window**:

```
npm run package -w locai-vscode
code --install-extension packages/vscode/locai-vscode-0.2.0.vsix --force
```

If your terminal can't find `code`, open the Command Palette in VS Code and run
**Shell Command: Install 'code' command in PATH**.

The logic that isn't specific to VS Code lives in `packages/core`, so it could
support other editors later. `packages/vscode` is the extension itself. See
[docs/architecture.md](docs/architecture.md) for how it all fits together, and
[AGENTS.md](AGENTS.md) for the code guidelines.

## Licence

[MIT](LICENSE). The icons are from [Lucide](https://lucide.dev); see
[THIRD_PARTY_NOTICES.txt](packages/vscode/THIRD_PARTY_NOTICES.txt).
