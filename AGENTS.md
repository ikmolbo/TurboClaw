# Working on TurboClaw

TurboClaw runs Claude Code, Codex and OpenCode agents, each with its own Telegram bot, skills, memory and jobs. `README.md` explains it to people using it. This file is for working on the code.

## How it fits together

One process, the daemon (`src/daemon/index.ts`), does everything. Once a second it takes the next message from a queue of files, and runs `claude` in that agent's working directory (`src/agents/executor.ts`). Agents that use OpenAI's models run in Codex instead (`codex.ts`), and anyone else's in OpenCode (`opencode.ts`). The executor reports all three in the same way, so nothing else needs to know which it was.

- Messages reach the queue from Telegram (`src/channels/`), jobs (`src/scheduler/`), heartbeats, or `turboclaw send`. An agent handles one at a time.
- `config.yaml` is the only source of settings. The daemon reads it again every minute, and straight after a change in the dashboard.
- State is plain files in `~/.turboclaw`, except for long-term goals and memories, which are in SQLite databases (`goals.db` and `memory.db`, both built on `src/lib/store.ts`).
- The dashboard's server (`src/dashboard/`) runs inside the daemon, and is only loaded when `dashboard.enabled` is on.

## Goals and memories

- `src/lib/memory.ts` decides who can see what, in `visible`. Every read and change by an agent goes through it, and only a person (`null`) sees everything.
- Agents may still be told to use the old ways, `memory read`, `memory write` and `--consolidated`, so those must keep working.
- An agent is told what it remembers and where its goals stand in front of its message, not in the system prompt: changing that during a conversation means paying for the whole of it again. Memories are given once, when a session starts. Goals are given then, on the first message of each day, and after someone else changes a goal.
- The brief is worked out from the records each time. Don't store anything that could be worked out, such as how many were missed.
- A task given by itself has a goal of its own, with `single` set, which is never shown as one. `Goals.goals()` leaves those out.
- Every change goes in the log, in the same transaction. Change the tables only by adding a new `user_version`, because agents and the daemon may be running different versions for a moment.
- `turboclaw goal due` exits 0 for work to do, 1 for none and 2 for a mistake, as a job's check should.
- To see how a real agent gets on over several days, fake the clock with `bun --preload`, and put a `turboclaw` that does the same early in `PATH`.

## Codex and OpenCode

- Codex is driven through `codex app-server`. The [docs](https://learn.chatgpt.com/docs/app-server.md) explain it, and `codex app-server generate-ts --out <folder>` writes the types for the installed version.
- OpenCode is driven through `opencode acp`, the [Agent Client Protocol](https://agentclientprotocol.com). What a run used is read from its database, because the protocol only reports the last step.
- `harness.ts` pins the versions that get installed. After changing one, try the real program, with a provider whose `base_url` is a stand-in for the model: the fakes in `tests/agents` only know what we think it does.
- Both pick their own conversation IDs, kept in `~/.turboclaw/state/harness-sessions.json`.
- What Claude's agents may do, the others' should too: when adding an option for one, add it for all three.

## Rules that are easy to break

- **Nothing may take the daemon down.** An error in one agent, bot, job or reply must be caught and reported, because an unhandled rejection stops every agent. The main loop must not wait for Telegram, or for anything else that can hang.
- **Change `config.yaml` with `editConfig`** (`src/config/edit.ts`). It keeps people's comments, and refuses to save something invalid.
- **Write files with `writeFileAtomic`** (`src/lib/files.ts`), so a crash never leaves half a file.
- **Dashboard changes go through `Versions.change`** (`src/lib/versions.ts`), so they can be undone. Those copies include `config.yaml` with its keys, so changing or deleting a key goes through `changeKey` in `src/dashboard/api.ts`, which clears them.
- **Anything that lets an agent start more work needs an end** (`src/lib/limits.ts`). Ask what happens if two agents do it to each other all night. Limits in dollars are only for providers that charge by use (`isCharged`): on a subscription, only the share of its allowance counts. Whatever wakes an agent goes through the queue, where `holdBack` checks the limits, and `wakeAgents`, which counts.
- **Never return or log a key.** The API only gives the last few characters (`src/dashboard/secrets.ts`).
- **Skills are linked, never copied**, into an agent's `.claude/skills`.
- **A job's check** exits 0 to run the job, 1 for nothing to do, and anything else means the check is broken.
- **Agents can read each other's `ROLE.md`**, and nothing else of each other's: never show them another's instructions or memories.
- **Agents' instructions are in `AGENTS.md`.** Claude Code ignores that file if a `CLAUDE.md` is there too, so never create both.

## Bun

Default to using Bun instead of Node.js.

- Use `bun <file>` instead of `node <file>` or `ts-node <file>`
- Use `bun test` instead of `jest` or `vitest`
- Use `bun build <file.html|file.ts|file.css>` instead of `webpack` or `esbuild`
- Use `bun install` instead of `npm install` or `yarn install` or `pnpm install`
- Use `bun run <script>` instead of `npm run <script>` or `yarn run <script>` or `pnpm run <script>`
- Use `bunx <package> <command>` instead of `npx <package> <command>`
- Bun automatically loads .env, so don't use dotenv.

### APIs

- `Bun.serve()` supports WebSockets, HTTPS, and routes. Don't use `express`.
- `bun:sqlite` for SQLite. Don't use `better-sqlite3`.
- `Bun.redis` for Redis. Don't use `ioredis`.
- `Bun.sql` for Postgres. Don't use `pg` or `postgres.js`.
- `WebSocket` is built-in. Don't use `ws`.
- Prefer `Bun.file` over `node:fs`'s readFile/writeFile
- Bun.$`ls` instead of execa.

## Testing

Use `bun test` to run tests.

- Tests must never touch the real `~/.turboclaw`. Bun fixes the home folder when it starts, so changing `process.env.HOME` in a test does nothing. Pass paths in, or do what `tests/dashboard/suites.test.ts` does: run the suite in its own process with a temporary `HOME`.
- `mock.module` affects every test file in the same run. The daemon tests mock the scheduler, Telegram and executor, which is why the daemon imports the dashboard only when it needs it.
- Try things by hand with a temporary `HOME`, a script called `claude` early in `PATH`, and `TELEGRAM_API_ROOT` pointing at a stand-in for Telegram.

## Frontend

The web dashboard lives in `dashboard/`: SvelteKit (static build), shadcn-svelte, Tailwind. This is the one place Vite is used.

- `bun run build` there writes `dashboard/build`, which the daemon serves. Rebuild after every change, and run `bun run check`.
- `src/lib/app/live.svelte.ts` holds what the pages show. It asks for `state` every five seconds. Make changes with its `change()`, which reports errors and offers Undo.
- The pages import their types from `src/dashboard/types.ts`. Keep that file, and what it imports, free of anything that runs.
- Saving a file sends the hash of the version that was opened, so an edit made elsewhere meanwhile (often by an agent) is never overwritten.
- Use the existing shadcn-svelte components and semantic colours (`text-muted-foreground`, `bg-destructive`), `gap-*` for spacing and `Field.*` for forms.
- Write for someone who isn't technical: short, plain words, and say what to do when something is wrong.

For Bun's own APIs, read `node_modules/bun-types/docs/**.mdx`.
