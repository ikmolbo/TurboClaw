![TurboClaw](./banner.png)

# TurboClaw

> AI agent orchestration for Claude Code, Codex and OpenCode — built with Bun and TypeScript

TurboClaw runs multiple Claude Code, Codex and OpenCode agents simultaneously, each with their own Telegram bot, skills, memory, and scheduled tasks. A long-running daemon handles the queue, heartbeats, and scheduling. A concise CLI manages everything else.

## Why TurboClaw?

[OpenClaw](https://github.com/openclaw) was the inspiration, but it was too buggy and poorly documented to rely on. TurboClaw is a clean rewrite with different priorities:

- **Uses Claude Code** — works with your existing Claude Code subscription, within Anthropic's terms of service. No API key required, no risk of account issues.
- **Or other models** — OpenAI's run in Codex, on your ChatGPT plan or an API key. Any other provider's run in OpenCode.
- **Built on Bun** — fast startup, native TypeScript, low memory footprint. Runs comfortably on a Raspberry Pi or any modest VPS.
- **Simple by design** — one config file, one daemon process, one CLI. No Kubernetes, no message broker, no database.
- **Actually documented** — every command has help text, setup is interactive, and the code is readable.

## Features

- **Multiple agents** — Each agent has its own bot token, working directory, and identity
- **Web dashboard** — See and manage agents, skills, jobs, activity and settings in a browser
- **Telegram integration** — Direct chat with each agent; whitelist-based auth (no pairing)
- **Streaming responses** — Live updates as the agent writes, with typing indicator
- **Media support** — Voice messages (with transcription), photos, and documents
- **Voice transcription** — Any OpenAI-compatible provider (OpenAI, Groq, Mistral Voxtral…)
- **Task scheduler** — Built-in cron system; no system cron needed
- **Heartbeats** — Agents check in proactively on a configurable interval
- **Memory system** — Agents remember preferences, lessons and facts, can search them, and tidy them weekly
- **Long-term goals** — Agents plan work over weeks, and pick it up each day where they left off
- **Skills system** — One shared copy of each skill, linked into the agents that use it
- **MCP servers** — Choose which extra tools each agent gets
- **Activity history** — A record of every run: request, steps, reply and tokens used
- **Crash protection** — CrashGuard prevents runaway restart loops

## How it works

TurboClaw runs agents using **Claude Code** — the same tool you use interactively in your terminal. Each agent is a Claude Code process running in its own working directory, managed by TurboClaw's daemon. Because it drives Claude Code rather than calling the API directly, it works within your existing subscription and Anthropic's terms of service.

Agents that use OpenAI's models run in **Codex**, OpenAI's equivalent, and those that use anyone else's in **OpenCode**. See [Other models](#other-models).

**Prerequisites:**
- [Claude Code](https://claude.ai/download) installed and authenticated (`claude --version` should work)
- [Bun](https://bun.sh) runtime

## Installation

```bash
git clone https://github.com/ikmolbo/TurboClaw.git
cd TurboClaw
./install.sh
```

`install.sh` installs Bun if it's missing, runs `bun install`, builds the [dashboard](#dashboard)'s pages, links the `turboclaw` command globally, and launches the setup wizard immediately. That's all you need.

> **Note:** After install, open a **new terminal** for the `turboclaw` command to be available. If it still isn't found, run `source ~/.zshrc` (or `~/.bash_profile`) to reload your PATH.

To uninstall:

```bash
./uninstall.sh
```

This removes the global `turboclaw` command. Your config and data in `~/.turboclaw` are left untouched — the script tells you how to remove those too if you want a clean slate.

**Manual install** (if you prefer):

```bash
bun install
(cd dashboard && bun install && bun run build)   # only needed for the dashboard
bun link
turboclaw setup
```

## Configuration

The interactive setup wizard (`turboclaw setup`) creates `~/.turboclaw/config.yaml`, prompts for your workspace path, optional Telegram allowed-user whitelist, and optionally walks through creating your first agent. If the config file already exists, existing values are used as defaults.

Or copy the example config manually:

```bash
mkdir -p ~/.turboclaw
cp examples/config.yaml ~/.turboclaw/config.yaml
```

`~/.turboclaw/config.yaml`:

```yaml
workspace:
  path: ~/.turboclaw/workspaces

# Whitelist of Telegram user IDs (omit to allow all users)
# allowed_users:
#   - 123456789

# Environment variables passed to scheduled commands and agent sessions
# env:
#   LINEAR_API_TOKEN: ""             # Linear API token (for task-worker)
#   CLAUDE_CODE_OAUTH_TOKEN: ""      # Claude OAuth token (for task-worker usage checks)
#   GH_TOKEN: ""                     # GitHub personal access token

providers:
  anthropic: {}                 # uses your Claude Code sign-in, or ANTHROPIC_API_KEY
  # To set a key or address here instead:
  # anthropic:
  #   api_key: sk-ant-...
  #   base_url: https://...
  # openai: {}                  # runs in Codex: see "Other models"

agents:
  coder:
    name: Code Assistant
    provider: anthropic
    model: sonnet               # opus, sonnet, haiku, or full model ID
    working_directory: ~/.turboclaw/workspaces/coder
    extra_folders:              # optional: other folders it works with, such as code repos
      - path: ~/code/my-app
        about: The main app. Make changes on a new branch.
    heartbeat:
      interval: 10800           # seconds (3 hours), or false to disable
      telegram_chat_id: 123456789  # who gets the heartbeat replies
    memory_mode: isolated       # shared or isolated
    telegram:
      bot_token: "123456:ABC..."

# Audio transcription (optional)
# transcription:
#   enabled: true
#   provider: openai            # must match a key in providers above
#   model: whisper-1
#   retain_audio: false

# timezone: Europe/London       # time zone for job schedules (default: UTC)
# history_days: 90              # how long activity is kept
# default_model: sonnet         # model picked for new agents in the dashboard

# dashboard:
#   enabled: true               # http://localhost:4280/agents
```

See `examples/config.yaml` for the full documented example.

**Authentication:** TurboClaw uses a whitelist instead of a pairing system. Add your Telegram user ID to `allowed_users`. Leave it empty to allow anyone who knows the bot token.

**Model shorthands:** `opus`, `sonnet`, `haiku` expand to the latest corresponding model IDs.

## Daemon

```bash
turboclaw start              # Start daemon in a tmux session (non-blocking)
turboclaw start --foreground # Start daemon in the foreground (for debugging)
turboclaw stop               # Stop daemon
turboclaw restart            # Restart daemon
turboclaw status             # Show daemon status, agent list, queue depth
```

The daemon runs inside a **tmux** session by default, so `turboclaw start` returns immediately and works over SSH without losing the session. The PID file lives at `~/.turboclaw/daemon.pid`.

To view live logs, attach to the tmux session:

```bash
tmux attach -t turboclaw
```

To detach without stopping the daemon: press **Ctrl-B**, then **d**.

> **Note:** tmux is required and is installed automatically by `install.sh`. To install it manually: `brew install tmux` (macOS) or `sudo apt-get install tmux` (Linux).

The daemon polls the queue every second, runs the scheduler every 30 seconds, and fires heartbeats on each agent's configured interval.

## Dashboard

A web page for seeing and managing everything: what each agent is doing, what it has done, what needs attention, and all the settings.

![The dashboard's home page](./docs/dashboard.png)

Turn it on in `~/.turboclaw/config.yaml`, then restart TurboClaw:

```yaml
dashboard:
  enabled: true
```

Then open <http://localhost:4280/agents>. `install.sh` builds the pages. If you update TurboClaw by hand, build them again:

```bash
cd dashboard && bun install && bun run build
```

| Page | What you can do |
|---|---|
| Home | See problems, what each agent is doing, and which jobs run next |
| Activity | Look through every run and check: the request, each step, the reply and the tokens used |
| Jobs | Add, edit, pause, test and run scheduled jobs |
| Agents | Create, edit, duplicate and delete agents: model, bot, skills, MCP servers, instructions and memories |
| Skills | Edit skills in one place, add skill folders, and share copies that sit in agents' own folders |
| MCP servers | Add servers, test them, and choose which agents use them |
| Settings | Set defaults, keys, voice messages and who can message your bots, edit the settings file, and undo changes |

**Stop, Start and Restart** are at the bottom of the menu. *Stop* interrupts agents and turns off bots and jobs, but the dashboard keeps running so you can press *Start*. TurboClaw stays stopped until then, even after a reboot. `turboclaw stop` ends the whole program, dashboard included.

**Undo.** Changes are recorded in `~/.turboclaw/versions` first, so they can be undone from Settings → Changes until the same files change again. Replacing or deleting a key or bot token is the exception: it can't be undone, and it clears the older copies of the settings file, which had the old key in them. The dashboard only ever shows the last few characters of a saved key.

### Opening it from another device

> **Warning:** The dashboard has no login. Anyone who can open it controls your agents, and can run commands on the machine. Keep it on a private network, such as [Tailscale](https://tailscale.com), or behind a proxy that asks for a login. Never put it on the open internet.

By default only the machine itself can open it. To allow more, set the address to listen on and the names it may be opened by:

```yaml
dashboard:
  enabled: true
  port: 4280
  host: 100.64.0.1                 # this machine's private address, for example on Tailscale
  allowed_hosts: [100.64.0.1, pi.example.com]
```

It is always served under `/agents`, so a reverse proxy should pass that path on unchanged.

## Managing Agents

```bash
turboclaw agents list              # List configured agents
turboclaw agents add               # Interactive wizard
turboclaw agents show <id>         # Show agent details
turboclaw agents remove <id>       # Remove agent
```

The `add` wizard prompts for name, provider, model, memory mode, Telegram bot token, and skills. It then writes the config, scaffolds the working directory with default templates (`AGENTS.md`, `ROLE.md`, `HEARTBEAT.md`, `ONBOARDING.md`), and links the skills you chose.

An agent's `ROLE.md` says what it does, what to give it and what it won't do. TurboClaw tells the agent it at the start of each session, whichever program it runs in, and the other agents can read it with `turboclaw agents show <agent>` to decide who should do a job. Everything else about an agent, such as its personality, tools and limits, goes in `AGENTS.md`.

An agent's standing instructions are in `AGENTS.md` in its working directory. Claude Code only reads that file if there is no `CLAUDE.md` there or in a folder above it, and needs version 2.1.277 or later. Agents made by earlier versions of TurboClaw have a `CLAUDE.md`, which keeps working. To switch one over, rename the file, and don't keep both.

## Scheduling

```bash
turboclaw schedule list             # List tasks with next-run times
turboclaw schedule add              # Interactive wizard
turboclaw schedule remove <name>    # Delete a task
turboclaw schedule enable <name>    # Re-enable a disabled task
turboclaw schedule disable <name>   # Temporarily disable
```

Tasks are YAML files in `~/.turboclaw/tasks/`. The daemon runs them without system cron. Standard cron expressions (minute-precision) are supported, in the time zone set by `timezone` (UTC unless you change it).

Example task file:

```yaml
name: daily-standup
schedule: "0 9 * * 1-5"
action:
  type: agent-message
  agent: coder
  message: "Good morning! Summarize your open tasks."
enabled: true
```

### Conditional tasks

Add a `condition` shell command to the action block. The daemon runs it first, and its exit code decides what happens:

| Exit code | Meaning |
|---|---|
| `0` | Run the task |
| `1` | Nothing to do. Skip it quietly |
| Anything else | The check itself is broken. Skip the task and show the problem in the dashboard |

This avoids redundant LLM calls when the work isn't needed yet (e.g. no new data, market is closed, a flag file is absent).

```yaml
name: process-new-data
schedule: "0 * * * *"   # every hour
action:
  type: agent-message
  agent: analyst
  message: "Process the new data and update the summary."
  condition: "test -f /tmp/data-ready.flag"   # skip if flag absent
enabled: true
```

The condition is any shell one-liner: file checks, HTTP pings, a script. In your own scripts, keep exit code 1 for "nothing to do", so a real failure stands out. The dashboard's Test button sets `DRY_RUN=1`, so a check that changes something can leave it alone while being tested.

## Sending Messages and Resetting Context

```bash
turboclaw send --agent <id> --message "Run the test suite"
turboclaw reset-context <agent-id>
```

`send` enqueues a message directly without going through Telegram. `reset-context` clears the agent's conversation so the next interaction starts fresh.

## Streaming

As Claude generates tokens, TelegramStreamer accumulates chunks and edits the in-progress Telegram message every ~2.5 seconds so the user sees output live. Once the full response arrives, the streaming message is deleted and the final formatted response is sent. The typing indicator is active while the agent is working and cleared automatically on delivery.

## Voice Transcription

When a user sends a voice message, TurboClaw downloads it from Telegram and posts it to your configured transcription provider. The transcribed text is processed as a regular message, and the recording is deleted unless `retain_audio` is on. Photos and documents are saved in `files/` in the agent's workspace, named like `20261228-sales-report.pdf`, and the agent is sent the caption, if any, and the path to the file.

```yaml
providers:
  mistral:
    api_key: sk-...
    base_url: https://api.mistral.ai/v1

transcription:
  enabled: true
  provider: mistral
  model: voxtral-mini-latest
  retain_audio: false
```

Compatible with OpenAI, Groq, Mistral (Voxtral), and any OpenAI-compatible transcription endpoint.

## Skills

Skills are Claude Code skill files. Keep yours in `~/.turboclaw/skills`, or in any folder listed under `skill_directories`. If `~/.turboclaw/skills` is empty, new skills go in the first folder listed. An agent uses a skill through a link in its own `.claude/skills/` directory, so there is one copy of each, and an edit reaches every agent that uses it. If two folders have a skill with the same name, only one can be used; the dashboard shows which.

Bundled skills, which every agent gets, including any added later:

- `turboclaw-memory` — What to remember, how to find it, and tidying up
- `turboclaw-send-user-message` — Send a message back to the user via Telegram
- `turboclaw-goals` — Plan long-term work and carry on with it each session
- `turboclaw-schedule` — View and manage scheduled tasks from within a conversation

See `skills/README.md` for adding custom skills.

## Limits

Agents can wake each other and work while you're asleep, so there are limits on how far that can go. When a daily one is reached, work that agents start by themselves waits until tomorrow, and you're told on Telegram. You can always message an agent yourself.

```yaml
limits:                       # these are the defaults, and can be changed in the dashboard
  plan_percent: 90            # how much of a plan's 5-hour or weekly allowance to use
  session_minutes: 60         # for a session that nobody is waiting for
  agent_daily_sessions: 100   # how often one agent may be woken
  goal_daily_wakes: 20        # how often agents may be woken for one goal or task
  # Only for a provider that charges for what you use, such as with an API key:
  session_cost: 5             # dollars. A session stops there, and can be told to carry on
  agent_daily_cost: 15
  daily_cost: 40              # all agents together
```

**With a subscription**, what counts is how much of its allowance is used. TurboClaw asks Claude Code every five minutes, which uses no tokens, and the dashboard shows it. Past `plan_percent`, only agents with `important: true` start work by themselves until the allowance starts again. Five percent later, other work already going on is stopped too, and done afterwards. That leaves some for the important agents, and for you.

**With an API key**, the limits in dollars apply. For Codex and OpenCode they go by an estimate, on the high side. An important agent isn't stopped by what the others have cost.

An agent also can't start more than ten tasks for others in a day from one piece of work, however many agents it goes through, or lead more than five goals at once. A task that keeps failing is given up on. A conversation is summed up when it gets long, so that replies don't cost more and more. If your provider's own usage limit is reached, work waits until it passes.

## Memory

Agents forget everything between sessions except what they save. Each memory is one fact, with a type (preference, lesson, decision and so on). A short-term one goes after 30 days, and a lasting one stays. When a session starts, TurboClaw gives the agent its lasting memories and the last week's notes, up to a limit, and the agent can search the rest.

```bash
turboclaw memory search roger invoices   # the best matches first, including "invoice"
turboclaw memory list roger --lasting
turboclaw memory help                    # everything else
```

An agent's memory is its own (`memory_mode: isolated`) or shared. No other agent can see what's in an agent's own memory. Agents that share can search each other's, but each is only given its own at the start, plus any marked as being for everyone.

A job called "Tidy memories" runs weekly. It asks each agent with something new to look through it, keep what matters, and put together what belongs together. Whatever is removed, by an agent, by you or because its time was up, can be brought back for 90 days. The dashboard's Memory page shows them all, to search, change, delete or restore.

They're in `~/.turboclaw/memory.db`, with copies of the last seven days in `~/.turboclaw/state/memory-backup`. Agents from before this kept theirs in `memory/` and `LEARNINGS.md`. TurboClaw takes those in when it starts, and leaves the files as they are.

## Long-term goals

For work that goes on for days or weeks, such as following a marketing plan, an agent keeps a goal: its aim, its plan, its tasks and everything done so far. Tell an agent what you want to achieve and ask it to set up a goal. It writes a plan for you to agree to, and is then woken on a schedule to work on it.

An agent forgets everything between sessions, so TurboClaw tells it where its goals stand each time one starts: how far through it is, what's due, what was missed, what it's waiting for, what has been finished and what was decided. It's also told to review its progress and adjust the plan: every week, unless you or the agent choose otherwise. It makes those changes itself and carries on, or asks first, as you choose for each goal. You can also give a goal rules of its own, such as "publish without asking, but check with me before spending money", which come before the agent's general instructions. This is worked out from the records each time, so it doesn't rely on the agent having kept its notes in order. If a session ends without recording anything, TurboClaw leaves a note for the next one.

```bash
turboclaw goal                 # everyone's goals
turboclaw goal show G1         # one goal's plan, tasks and history
turboclaw goal brief roger     # exactly what an agent is told
turboclaw goal help            # everything else
```

The dashboard's Goals page shows the same, and is where you can agree a plan, change it, answer an agent's question, or pause a goal.

One agent can lead a goal and give tasks to others, for example a chief of staff who sets the goal up with you and shares out the work. Each is woken when it has something to do, or as soon as the task it was waiting for is done. Only the lead sends you updates.

A single job needs no goal: `turboclaw task add "…" --for support`. That agent is woken to do it, and whoever gave it is woken with the result, to use it or send it back. You can give one yourself, there or on the Goals page.

A task that isn't finished is tried again the next time the goal is worked on, or after an hour for a single job. After three sessions with nothing to show for it, or six if the agent noted some progress, TurboClaw stops trying and asks you what to do, on Telegram through the lead's bot if it has one, and in the dashboard. When you answer an agent's question, it carries on straight away. A goal whose lead records nothing three times running is paused.

Goals are in `~/.turboclaw/goals.db`, an SQLite database that all agents share. It's copied daily to `~/.turboclaw/state/goals-backup`, for the last seven days. Don't put it in a folder that syncs between machines, which can damage it.

Goals are for what changes: plans, progress and what's next. What stays true, such as preferences and lessons, belongs in memory. Finished work belongs in files, with a link to it in the goal.

## MCP Servers

[MCP servers](https://modelcontextprotocol.io) give agents extra tools. List them once, then name the ones each agent should have:

```yaml
mcp_servers:
  calendar:
    about: Meetings and free times
    command: npx                    # a program on this machine...
    args: [-y, some-calendar-server]
    env:
      CALENDAR_KEY: "..."
  accounts:
    url: https://example.com/mcp    # ...or a web address
    headers:
      Authorization: "Bearer ..."

agents:
  coder:
    mcp_servers: [calendar]
```

An agent with an `mcp_servers` list gets those servers and no others. Without one, it gets whatever Claude Code (or Codex, or OpenCode) is already set up with. Codex can't use the older `type: sse` servers.

## Other models

Add a provider, and choose one of its models for an agent:

```yaml
providers:
  openai: {}                    # uses Codex's own sign-in...
  # openai:
  #   api_key: sk-...           # ...or a key
  openrouter:                   # runs in OpenCode
    api_key: sk-or-...
  my-server:                    # so does any service that copies OpenAI's API
    base_url: http://localhost:11434/v1

agents:
  coder:
    provider: openai
    model: gpt-6.2-sol          # the dashboard lists the ones Codex offers
```

| Provider | Runs in |
| --- | --- |
| `anthropic`, or an address with "anthropic" in it | Claude Code |
| `openai`, or OpenAI's own address | [Codex](https://learn.chatgpt.com/docs/app-server) |
| Any other | [OpenCode](https://opencode.ai/docs/acp) |

To choose for yourself, set `harness: claude`, `codex` or `opencode` on the provider. In Codex, its address must support OpenAI's Responses API.

TurboClaw installs Codex or OpenCode with Bun the first time it's needed, if it isn't there already. For OpenCode, use [its own name for the provider](https://opencode.ai/docs/providers), and it will know the address. To use a ChatGPT plan rather than a key, sign in once as the user TurboClaw runs as: `codex login --device-auth` (it may be in `~/.bun/bin`).

Everything else is the same: Telegram, jobs, heartbeats, `AGENTS.md`, memory, skills, MCP servers and activity. As with Claude Code, an agent can use any tool without asking. The one exception is that the dashboard can't show how an OpenCode agent's MCP servers fared in its last run. If you change an agent from one to another, it keeps its files and memories but starts a new conversation, and goes back to its old one if you change it back.

OpenCode is slow to start: about eight seconds a message on a Raspberry Pi. Its web search uses [Exa](https://exa.ai), so what an agent searches for goes there.

## Crash Protection

CrashGuard tracks how many times the daemon has crashed recently. If it exceeds the threshold (5 crashes in 15 minutes), it stops auto-restarting to prevent runaway token spend.

```bash
turboclaw reset-crashes
turboclaw start
```

## Development

```bash
bun test              # Run all tests
bun test --watch      # Watch mode
bun test tests/foo.test.ts  # Single file

cd dashboard
bun run check         # Type-check the pages
bun run build         # Build them into dashboard/build, which the daemon serves
bun run dev           # Work on them live, using the TurboClaw running on this machine
```

`AGENTS.md` has notes for anyone, or any agent, working on the code.

## Project Structure

```
src/
  cli/
    index.ts                 # Arg parsing and command dispatch
    commands/                # start, stop, status, agents, schedule, send, reset-context, setup
  config/
    index.ts                 # Config loader and Zod schema
    edit.ts                  # Changes config.yaml, keeping its comments
  daemon/index.ts            # Foreground daemon, queue polling, scheduler loop
  agents/
    executor.ts              # Runs agents, in Claude Code itself or by way of the files below
    harness.ts               # Which program an agent runs in, and installing the others
    codex.ts                 # Runs an agent in Codex
    opencode.ts              # Runs an agent in OpenCode
    models.ts                # Lists a provider's models
    session-runner.ts        # Talks to either's process, and sees that it ends
  channels/
    telegram.ts              # Bot listener, TelegramStreamer, whitelist auth
    bots.ts                  # Starts and stops bots as settings change
  dashboard/
    server.ts                # Web server for the pages and their API
    api.ts                   # Everything the pages can ask for or change
    types.ts                 # Types shared with the pages
    secrets.ts               # Hides saved keys
  scheduler/index.ts         # Cron scheduler
  lib/
    queue.ts                 # File-based message queue
    logger.ts                # Structured logger with colored symbols
    crash-guard.ts           # Crash loop detection
    transcription.ts         # OpenAI-compatible audio transcription client
    skills.ts                # Finding, linking and sharing skills
    harness-sessions.ts      # Which conversation in each belongs to which session
    mcp.ts                   # Gives agents their MCP servers, and tests them
    goals.ts                 # Long-term goals, and what agents are told about them
    goal-wake.ts             # Wakes agents for goals and tasks, and takes results back
    role.ts                  # Reads an agent's ROLE.md
    limits.ts                # What agents may use, and holding work back
    memory.ts                # What agents remember, and what they start with
    memory-import.ts         # Takes in memories from files
    memory-tidy.ts           # The weekly job
    store.ts                 # What the goals and memory databases have in common
    history.ts               # Record of every run and check
    versions.ts              # Previous versions, for undo
    templates.ts             # Agent workspace scaffolding and memory setup
dashboard/                   # The dashboard's pages (SvelteKit)
tests/                       # bun:test test suite
examples/config.yaml         # Documented configuration example
skills/                      # Bundled skill files
templates/                   # Agent workspace template files
```

## License

MIT
