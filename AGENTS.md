# AGENTS.md

OpenHarness is a TypeScript pnpm monorepo (Node 24+). Packages export their `src/index.ts` directly and run through `tsx`; there is no build step yet.

## Layout

- `packages/llm` — model types (Anthropic Messages shapes), protocol adapters (`anthropic.ts` incl. DeepSeek, `openai-chat.ts`, `openai-responses.ts`, `gemini.ts`), provider presets (`providers.ts`), retry, `ScriptedProvider` for tests. Adapters must drop thinking blocks whose signature belongs to another provider (`oai:` / `gemini:` prefixes)
- `packages/core` — `Agent` loop, `Session` event log + `JsonlSessionStore`, `deriveMessages` projection, tool pipeline, `PermissionGate`, guards, plan mode + `subagent` / `exit_plan_mode` tools, compaction, system prompt
- `packages/tools` — built-in tools (shell, read, write, edit, glob, grep, todo_write, ask_user_question)
- `packages/mcp` — MCP config (`~/.openharness/mcp.json`, `<cwd>/.openharness/mcp.json`), `McpManager`, MCP tools as agent tools, connector catalog + `ConnectorStore` / `connector_*` tools (npx / uvx package names only)
- `packages/desktop` — Windows desktop tools (`desktop_*`) over a JSON-line PowerShell 5.1 helper (`helper/desktop-helper.ps1`: UI Automation, SendInput, GDI screenshots); tests are read-only and must never click or type
- `packages/memory` — long-term memory in `~/.openharness/memory.db` (node:sqlite, FTS5 trigram): `MemoryStore`, memory tools, `extractMemories` / `recallNote`. Recalled memory is appended as a system note, never in the system prompt; never store secrets. Memories have a category (basic/life/tech/people/project), optional expiry and an embedding (`embed.ts`: transformers.js + bge-small-zh, lazy, disabled under Vitest / `OPENHARNESS_NO_EMBED`); `recall()` fuses FTS and vector ranks. The desktop build keeps `@huggingface/transformers` external and installs it next to the bundled server
- `packages/assistant` — assistant tools: `web_search` (Tavily key, else Baidu then Bing HTML), `web_fetch`, `weather` (Open-Meteo), `map_link`, `get_location` (asks via the `location` interaction, IP fallback), `present_options` (option cards), `checklist`, `SkillLibrary` + `skill_*` tools (`~/.openharness/skills`), `confirm_action`, `ScheduleStore` + `schedule_*` / `notify_user` (`~/.openharness/schedules.json`, run by the web hub's 30 s scheduler)
- Assistant main conversation: sessions with `thread: 'main'` chained by `previous`; `hub.main()` / `rollMain()` (automatic when a compacted segment is still over 60% of the window); `session/history` renders old segments read-only. Engineering sessions are grouped by `cwd` (plus `settings.projects`) in the UI
- `packages/protocol` — environment-neutral wire protocol (JSON-RPC methods/notifications, `WireEvent`, interactions) and the `applyEvent` timeline reducer shared by server and browser
- `apps/cli` — `openharness` CLI (`pnpm oh <command>`); `src/web/` is the web server (`server.ts` HTTP + WS + auth, `hub.ts` live sessions and interactions, `wire.ts` event mapping); `apps/cli/test` holds replay and web-server tests
- `apps/app` — Electron shell (`main.mjs`) that spawns `openharness web --port 0` with the system Node and loads its tokenised URL; `pnpm desktop`. If launched from an Electron-based terminal, unset `ELECTRON_RUN_AS_NODE` first
- `apps/web` — React 19 client (Vite, Zustand + Immer, CSS Modules + clsx, lucide-react icons, @tanstack/react-virtual for the timeline; no component library / Tailwind). Keep `build.cssTarget` modern: lowering `light-dark()` breaks the manual theme switch; has its own `tsconfig.json`, excluded from the root one

## Commands

```sh
pnpm install
pnpm test          # vitest, no API key needed
pnpm typecheck     # tsc --noEmit over all packages and tests
pnpm lint          # oxlint
pnpm check         # all of the above
pnpm oh run "task" # real run; needs DEEPSEEK_API_KEY in .env or ~/.openharness/.env
pnpm record        # re-record replay cassettes against the real API (needs the key)
pnpm build:web     # build apps/web/dist (served by `pnpm web`)
pnpm dist:desktop  # Windows installer in apps/app/release (bundles the server with esbuild; set ELECTRON_MIRROR / ELECTRON_BUILDER_BINARIES_MIRROR to npmmirror on slow networks)
pnpm web           # start the web UI (needs the key); `--dev` + `pnpm dev:web` for HMR
```

On Windows use PowerShell; `bash` may point to an unusable WSL.

If `pnpm dist:desktop` fails with `EBUSY ... default_app.asar`, a process watching the project folder (e.g. an Electron-based editor) holds the file: run `node scripts/build.mjs` in `apps/app`, then `npx electron-builder --win --x64 -c.directories.output=<folder outside the project>` and copy the installer back.

## Rules

- The session log is the source of truth: anything the model sees must come from a logged event.
- Keep the request prefix stable: never change the system prompt or tool list within a session; append dynamic context at the end.
- Every assistant `tool_use` must get exactly one `tool_result`, including on cancel or error.
- Permission checks fail closed.
- Sensitive actions (pay, trade, transfer, send as the user, account changes, irreversible deletes) go through a `kind: 'sensitive'` permission request: always asked, never remembered, denied above `spendLimit`. Browser / desktop actions whose summary matches `SENSITIVE_ACTION` are treated the same; keep MCP summaries including the input.
- File tools declare `kind: 'write'` paths so `beforeWrite` checkpoints them (`~/.openharness/checkpoints/<session>/<turn>`); restoring appends a system note so the model re-reads the files.
- Settings pages that keep local state call `callRpc` (`apps/web/src/store.ts`). In PowerShell patches, Chinese curly quotes end double-quoted strings: use the edit tool or single-quoted here-strings for JSX with Chinese text.
- `run_code` programs run in a `node --permission` child (read access to the runner file only); keep every side effect behind `agent.callTool` so approvals apply.
- The web RPC socket must stay token- and Origin-checked; never expose agent control without both.
- History and live updates must render through the same `applyEvent` reducer: add new UI-visible events to `WireEvent`, `toWire` and `snapshotEvents` together.
- API keys live only in `~/.openharness/models.json` (`apps/cli/src/models.ts`); RPCs return `ProviderView` with a masked hint, never the key. Model changes are logged as `model_switch`.
- Mode changes (plan mode, etc.) are announced with a `source: 'system'` user message, never by editing the system prompt.
- If a replay test fails after an intended change to projection or tool output, re-record with `pnpm record` and commit the cassettes; cassettes must not contain local paths or keys.
- New tools: define with `defineTool` + zod schema, declare `permission()` for side effects, add tests in `packages/tools/test`.
- Imports use explicit `.ts` extensions inside a package and package names (`@openharness/*`) across packages.
