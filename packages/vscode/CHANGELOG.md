# Changelog

## Unreleased

- Open the chat from the **locai** button in the status bar.

## 1.0.0

The first stable release, now tested with Ollama and LM Studio as well as llama.cpp, and
with VS Code 1.90, the oldest version it supports.

- Fixed: with Ollama and LM Studio, locai didn't know the context size, so long chats
  weren't compacted and silently lost earlier messages. locai now shows the
  size after the first reply, and compacts as it does with llama.cpp.
- If the server needs a model name, or doesn't have the one you set, locai now says so
  and lets you choose from the server's models.
- Fixed: with Ollama, one badly written tool call ended the whole task. locai now asks
  the model again, up to twice, before giving up.
- Fixed: locai ignored changes you hadn't saved. The model now reads and searches what
  you see in the editor, and can't edit, move or delete a file until you've saved it.
- Fixed: finding files by name could freeze VS Code's extensions for seconds on an
  awkward pattern, failed if one folder couldn't be read, and said results were cut
  short when they weren't.

## 0.2.0

- Attach images, such as a screenshot of a bug, for models that can see them: paste,
  drag them in or use the + button.
- Fixed: locai gave up if the server took over 15 seconds to start replying, for
  example while it loaded a model. It now waits up to 10 minutes; Stop still works.
- Fixed: you can scroll up to read while a reply is being written. A button takes you
  back to the latest message, and tells you if something there is waiting for you.
- Fixed: a model's thinking wasn't shown with servers that send it the way Ollama and
  vLLM do.

## 0.1.2

- Security: a project's own settings can no longer change the server your chats go
  to, or which tools are on. If you set `locai.endpoint` or `locai.tools` for a
  single project, set them in your user settings instead.
- Fixed: changing a file saved in an older encoding could damage its accented
  characters. locai now refuses, and explains how to convert the file to UTF-8.
- Fixed: edits covering several lines failed in files with Windows line endings.
- Fixed: rewriting a whole file with Windows line endings changed them all, so git
  showed every line as changed.
- Fixed: one search could fill the model's whole context, for example by matching a
  minified file. Long lines are now cut to the part around the match, and results
  stop at 20,000 characters.
- Fixed: a reply interrupted by a server error, a lost connection or a token limit
  looked finished. locai now says what happened, and doesn't run tool calls from an
  unfinished reply.

## 0.1.1

- Web addresses in replies and command output are now clickable. Hover over a
  link to see where it really goes.
- Press the up and down arrows in the message box to bring back your last 100
  prompts in this project. Deleting a chat removes its prompts too.

## 0.1.0

First release on the VS Code Marketplace.

- Chat with a model on any OpenAI-compatible server.
- Tools to read, search, edit and organise the files in your project, and to run
  commands (off by default).
- Manual, Accept edits and Plan permission modes.
- Saved chats for each project, with bookmarks and Markdown export.
- Automatic compacting when the context is nearly full.
