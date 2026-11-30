# AGENTS.md

OpenHarness is a TypeScript pnpm monorepo (Node 24+). Packages export their `src/index.ts` directly and run through `tsx`; there is no build step yet.

## Layout

- `packages/llm` — model types (Anthropic Messages shapes), DeepSeek streaming adapter, retry, `ScriptedProvider` for tests
- `packages/core` — `Agent` loop, `Session` event log + `JsonlSessionStore`, `deriveMessages` projection, tool pipeline, `PermissionGate`, guards, system prompt
- `packages/tools` — built-in tools (shell, read, write, edit, glob, grep)
- `apps/cli` — `openharness` CLI (`pnpm oh <command>`)

## Commands

```sh
pnpm install
pnpm test          # vitest, no API key needed
pnpm typecheck     # tsc --noEmit over all packages and tests
pnpm lint          # oxlint
pnpm check         # all of the above
pnpm oh run "task" # real run; needs DEEPSEEK_API_KEY in .env or ~/.openharness/.env
```

On Windows use PowerShell; `bash` may point to an unusable WSL.

## Rules

- The session log is the source of truth: anything the model sees must come from a logged event.
- Keep the request prefix stable: never change the system prompt or tool list within a session; append dynamic context at the end.
- Every assistant `tool_use` must get exactly one `tool_result`, including on cancel or error.
- Permission checks fail closed.
- New tools: define with `defineTool` + zod schema, declare `permission()` for side effects, add tests in `packages/tools/test`.
- Imports use explicit `.ts` extensions inside a package and package names (`@openharness/*`) across packages.
