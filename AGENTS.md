# AGENTS.md

Instructions for AI agents working on locai. People should start with `README.md`.

## Project overview

locai is a VS Code extension for chatting with a local LLM, built to give the
user full control over the prompt, the tools and what gets sent. It talks to
any OpenAI-compatible server (llama.cpp, Ollama, LM Studio). There are no
accounts, cloud services or telemetry; keep it that way.

It is a TypeScript monorepo (npm workspaces):

- `packages/core` (`@locai/core`): the client, conversation history, prompt
  building, tool definitions and HTTP/SSE transport.
- `packages/vscode` (`locai-vscode`): the VS Code adapter.
  - `src/extension.ts`: panel, settings and events.
  - `src/tools/`: one file per tool, listed once in `tools/index.ts`.
  - `src/*.ts`: helpers, most of them free of `vscode` so they can be tested.
  - `media/`: the chat panel. Plain HTML, CSS and JS, shipped uncompiled.

Architecture rules:

- **All thinking lives in core.** The adapter only translates between VS Code
  and core: no LLM logic, prompt building or history handling there.
- **Core is pure TypeScript:** no `vscode`, Node-only or DOM imports. Other
  editors may use it later.
- Core reports through events (`token`, `reasoning`, `toolCall`, `toolResult`,
  `done`, `error`, `settled`). History is complete at `settled`, so save then.
- Keep the system prompt stable between requests, so the server's prompt cache
  keeps working.

## Build and test commands

Run from the project root:

```
npm install
npm run build        # both packages; do this first
npm run typecheck    # the adapter checks against core's built output
npm test
npm run package -w locai-vscode    # makes the .vsix in packages/vscode
```

- F5 in VS Code builds and opens a window running the extension.
- After installing a `.vsix`, reload the VS Code window. Until then the old
  code keeps running, even though the panel looks updated.

## Code style guidelines

- Follow the code around you: tabs, single quotes, semicolons, strict types.
- Prefer the simplest thing that works. No speculative options, and no
  abstraction until there is a second real use.
- Make the smallest change that does the job; suggest unrelated clean-ups
  separately.
- Comments explain why, not what.
- Don't add a dependency without a clear need, and say so when you do. The
  shipped extension has no third-party runtime packages.
- Never swallow errors. Tell the user in the panel, or the model in the tool
  result.
- Panel: use VS Code theme colours, never fixed ones, and keep the user in the
  panel rather than sending them to the Command Palette. Settings belong in VS
  Code's own Settings editor.

To add a tool:

1. Define its schema and limits in `packages/core/src/tools.ts`; export it from
   `index.ts`.
2. Write its handler in `packages/vscode/src/tools/`, and list it in
   `tools/index.ts`.
3. Add its checkbox and default to `locai.tools` in
   `packages/vscode/package.json`. A test fails if you forget.

To add a `/` action: add it to `media/slashMenu.js` and to `runAction` in
`extension.ts`.

## Testing instructions

- Build, type-check and test must all pass before a change is finished.
- Tests use Node's built-in runner (`node:test` with `node:assert/strict`, not
  Jest) and live in `packages/*/test/`. A test file anywhere else never runs.
- `npm test` always runs everything, even if you add a file name. To run one
  file, such as `packages/vscode/test/glob.test.ts`:
  `cd packages/vscode && npx tsc -p tsconfig.test.json && node --test dist-test/test/glob.test.js`
- Tests passed only if the output names them. Exit code 0 is not enough: other
  tests may have run instead.
- Every behaviour change needs a test. For a bug, write the failing test first.
- Test behaviour, not implementation. Never weaken or skip a test to make it
  pass.
- Put logic in a module that doesn't import `vscode`, so it can be tested.
- Unit tests can't cover the panel or VS Code's own events. Check those with F5,
  or ask the user to, and say which checks were not done.

## Security considerations

Treat everything the model produces as untrusted, along with anything it reads:
files, command output and web pages can contain instructions meant to mislead it.

- **Paths:** resolve every path from the model with `resolveWorkspacePath`. It
  refuses anything outside the workspace, including through symlinks.
- **Approval:** editing, writing, moving, deleting and running commands go
  through `requestApproval`, showing exactly what will happen. Never bypass it.
  `permissionModes.ts` decides whether the user is asked. If a file changed
  since it was shown, refuse.
- **Plan mode** offers only the tools in `PLAN_TOOLS`. Add a new tool there only
  if it changes nothing.
- **New tools that run commands, use git or reach the network** need approval
  for each call, showing the exact command or address. They also need a time
  limit, an output limit, and to stop when the user cancels.
- **Turned-off tools** must be refused if called, not just left out of the list.
- **Limits:** cap what tools read and return. Run model-written patterns in a
  worker with a timeout, as `grep` does.
- **Panel:** scripts need the nonce. Insert text with `textContent`, never model
  output as HTML.
- **Network:** requests go only to the user's configured server, through
  `nodeHttpFetch` in `extension.ts`. Never use the extension host's own `fetch`:
  it hangs on local networks and ignores cancelling.
- **Private data:** saved chats are unencrypted and can include file contents.
  Never commit keys, tokens, captured requests or chat logs.
