# locai

**A coding agent for VS Code that runs your own local model.**

locai connects VS Code to a model running on your computer or your network. It can
explore your project, edit files, run your tests and fix what fails. You control the
system prompt, the tools and the permissions, and you can see exactly what the model
is told.

There are no accounts, cloud services or telemetry. locai sends your chats only to the
server you choose.

![locai runs a project's failing tests, proposes a one-line fix, and runs the tests again once it's accepted](https://raw.githubusercontent.com/TheTechy/locai/main/docs/locai-demo.gif)

> **Preview.** locai is developed and tested on macOS with llama.cpp. It should work
> with other OpenAI-compatible servers, such as Ollama and LM Studio, but they haven't
> been tested. It hasn't been tested on Windows either, where locai won't warn you
> about risky Windows commands such as `del`.

## What it does

- **Works in a loop.** The model can read code, make an edit, run the tests, see what
  failed and try again.
- **Shows every change.** File edits appear as diffs and commands appear in full. By
  default, both wait for your approval.
- **Looks at images.** Paste, drop or attach a screenshot of a bug, if your model can see
  images. With llama.cpp, start the server with the model's `--mmproj` file too.
- **Lets you choose how much to allow.** Approve everything, let file edits go ahead, or
  have the model plan without changing anything.
- **Follows your project's rules.** Put an `AGENTS.md` in the project's top folder and
  locai includes it automatically.
- **Hides nothing.** Type `/prompt` to see the full system prompt, and edit it in
  Settings.
- **Keeps your chats** per project, with history, bookmarks and Markdown export.

## Getting started

**1. Start a model server.** Choose a model that supports **tool calling**, or locai can
only chat. For example, with llama.cpp:

```
llama-server -m your-model.gguf --jinja -c 32768
```

**2. Open locai.** Open the Command Palette and run **locai: Open Chat**.

**3. Connect.** If your server isn't at `http://localhost:8080`, click the settings icon
under the message box and change **Endpoint**:

| Server | Usual address |
|---|---|
| llama.cpp | `http://localhost:8080` |
| Ollama | `http://localhost:11434` |
| LM Studio | `http://localhost:1234` |

**Using Ollama or LM Studio?** Raise the context length to at least 32K, in its settings
or when you load the model. It can start as low as 4K, which is too small for an agent.

**4. Try it.** Open a project and ask:

> What does this project do, and where does it start?

Running commands is **off by default**. To let the model run your tests, search for
`locai.tools` in Settings and tick **terminal**.

## Before you rely on it

**Use locai at your own risk.** Models make mistakes, and text in a file can mislead
them.

- **A command can do anything your account can.** Read every command before you click
  Run. locai warns about common dangers, but no warning doesn't mean a command is safe.
- **Commit before you let it work.** Edits are written straight to disk and locai has no
  undo.
- **Saved chats aren't encrypted.** They stay on your computer, and can include the
  contents of files the model has read.
- **Your server matters.** If it's on another computer, your code is sent there.

## More

- [Full guide](https://github.com/TheTechy/locai#using-locai): permission modes, settings
  and getting good results from small models
- [Report a problem](https://github.com/TheTechy/locai/issues)
- [Source code](https://github.com/TheTechy/locai), under the MIT licence
