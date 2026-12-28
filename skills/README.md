# TurboClaw Bundled Skills

These skills are automatically installed on every agent. Agents that were made before one was added get it when TurboClaw next starts. They provide essential functionality tightly integrated with the TurboClaw system.

## Bundled Skills

### turboclaw-memory
Complete memory management with three modes:
- **Log mode** - Append highlights to daily logs throughout the day
- **Consolidate mode** - Summarize all daily logs to MEMORY.md and reset conversation
- **Recall mode** - Search and retrieve past memories

When creating an agent, you'll be prompted to set up automatic memory management schedules:
- Daily consolidation (2am)
- Regular context clearing (every 6 hours)

See: [turboclaw-memory/SKILL.md](./turboclaw-memory/SKILL.md)

### turboclaw-send-user-message
Send messages directly to users through TurboClaw's messaging system. Enables agents to proactively communicate with users via configured channels (Telegram, etc.).

See: [turboclaw-send-user-message/SKILL.md](./turboclaw-send-user-message/SKILL.md)

### turboclaw-schedule
View and manage scheduled tasks from within an agent. Allows agents to:
- List their own scheduled tasks
- Check when tasks will run next
- Understand their automated workflows

See: [turboclaw-schedule/SKILL.md](./turboclaw-schedule/SKILL.md)

### turboclaw-goals
Plan work that goes on for days or weeks, and carry on with it each session. It covers when to use a goal; `turboclaw goal help` covers how.

See: [turboclaw-goals/SKILL.md](./turboclaw-goals/SKILL.md)

## Why These Are Bundled

These skills are tightly coupled to TurboClaw's core functionality:
- **Memory** - Essential for long-running agents to maintain context
- **Send User Message** - Core communication infrastructure
- **Goals** - Keeps long-term work on track between sessions
- **Schedule** - Integration with TurboClaw's scheduling system

By bundling them, we ensure:
- Every agent has consistent baseline capabilities
- Skills stay in sync with TurboClaw core
- No manual installation or configuration needed
- Version compatibility is guaranteed

## Adding More Skills

Put your own skills in `~/.turboclaw/skills`, one folder each with a `SKILL.md` inside. To use other folders as well, list them in `config.yaml`, or add them from the dashboard's Skills page:

```yaml
skill_directories:
  - ~/projects/my-skills
```

These skills are:
- Offered when you create an agent, and as checkboxes on each agent's page in the dashboard
- Linked (not copied) to agents, so an edit reaches every agent that uses it
- Ignored if their name starts with `turboclaw-` (reserved for bundled skills)

Bundled skills are only for TurboClaw-essential functionality that every agent needs.
