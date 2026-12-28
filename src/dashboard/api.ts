/**
 * Everything the dashboard can read and change. It works on TurboClaw's own
 * files, so changes made any other way show up here too.
 */

import fs from "fs";
import os from "os";
import path from "path";
import { MODEL_SHORTHANDS, expandPath, loadConfig, parseConfig, unexpandPath, type Config, type McpServerConfig } from "../config";
import { editConfig, setValue } from "../config/edit";
import type { McpStatuses } from "../agents/executor";
import { harnessFor, harnessTitle } from "../agents/harness";
import { createBot } from "../channels/telegram";
import { createAgent } from "../cli/commands/agents";
import { hashText, isInside, lstatOrNull, writeFileAtomic } from "../lib/files";
import { GoalError, type GoalStatus } from "../lib/goals";
import { DEFAULT_LIMITS, isCharged, limitsOf, reachedLimit, usedToday } from "../lib/limits";
import { StoreError } from "../lib/store";
import { removeWake, returnResult, wakeAgents } from "../lib/goal-wake";
import type { Check, RunSummary } from "../lib/history";
import { createLogger } from "../lib/logger";
import { testMcpServer } from "../lib/mcp";
import * as Skills from "../lib/skills";
import { fillTemplate, instructionsPath } from "../lib/templates";
import { Versions } from "../lib/versions";
import { getNextRunTime, loadTaskFiles, runCondition, runTask, saveTask, taskId, validateTask, type Task, type TaskFile } from "../scheduler";
import { hideSecrets, lastFew, restoreSecrets } from "./secrets";
import type { DashboardOptions } from "./server";
import type * as T from "./types";

const logger = createLogger("dashboard");
const DAY = 86_400_000;
const MAX_TEXT_FILE = 512 * 1024;
const FILE_NAMES = { instructions: "AGENTS.md", role: "ROLE.md", heartbeat: "HEARTBEAT.md" } as const;

/** Something the person using the dashboard can act on. Its message is shown to them. */
export class UserError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const notFound = (what: string) => new UserError(`${what} no longer exists.`, 404);
const real = (p: string) => (fs.existsSync(p) ? fs.realpathSync(p) : p);
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

/** Split a command the way a shell would, without running anything. */
export function splitCommand(line: string): string[] {
  const parts: string[] = [];
  for (const m of line.matchAll(/(?:"((?:\\.|[^"\\])*)"|'([^']*)'|((?:\\.|[^\s"'\\])+))(\s*)/g)) {
    const piece = m[1] !== undefined ? m[1].replace(/\\(["\\$`])/g, "$1") : m[2] ?? m[3]!.replace(/\\(.)/g, "$1");
    const gluedToLast = m.index > 0 && !/\s/.test(line[m.index - 1]!);
    if (gluedToLast) parts[parts.length - 1] += piece;
    else parts.push(piece);
  }
  return parts;
}

export function joinCommand(parts: string[]): string {
  return parts.map((p) => (/^[\w@%+=:,./~-]+$/.test(p) ? p : `'${p.replace(/'/g, `'"'"'`)}'`)).join(" ");
}

const isLoginError = (error = "") =>
  /not logged in|run \/login|authentication_error|invalid (api )?key|token has expired|invalid bearer|incorrect api key|\b401\b/i.test(error);

type McpResult = { tools: string[]; error: string | null; at: number };

/** An agent's page is /agents/<id>, so these can't be ids: they're the dashboard's other pages. */
const PAGE_NAMES = new Set(["activity", "agent", "api", "goals", "jobs", "mcp", "memory", "new", "schedules", "settings", "skills", "tasks"]);

export class Api {
  private versions: Versions;
  private mcpResults: Record<string, McpResult>;
  private seen: string[];
  private lastGood: Config;
  private readonly stateDir: string;

  constructor(private options: DashboardOptions) {
    this.stateDir = path.join(options.baseDir, "state", "dashboard");
    this.versions = new Versions(path.join(options.baseDir, "versions"), () => options.config().history_days);
    this.mcpResults = this.readState("mcp", {});
    this.seen = this.readState("seen", []);
    this.lastGood = options.config();
  }

  async handle(method: string, parts: string[], query: URLSearchParams, body: any): Promise<unknown> {
    const [area = "", id = "", action = ""] = parts;
    switch (`${method} ${area}${id && "/*"}${action && `/${action}`}`) {
      case "GET state": return this.state();
      case "GET activity": return this.activity(query);
      case "GET activity/*": return this.options.history.get(id) ?? Promise.reject(notFound("That activity"));
      case "GET changes": return this.versions.list();
      case "POST undo/*": return this.undo(id);
      case "POST seen": return this.markSeen(text(body.id));
      case "GET folders": return this.folders(query.get("path") ?? "~");
      case "POST power/*": return this.power(id);

      case "GET agents/*/files": return this.agentFiles(id);
      case "GET models": return this.models(query.get("provider") ?? "");
      case "GET new-agent": return this.newAgentFiles();
      case "POST agents": return this.createAgent(body);
      case "PUT agents/*": return this.saveAgent(id, body);
      case "DELETE agents/*": return this.deleteAgent(id, query.get("folder") === "1");
      case "POST agents/*/duplicate": return this.duplicateAgent(id);
      case "PUT agents/*/bot": return this.connectBot(id, text(body.token).trim());
      case "DELETE agents/*/bot": return this.disconnectBot(id);
      case "POST agents/*/test-message": return this.testMessage(id);

      case "GET memories": return this.listMemories(query);
      case "POST memories": return this.addMemory(body);
      case "PUT memories/*": return this.memoryChange(() => this.options.memories.edit(null, Number(id), {
        ...(typeof body.text === "string" && { text: body.text }), ...(typeof body.tag === "string" && { tag: body.tag }),
        ...(typeof body.lasting === "boolean" && { lasting: body.lasting }), ...(typeof body.everyone === "boolean" && { everyone: body.everyone }),
      }));
      case "DELETE memories/*": return this.memoryChange(() => this.options.memories.remove(null, [Number(id)], "Deleted in the dashboard"));
      case "POST memories/*/restore": return this.memoryChange(() => this.options.memories.restore(null, Number(id)));

      case "GET skills/*": return this.skillFiles(id, query.get("folder") ?? undefined);
      case "POST skills": return this.createSkill(body);
      case "PUT skills/*": return this.saveSkill(id, body);
      case "DELETE skills/*": return this.deleteSkill(id, query.get("folder") ?? "");
      case "POST share-skills": return this.shareSkills(body.choices ?? {});
      case "POST skill-folders": return this.addSkillFolder(text(body.path));
      case "DELETE skill-folders": return this.removeSkillFolder(query.get("path") ?? "");

      case "POST mcp": return this.saveMcp(null, body);
      case "PUT mcp/*": return this.saveMcp(id, body);
      case "DELETE mcp/*": return this.deleteMcp(id);
      case "POST mcp/*/test": return this.testMcp(id);

      case "GET goals/*": return this.goal(Number(id));
      case "PUT goals/*/status": return this.setGoalStatus(Number(id), text(body.status));
      case "PUT goals/*/plan": return this.goalChange(() => this.options.goals.setPlan("person", Number(id), text(body.plan), text(body.why) || "Changed in the dashboard", text(body.before)));
      case "PUT goals/*/review": return this.goalChange(() => void this.options.goals.edit("person", Number(id), {
        ...(body.days !== undefined && { review: body.days === null ? null : Number(body.days) }),
        ...(typeof body.askFirst === "boolean" && { askFirst: body.askFirst }),
        ...(typeof body.rules === "string" && { rules: body.rules }),
      }));
      case "POST goal-tasks": return this.addTask(body);
      case "DELETE goal-tasks/*": return this.dropTask(Number(id));
      case "POST goal-tasks/*/answer": return this.answerTask(Number(id), text(body.answer));

      case "POST jobs": return this.saveJob(null, body);
      case "PUT jobs/*": return this.saveJob(id, body);
      case "DELETE jobs/*": return this.deleteJob(id);
      case "POST jobs/*/run": return this.runJob(id);
      case "PUT jobs/*/enabled": return this.enableJob(id, body.enabled === true);
      case "POST test-check": return this.testCheck(text(body.command));

      case "PUT settings": return this.saveSettings(body);
      case "GET settings-file": return this.settingsFile();
      case "PUT settings-file": return this.saveSettingsFile(body);
      case "PUT keys": return this.saveKey(body);
      case "DELETE keys": return this.deleteKey(query.get("kind") ?? "", query.get("name") ?? "");
      default: throw new UserError("Not found", 404);
    }
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  private async config(): Promise<{ config: Config; error?: string }> {
    try {
      this.lastGood = await loadConfig(this.options.configPath);
      return { config: this.lastGood };
    } catch (error) {
      return { config: this.lastGood, error: (error as Error).message };
    }
  }

  /** For changes: working from old settings could lose something. */
  private async currentConfig(): Promise<Config> {
    const { config, error } = await this.config();
    if (error) throw new UserError(`The settings file has a mistake in it. Fix that first: ${error}`);
    return config;
  }

  private agent(config: Config, id: string) {
    const agent = Object.hasOwn(config.agents, id) ? config.agents[id] : undefined;
    if (!agent) throw notFound("That agent");
    return agent;
  }

  private async state(): Promise<T.State> {
    const { config, error: configError } = await this.config();
    const { history, bots, tasksDir } = this.options;
    const entries = history.all();
    const active = history.active();
    const shared = Skills.listSkills(config.skill_directories);

    const lastRun = new Map<string, RunSummary>();
    const lastJobRun = new Map<string, RunSummary>();
    const lastCheck = new Map<string, Check>();
    const tokens = new Map<string, number>();
    const monthAgo = Date.now() - 30 * DAY;
    for (const e of entries) {
      if (e.kind === "check") {
        if (!lastCheck.has(e.jobId)) lastCheck.set(e.jobId, e);
        continue;
      }
      if (!lastRun.has(e.agentId)) lastRun.set(e.agentId, e);
      if (e.jobId && !lastJobRun.has(e.jobId)) lastJobRun.set(e.jobId, e);
      if (e.startedAt > monthAgo) tokens.set(e.agentId, (tokens.get(e.agentId) ?? 0) + e.tokens);
    }

    const problems: T.Problem[] = [];
    if (configError) problems.push({ id: `config:${configError}`, title: "The settings file has a mistake in it", why: `${configError}. TurboClaw is still using the last good version.`, page: "settings", past: false });

    const agents = Object.entries(config.agents).map(([id, a]): T.Agent => {
      const installed = Skills.agentSkills(a.working_directory, shared);
      const status = bots.status.get(id);
      const doing = active.find((r) => r.agentId === id);
      const last = lastRun.get(id) ?? null;
      const harness = harnessFor(a.provider, config.providers[a.provider]);
      const signIn = {
        claude: { to: "Claude", how: "Sign in again on the machine TurboClaw runs on, or replace its key." },
        codex: { to: "OpenAI", how: "Add an OpenAI key under Keys, or run “codex login --device-auth” on the machine TurboClaw runs on." },
        opencode: { to: a.provider, how: `Replace the key for ${a.provider} under Keys.` },
      }[harness];
      const mcp = (a.mcp_servers ?? []).filter((m) => Object.hasOwn(config.mcp_servers, m));

      if (status?.error && !this.options.power.paused()) problems.push({ id: `bot:${id}:${status.error}`, title: `${a.name}’s Telegram bot isn’t connected`, why: `${status.error}.`, page: "agent", about: id, past: false });
      if (last?.status === "failed" && isLoginError(last.error)) problems.push({ id: `login:${last.id}`, title: `${a.name} isn’t signed in to ${signIn.to}`, why: `Its last run was refused. ${signIn.how}`, page: "settings", past: true });
      if (fs.existsSync(path.join(a.working_directory, "CLAUDE.md")) && fs.existsSync(path.join(a.working_directory, "AGENTS.md"))) {
        problems.push({ id: `files:${id}`, title: `${a.name} has two instruction files`, why: "Only CLAUDE.md is used. Delete one of CLAUDE.md and AGENTS.md from its folder.", page: "agent", about: id, past: false });
      }
      for (const s of installed.filter((s) => s.state === "broken")) {
        problems.push({ id: `skill:${id}:${s.name}`, title: `${a.name} can’t use the skill ${s.name}`, why: "The skill was moved or deleted. Saving the agent clears it.", page: "agent", about: id, past: false });
      }
      return {
        id, name: a.name, about: a.about ?? "", provider: a.provider, model: a.model,
        folder: unexpandPath(a.working_directory),
        extraFolders: (a.extra_folders ?? []).map((f) => ({ path: unexpandPath(f.path), about: f.about ?? "", missing: !fs.existsSync(f.path) })),
        memory: a.memory_mode === "isolated" ? "own" : "shared", important: a.important === true,
        bot: a.telegram ? { ...status } : null,
        doing: doing ? { title: doing.jobName ?? (doing.source === "heartbeat" ? "Heartbeat" : doing.request.split("\n")[0]!.slice(0, 100)), since: doing.startedAt } : null,
        skills: installed.filter((s) => s.state === "link").map((s) => s.name),
        ownSkills: installed.filter((s) => s.state === "own").map((s) => s.name),
        mcp, heartbeat: a.heartbeat?.interval || 0, tokens: tokens.get(id) ?? 0, last,
      };
    });
    const nameOf = (id: string) => config.agents[id]?.name ?? id;

    const { tasks, broken } = await this.tasks();
    for (const file of broken) problems.push({ id: `task:${file}`, title: `The schedule file ${path.basename(file)} can’t be read`, why: "It won’t run until the file is fixed or deleted.", page: "jobs", past: false });
    const jobs = tasks.map(({ filename, task }): T.Job => {
      const id = taskId(filename);
      const run = lastJobRun.get(id);
      const check = lastCheck.get(id);
      const isCheckNewer = check && (!run || check.at > run.startedAt);
      let problem: string | null = null;
      let next: number | null = null;
      try {
        next = getNextRunTime(task.schedule, new Date(), config.timezone).getTime();
      } catch {
        problem = "Its schedule doesn’t make sense, so it never runs";
      }
      if (!problem && task.action.agent && !config.agents[task.action.agent]) problem = "Its agent no longer exists";
      const lasting = problem !== null;
      // A failure stays until the job next really runs: finding nothing to do doesn't fix it
      const failure = isCheckNewer && check.result === "broken" ? check : run?.status === "failed" ? run : undefined;
      if (!problem && failure && !this.seen.includes(`job:${failure.id}`)) {
        problem = failure.kind === "check" ? `Its check isn’t working: ${failure.error ?? "unknown error"}` : failure.error || "It failed";
      }
      if (problem && task.enabled) {
        problems.push({
          id: lasting ? `job:${id}:${problem}` : `job:${failure!.id}`, title: lasting ? `${task.name} can’t run` : `${task.name} failed`,
          why: problem.split("\n")[0]!.slice(0, 200), page: "jobs", about: id, past: !lasting,
        });
      }
      return {
        id, name: task.name, type: task.action.type, agent: task.action.agent ?? "", message: task.action.message ?? "",
        command: task.action.command ?? "", cron: task.schedule, enabled: task.enabled, check: task.action.condition ?? "",
        replyTo: task.action.replyTo ?? "",
        last: isCheckNewer ? { at: check.at, result: check.result } : run ? { at: run.startedAt, result: run.status, run: run.id } : null,
        next: task.enabled ? next : null, running: active.some((r) => r.jobId === id), problem,
      };
    });

    const goals = this.goals(new Map(tasks.map((t) => [taskId(t.filename), t.task])));
    const used = usedToday(entries, config);
    const limits = new Map(Object.keys(config.agents).map((id) => reachedLimit(entries, config, id)).flatMap((r) => (r ? [[r.who, r.why] as const] : [])));
    for (const [who, why] of limits) problems.push({ id: `limit:${who}`, title: who === "all" ? "Your agents have reached today’s limit" : `${nameOf(who)} has reached today’s limit`, why: `${why}. Work they start by themselves waits until tomorrow, or until you raise it.`, page: "settings", past: false });

    for (const provider of new Set(Object.values(config.agents).map((a) => a.provider))) {
      const window = this.options.plans.nearlyUsed(provider, limitsOf(config).plan_percent);
      if (window) problems.push({ id: `plan:${provider}:${window.name}`, title: `Your ${provider} plan is nearly used up`, why: `${window.percent}% of its ${window.name} allowance is gone. Only agents marked as important start work by themselves until it starts again.`, page: "settings", past: false });
    }

    const singles = this.singles();
    for (const t of singles.filter((t) => t.status === "waiting")) problems.push({ id: `goal-task:${t.id}:${hashText(t.said)}`, title: `${nameOf(t.agent)} is waiting for an answer`, why: `${t.title}: ${t.said}`.slice(0, 300), ...(t.goal === null ? { page: "tasks" } : { page: "goals", about: String(t.goal) }), past: true });
    for (const goal of goals.filter((g) => g.stopped !== null)) {
      problems.push({ id: `goal-stopped:${goal.id}:${hashText(goal.stopped!)}:${goal.done}`, title: `The goal “${goal.title}” was paused`, why: `${goal.stopped}.`, page: "goals", about: String(goal.id), past: true });
    }
    for (const goal of goals.filter((g) => g.status === "active")) {
      for (const t of goal.waiting.filter((t) => !t.single)) problems.push({ id: `goal-task:${t.id}:${hashText(t.reason)}`, title: `${nameOf(t.agent)} is waiting for an answer`, why: `${t.title}: ${t.reason}`.slice(0, 300), page: "goals", about: String(goal.id), past: true });
    }

    const mcp = Object.entries(config.mcp_servers).map(([id, server]): T.Mcp => {
      const result = this.mcpResults[id];
      const usedBy = agents.filter((a) => a.mcp.includes(id)).map((a) => a.id);
      if (result?.error && usedBy.length) problems.push({ id: `mcp:${id}`, title: `The ${id} server isn’t connecting`, why: `${result.error}.`, page: "mcp", about: id, past: false });
      return {
        id, about: server.about ?? "", kind: server.url ? "url" : "command",
        target: server.url ?? joinCommand([server.command!, ...(server.args ?? [])]),
        keys: Object.entries((server.url ? server.headers : server.env) ?? {}).map(([name, value]) => ({ name, end: lastFew(value) })),
        tools: result?.tools ?? [], error: result?.error ?? null, checked: result?.at ?? 0, usedBy,
      };
    });

    return {
      timezone: config.timezone,
      power: { paused: this.options.power.paused(), startedAt: this.options.power.startedAt, restarting: this.options.power.restarting() },
      models: Object.values(MODEL_SHORTHANDS),
      agents,
      skills: shared.map((s) => ({
        name: s.name, folder: s.builtIn ? "" : unexpandPath(s.folder), about: s.about, builtIn: s.builtIn, hidden: s.hidden,
        usedBy: s.hidden ? [] : agents.filter((a) => a.skills.includes(s.name)).map((a) => a.id),
      })),
      copies: this.copies(config, shared, 60_000).map(({ options, ...c }) => ({ ...c, options: options.map((o) => ({ ...o, label: o.value === "shared" ? "The shared copy" : `${nameOf(o.value)}’s copy` })) })),
      folders: [
        // Not worth showing while it's empty and skills are kept in an added folder
        ...(Skills.newSkillsDir(config.skill_directories) === Skills.defaultSkillsDir() ? [{ path: unexpandPath(Skills.defaultSkillsDir()), kind: "default" as const, missing: false }] : []),
        ...config.skill_directories.map((f) => ({ path: unexpandPath(f), kind: "added" as const, missing: !fs.existsSync(f) })),
        { path: "", kind: "builtIn" as const, missing: false },
      ],
      mcp, jobs, goals, tasks: singles.filter((t) => t.goal === null),
      used: { isCharged: Object.keys(config.agents).some((id) => isCharged(config, id)), total: used.cost, agents: Object.fromEntries([...used.agents].map(([id, u]) => [id, u.cost])) },
      plans: this.options.plans.all(),
      recent: entries.filter((e): e is RunSummary => e.kind === "run").slice(0, 8),
      activity: entries[0]?.id ?? "",
      problems: problems.filter((p) => !p.past || !this.seen.includes(p.id)),
      settings: {
        limits: limitsOf(config),
        defaultModel: config.default_model ?? "claude-sonnet-5-6",
        historyDays: config.history_days,
        voice: { enabled: config.transcription?.enabled ?? false, provider: config.transcription?.provider ?? "", model: config.transcription?.model ?? "" },
        users: config.allowed_users ?? [],
        providers: Object.entries(config.providers).map(([name, p]) => ({
          name, end: lastFew(p.api_key), url: p.base_url ?? "", harness: harnessFor(name, p),
          usedBy: [...agents.filter((a) => a.provider === name).map((a) => a.name), ...(config.transcription?.enabled && config.transcription.provider === name ? ["Voice messages"] : [])],
        })),
        env: Object.entries(config.env).map(([name, value]) => ({ name, end: lastFew(value) })),
      },
    };
  }

  private goals(jobs: Map<string, Task>): T.Goal[] {
    const { goals } = this.options;
    try {
      return goals.goals().map((g) => {
        const parts = goals.partsOf(g.id).map((p) => p.task);
        const open = [...goals.tasks(g.id), ...parts].filter((t) => t.status !== "done" && t.status !== "dropped");
        const readings = goals.entries(g.id, ["measure"]);
        const job = jobs.get(`goal-${g.id}`);
        return {
          id: g.id, agent: g.agent, title: g.title, outcome: g.outcome, status: g.status, start: g.start, due: g.due, measure: g.measure, target: g.target,
          now: readings[0]?.value ?? null, first: readings.at(-1)?.value ?? null, done: goals.entries(g.id, ["done"], 10_000).length + parts.filter((t) => t.status === "done").length, open: open.length,
          stopped: g.status === "paused" && goals.entries(g.id, ["status"], 1)[0]?.by === "turboclaw" ? goals.entries(g.id, ["decision"], 1)[0]?.text ?? "" : null,
          waiting: open.filter((t) => t.status === "waiting").map((t) => ({ id: t.id, agent: t.agent, title: t.title, reason: goals.lastSaid(t)?.text ?? "", single: t.goal_id !== g.id })),
          doing: open.filter((t) => t.status === "doing").map((t) => ({ id: t.id, agent: t.agent, title: t.title })),
          reviewEvery: g.review_every, nextReview: goals.nextReview(g), askFirst: g.ask_first === 1, rules: g.rules,
          wake: job?.enabled ? job.schedule : null,
        };
      });
    } catch (error) {
      logger.error("Could not read the goals", error);
      return [];
    }
  }

  /** Those still open, and those finished in the last week. */
  private singles(): T.SingleTask[] {
    const { goals } = this.options;
    try {
      return goals.singles(new Date(Date.now() - 7 * DAY).toISOString().slice(0, 10)).map(({ goal, task: t }) => {
        const last = goals.lastSaid(t);
        return { id: t.id, title: t.title, agent: t.agent, from: goal.agent === t.agent ? null : goal.agent, goal: goal.part_of, status: t.status, due: t.due, said: last?.text ?? "", link: last?.link ?? null };
      });
    } catch (error) {
      logger.error("Could not read the tasks", error);
      return [];
    }
  }

  private async addTask(body: any) {
    const { goals, queueDir } = this.options;
    const { config } = await this.config();
    const agent = text(body.agent);
    this.agent(config, agent);
    const task = this.goalChange(() => goals.addSingle("person", agent, { title: text(body.title), details: text(body.details), partOf: Number(body.goal) || undefined }));
    await wakeAgents(goals, task.goal_id, [agent], config, queueDir);
  }

  private async dropTask(id: number) {
    const { goals, queueDir } = this.options;
    this.goalChange(() => goals.dropTask("person", id, "Dropped by your person"));
    await returnResult(goals, id, (await this.config()).config, queueDir);
  }

  private goal(id: number): T.GoalDetail {
    return this.goalChange(() => {
      const { goals } = this.options;
      const goal = goals.goal(id);
      const parts = goals.partsOf(id);
      return {
        plan: goal.plan,
        tasks: [...goals.tasks(id), ...parts.map((p) => p.task)].map(({ goal_id, ...t }) => ({ ...t, single: goal_id !== id, routine: t.every ? goals.routine({ goal_id, ...t }, goal) : null })),
        log: [...goals.entries(id), ...parts.flatMap((p) => goals.entries(p.goal.id).filter((e) => e.kind !== "status"))].sort((a, b) => b.id - a.id).filter((e) => e.text).map((e) => ({ id: e.id, at: e.at, task: e.task_id, by: e.by, kind: e.kind, text: e.text, link: e.link, value: e.value })),
      };
    });
  }

  /** Save the answer, and let the agent get on with it straight away. */
  private async answerTask(id: number, answer: string) {
    const { goals, queueDir } = this.options;
    const task = this.goalChange(() => {
      goals.answerTask("person", id, answer);
      return goals.task(id);
    });
    const woken = goals.goal(task.goal_id).status === "active" ? await wakeAgents(goals, task.goal_id, [task.agent], (await this.config()).config, queueDir) : [];
    return { woken: woken.length > 0 };
  }

  private setGoalStatus(id: number, status: string) {
    if (!["active", "paused", "done", "dropped"].includes(status)) throw new UserError("Choose what should happen to it.");
    this.goalChange(() => this.options.goals.setStatus("person", id, status as GoalStatus));
    if (status === "done" || status === "dropped") removeWake(this.options.tasksDir, id);
  }

  /** What a goal refuses is for the person to see. */
  private goalChange<V>(work: () => V): V {
    try {
      return work();
    } catch (error) {
      throw error instanceof GoalError ? new UserError(error.message) : error;
    }
  }

  private async activity(query: URLSearchParams): Promise<T.ActivityPage> {
    const { config } = await this.config();
    const agent = query.get("agent");
    const source = query.get("source");
    const failed = query.get("failed") === "1";
    const count = Math.min(Number(query.get("count")) || 60, 1000);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: config.timezone, dateStyle: "short" });

    const shown: T.ActivityPage["entries"] = [];
    const groups = new Map<string, T.CheckGroup>();
    for (const e of this.options.history.all()) {
      if (agent && e.agentId !== agent) continue;
      if (source === "message" ? e.kind !== "run" || e.source !== "message" : source && e.jobId !== source) continue;
      if (failed && !(e.kind === "run" ? e.status === "failed" : e.result === "broken")) continue;
      if (e.kind === "run") {
        shown.push(e);
      } else {
        const key = [day.format(e.at), e.jobId, e.result, e.error].join("|");
        const group = groups.get(key);
        if (group) {
          group.count++;
          group.from = e.at;
          continue;
        }
        const { kind: _kind, at, ...rest } = e;
        const fresh: T.CheckGroup = { kind: "checks", ...rest, count: 1, from: at, to: at };
        groups.set(key, fresh);
        shown.push(fresh);
      }
      // One more than asked for, to know whether there is another page
      if (shown.length > count) break;
    }
    return { entries: shown.slice(0, count), more: shown.length > count };
  }

  // ── Stop, start and restart ───────────────────────────────────────────────

  private async power(action: string) {
    const { power } = this.options;
    if (action === "stop") await power.stop();
    else if (action === "start") await power.start();
    else if (action === "restart") power.restart();
    else throw new UserError("Not found", 404);
  }

  // ── Undo ──────────────────────────────────────────────────────────────────

  private async undo(id: string) {
    try {
      const { label } = await this.versions.undo(id);
      await this.reload();
      return { label };
    } catch (error) {
      throw new UserError((error as Error).message, 409);
    }
  }

  private markSeen(id: string) {
    this.seen = [...this.seen.filter((s) => s !== id), id].slice(-500);
    this.writeState("seen", this.seen);
  }

  // ── Agents ────────────────────────────────────────────────────────────────

  private filePath(workspace: string, file: T.AgentFile): string {
    if (file === "instructions") return instructionsPath(workspace);
    return path.join(workspace, FILE_NAMES[file]);
  }

  private async agentFiles(id: string): Promise<T.AgentFiles> {
    const { config } = await this.config();
    const dir = this.agent(config, id).working_directory;
    const read = (file: T.AgentFile) => {
      const p = this.filePath(dir, file);
      const content = fs.existsSync(p) ? fs.readFileSync(p, "utf-8") : null;
      return { name: path.basename(p), text: content ?? "", hash: content === null ? "" : hashText(content) };
    };
    return { instructions: read("instructions"), role: read("role"), heartbeat: read("heartbeat") };
  }

  private async listMemories(query: URLSearchParams): Promise<T.MemoryPage> {
    const count = Math.min(Number(query.get("count")) || 50, 1000);
    const kind = query.get("kind");
    const filter = {
      agent: query.get("agent") || undefined, tag: query.get("tag") || undefined, removed: kind === "removed", limit: count + 1,
      ...((kind === "lasting" || kind === "short") && { kind: kind as "lasting" | "short" }),
    };
    const words = query.get("words")?.trim();
    const { memories } = this.options;
    const found = words ? memories.search(null, words, filter) : memories.list(null, filter);
    return {
      // One more than asked for, to know whether there is another page
      memories: found.slice(0, count).map(({ replaced_by: _replaced, shared, everyone, ...m }) => ({ ...m, shared: shared === 1, everyone: everyone === 1 })),
      hasMore: found.length > count,
    };
  }

  private async addMemory(body: any) {
    const { config } = await this.config();
    const agent = this.agent(config, text(body.agent));
    this.memoryChange(() => this.options.memories.add(text(body.agent), { text: text(body.text), tag: text(body.tag), lasting: body.lasting === true, shared: agent.memory_mode !== "isolated" }));
  }

  /** What it refuses is for the person to see. */
  private memoryChange(work: () => unknown): void {
    try {
      work();
    } catch (error) {
      throw error instanceof StoreError ? new UserError(error.message) : error;
    }
  }

  private newAgentFiles(): T.AgentFiles {
    const file = (key: T.AgentFile, content: string) => ({ name: FILE_NAMES[key], text: content, hash: "" });
    return {
      instructions: file("instructions", fillTemplate("AGENTS.md", {}) ?? ""),
      role: file("role", fillTemplate("ROLE.md", {}) ?? ""),
      heartbeat: file("heartbeat", fillTemplate("HEARTBEAT.md", {}) ?? ""),
    };
  }

  /** Everything saving an agent might write to, so it can all be undone. */
  private agentPaths(dir: string): string[] {
    if (!lstatOrNull(dir)) return [dir];
    return [
      Skills.agentSkillsDir(dir), path.join(dir, "ONBOARDING.md"),
      ...(["instructions", "role", "heartbeat"] as const).map((f) => real(this.filePath(dir, f))),
    ];
  }

  private async models(provider: string): Promise<T.Models> {
    const { config } = await this.config();
    const harness = harnessFor(provider, config.providers[provider]);
    if (harness === "claude") return { models: Object.values(MODEL_SHORTHANDS) };
    const { ready, error } = this.options.harnesses.prepare(harness);
    if (!ready) return { models: [], ...(error ? { error } : { installing: true }) };
    try {
      return { models: await this.options.harnesses.models(harness, provider, config.providers[provider]) };
    } catch (error) {
      logger.warn("Could not list the models", { provider, error: (error as Error).message });
      return { models: [], error: `Couldn’t get the list of models from ${harness === "codex" ? harnessTitle(harness) : provider}. You can type the name of one.` };
    }
  }

  /** So that its harness is there by the time the agent is first asked something. */
  private prepareFor(config: Config, provider: string) {
    const harness = harnessFor(provider, config.providers[provider]);
    if (harness !== "claude") this.options.harnesses.prepare(harness);
  }

  private checkAgent(config: Config, input: any): T.AgentInput {
    const agent: T.AgentInput = {
      name: text(input.name).trim(), about: text(input.about).trim(), provider: text(input.provider), model: text(input.model).trim(),
      folder: text(input.folder).trim(), memory: input.memory === "shared" ? "shared" : "own", ...(typeof input.important === "boolean" && { important: input.important }),
      skills: strings(input.skills), mcp: strings(input.mcp).filter((m) => Object.hasOwn(config.mcp_servers, m)),
      heartbeat: Number(input.heartbeat) || 0, files: input.files ?? {},
    };
    if (!agent.name) throw new UserError("Give the agent a name.");
    if (!agent.model) throw new UserError("Choose a model.");
    if (!Object.hasOwn(config.providers, agent.provider)) throw new UserError("Choose a provider.");
    if (agent.folder) agent.folder = this.homeFolder(agent.folder);
    if (Array.isArray(input.extraFolders)) {
      agent.extraFolders = input.extraFolders.map((f: any) => ({ path: unexpandPath(this.homeFolder(text(f?.path))), about: text(f?.about).trim() }));
      if (new Set(agent.extraFolders!.map((f) => f.path)).size < agent.extraFolders!.length) throw new UserError("The same extra folder is there twice.");
    }
    return agent;
  }

  /** Extra folders as they are written in the settings file. */
  private extraFolders(input: T.AgentInput) {
    return input.extraFolders?.length ? input.extraFolders.map((f) => ({ path: f.path, ...(f.about && { about: f.about }) })) : undefined;
  }

  /** Save edited files, refusing if someone else (often the agent itself) changed one meanwhile. */
  private writeAgentFiles(dir: string, files: T.AgentInput["files"]) {
    for (const [key, file] of Object.entries(files)) {
      if (!Object.hasOwn(FILE_NAMES, key) || !file) continue;
      const p = this.filePath(dir, key as T.AgentFile);
      const current = fs.existsSync(p) ? hashText(fs.readFileSync(p)) : "";
      if (current !== file.hash) throw new UserError(`${path.basename(p)} changed while you were editing it. Copy your changes, then reload the page.`, 409);
      writeFileAtomic(p, text(file.text));
    }
  }

  private async createAgent(body: any): Promise<T.Saved> {
    const config = await this.currentConfig();
    const input = this.checkAgent(config, body);
    const base = slug(input.name) || "agent";
    let id = base;
    const isTaken = (name: string) => PAGE_NAMES.has(name) || Object.hasOwn(config.agents, name) || (!input.folder && fs.existsSync(path.join(config.workspace.path, name)));
    for (let n = 2; isTaken(id); n++) id = `${base}-${n}`;
    const dir = input.folder || path.join(config.workspace.path, id);
    this.checkFolderIsFree(config, dir, id);

    const { undo } = await this.versions.change(`Created ${input.name}`, { edits: [real(this.options.configPath), ...this.agentPaths(dir)] }, async () => {
      await createAgent(
        {
          id, name: input.name, about: input.about, provider: input.provider, model: input.model, working_directory: dir,
          memory_mode: input.memory === "own" ? "isolated" : "shared", heartbeat: this.heartbeat(config, input.heartbeat),
          skills: input.skills, mcp_servers: input.mcp,
        },
        this.options.configPath
      );
      if (input.important) editConfig(this.options.configPath, (doc) => setValue(doc, ["agents", id, "important"], true));
      if (input.extraFolders?.length) editConfig(this.options.configPath, (doc) => setValue(doc, ["agents", id, "extra_folders"], this.extraFolders(input)));
      // The person wrote the instructions, so the agent needn't ask who it is
      if (input.files.instructions) fs.rmSync(path.join(dir, "ONBOARDING.md"), { force: true });
      const files = Object.fromEntries(Object.entries(input.files).map(([key, file]) => {
        const p = this.filePath(dir, key as T.AgentFile);
        return [key, { text: text(file?.text), hash: fs.existsSync(p) ? hashText(fs.readFileSync(p)) : "" }];
      }));
      this.writeAgentFiles(dir, files);
    });
    await this.reload();
    this.prepareFor(config, input.provider);
    return { undo, id };
  }

  private async saveAgent(id: string, body: any): Promise<T.Saved> {
    const config = await this.currentConfig();
    const before = this.agent(config, id);
    const input = this.checkAgent(config, body);
    const dir = input.folder || before.working_directory;
    if (dir !== before.working_directory) {
      this.checkFolderIsFree(config, dir, id);
      if (!fs.existsSync(dir)) throw new UserError("That folder doesn’t exist.");
    }
    const wasOwn = before.memory_mode === "isolated";
    const edits = [real(this.options.configPath), ...this.agentPaths(dir)];

    const { undo } = await this.versions.change(`Changed ${input.name}`, { edits }, () => {
      this.writeAgentFiles(dir, input.files);
      Skills.setAgentSkills(dir, input.skills, Skills.listSkills(config.skill_directories));
      editConfig(this.options.configPath, (doc) => {
        const set = (key: string, value: unknown) => setValue(doc, ["agents", id, key], value);
        set("name", input.name);
        set("about", input.about || undefined);
        set("provider", input.provider);
        if (input.model !== before.model) set("model", input.model);
        if (dir !== before.working_directory) set("working_directory", unexpandPath(dir));
        if (input.extraFolders) set("extra_folders", this.extraFolders(input));
        if (input.important !== undefined) set("important", input.important || undefined);
        if ((input.memory === "own") !== wasOwn) set("memory_mode", input.memory === "own" ? "isolated" : "shared");
        // Without a list the agent uses Claude Code's own servers: don't cut it off by saving something else
        if (before.mcp_servers || input.mcp.length) set("mcp_servers", input.mcp);
        if (input.heartbeat !== (before.heartbeat?.interval || 0)) {
          setValue(doc, ["agents", id, "heartbeat", "interval"], input.heartbeat || false);
          const chat = before.heartbeat?.telegram_chat_id ?? config.allowed_users?.[0];
          if (chat) setValue(doc, ["agents", id, "heartbeat", "telegram_chat_id"], chat);
        }
      });
    });
    await this.reload();
    this.prepareFor(config, input.provider);
    return { undo, id };
  }

  private heartbeat(config: Config, seconds: number) {
    const chat = config.allowed_users?.[0];
    return { interval: seconds || (false as const), ...(chat && { telegram_chat_id: chat }) };
  }

  private checkFolderIsFree(config: Config, dir: string, id: string) {
    const other = Object.entries(config.agents).find(([otherId, a]) => otherId !== id && real(a.working_directory) === real(dir));
    if (other) throw new UserError(`${other[1].name} already uses that folder.`);
  }

  private async duplicateAgent(id: string): Promise<T.Saved> {
    const { config } = await this.config();
    const a = this.agent(config, id);
    const files = await this.agentFiles(id);
    const shared = Skills.listSkills(config.skill_directories);
    return this.createAgent({
      name: `${a.name} copy`, about: a.about, provider: a.provider, model: a.model, folder: "",
      memory: a.memory_mode === "isolated" ? "own" : "shared", mcp: a.mcp_servers ?? [], heartbeat: 0, extraFolders: a.extra_folders,
      skills: Skills.agentSkills(a.working_directory, shared).filter((s) => s.state === "link").map((s) => s.name),
      files: { instructions: files.instructions, role: files.role, heartbeat: files.heartbeat },
    });
  }

  private async deleteAgent(id: string, folderToo: boolean): Promise<T.Saved> {
    const config = await this.currentConfig();
    const agent = this.agent(config, id);
    if (this.options.history.active().some((r) => r.agentId === id)) throw new UserError(`${agent.name} is working. Wait for it to finish, then try again.`);
    const dir = agent.working_directory;
    if (folderToo) this.checkFolderCanGo(config, id);
    const jobs = (await this.tasks()).tasks.filter((t) => t.task.action.agent === id && t.task.enabled);

    const { undo } = await this.versions.change(
      `Deleted ${agent.name}`,
      { edits: [real(this.options.configPath), ...jobs.map((j) => j.filename)], removes: folderToo && fs.existsSync(dir) ? [dir] : [] },
      async () => {
        editConfig(this.options.configPath, (doc) => doc.deleteIn(["agents", id]));
        for (const { filename, task } of jobs) await saveTask(filename, { ...task, enabled: false });
      }
    );
    // They stay for 90 days, in case it was a mistake. What it shared is still of use to the others
    if (folderToo) this.memoryChange(() => this.options.memories.remove(null, this.options.memories.list(null, { agent: id, limit: 1_000_000 }).filter((m) => !m.shared).map((m) => m.id), "Its agent was deleted"));
    await this.reload();
    return { undo };
  }

  /** Only a folder made for this agent may be deleted, never a project it was pointed at. */
  private checkFolderCanGo(config: Config, id: string) {
    const dir = config.agents[id]!.working_directory;
    const workspace = path.resolve(config.workspace.path);
    const isOwn = path.dirname(path.resolve(dir)) === workspace && path.basename(dir) !== "shared" && !lstatOrNull(dir)?.isSymbolicLink();
    const holdsAnother = Object.entries(config.agents).some(([other, a]) => other !== id && isInside(real(dir), real(a.working_directory)));
    if (!isOwn || holdsAnother) throw new UserError("Its folder is used for other things too, so it can’t be deleted here. You can still delete just the agent.");
  }

  // ── Telegram bots ─────────────────────────────────────────────────────────

  private async connectBot(id: string, token: string) {
    const config = await this.currentConfig();
    const agent = this.agent(config, id);
    if (!/^\d+:[\w-]{20,}$/.test(token)) throw new UserError("That doesn’t look like a bot token. BotFather gives you one like 123456:ABC….");
    if (!config.allowed_users?.length) throw new UserError("First say who can message your bots, in Settings. Otherwise anyone could.");
    const other = Object.entries(config.agents).find(([otherId, a]) => otherId !== id && a.telegram?.bot_token === token);
    if (other) throw new UserError(`${other[1].name} already uses that bot.`);

    let username: string;
    try {
      username = (await createBot(token).api.getMe(AbortSignal.timeout(10_000) as any)).username;
    } catch (error) {
      const refused = /401|404/.test((error as Error).message);
      throw new UserError(refused ? "Telegram doesn’t accept that token." : "Can’t reach Telegram. Try again in a moment.");
    }
    await this.changeKey((doc) => setValue(doc, ["agents", id, "telegram", "bot_token"], token));
    logger.info("Connected Telegram bot", { agent: agent.name, username });
    await this.reload();
    return { username };
  }

  private async disconnectBot(id: string) {
    this.agent(await this.currentConfig(), id);
    await this.changeKey((doc) => doc.deleteIn(["agents", id, "telegram"]));
    await this.reload();
  }

  private async testMessage(id: string) {
    const { config } = await this.config();
    const agent = this.agent(config, id);
    const bot = this.options.bots.get(id);
    const user = config.allowed_users?.[0];
    if (!bot) throw new UserError("The bot isn’t running.");
    if (!user) throw new UserError("There’s nobody to send it to. Add your Telegram user ID in Settings.");
    try {
      await bot.api.sendMessage(user, `This is a test message from ${agent.name}, sent from the TurboClaw dashboard.`);
    } catch (error) {
      const blocked = /403|chat not found/i.test((error as Error).message);
      throw new UserError(blocked ? "Telegram wouldn’t deliver it. Open the bot in Telegram and press Start first." : "Can’t reach Telegram.");
    }
  }

  // ── Folders ───────────────────────────────────────────────────────────────

  /** A real folder inside the home folder, from what the browser sent. */
  private homeFolder(p: string): string {
    const full = path.resolve(expandPath(p));
    if (!isInside(os.homedir(), full)) throw new UserError("Choose a folder inside the home folder.");
    return full;
  }

  private folders(p: string): T.FolderListing {
    const dir = this.homeFolder(p);
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      throw new UserError("That folder can’t be opened.");
    }
    const isFolder = (name: string) => {
      if (name.startsWith(".") && ![".turboclaw", ".claude"].includes(name)) return false;
      return fs.statSync(path.join(dir, name), { throwIfNoEntry: false })?.isDirectory() ?? false;
    };
    return {
      path: unexpandPath(dir),
      skills: Skills.skillsIn(dir).length,
      folders: names.filter((n) => { try { return isFolder(n); } catch { return false; } })
        .sort((a, b) => a.localeCompare(b))
        .map((name) => ({ name, skills: Skills.skillsIn(path.join(dir, name)).length })),
    };
  }

  // ── Skills ────────────────────────────────────────────────────────────────

  private findSkill(config: Config, name: string, folder?: string): Skills.Skill {
    const found = Skills.listSkills(config.skill_directories).find((s) =>
      s.name === name && (folder === undefined ? !s.hidden : folder === "" ? s.builtIn : !s.builtIn && s.folder === path.resolve(expandPath(folder))));
    if (!found) throw notFound("That skill");
    return found;
  }

  private editableSkill(config: Config, name: string, folder: string): Skills.Skill {
    const skill = this.findSkill(config, name, folder);
    if (skill.builtIn) throw new UserError("This skill comes with TurboClaw, so it can’t be changed here.");
    return skill;
  }

  private async skillFiles(name: string, folder?: string): Promise<{ folder: string; files: T.SkillFile[] }> {
    const { config } = await this.config();
    const skill = this.findSkill(config, name, folder);
    const files: T.SkillFile[] = [];
    const walk = (dir: string, rel: string) => {
      for (const entry of fs.readdirSync(dir).sort()) {
        if ([".git", "node_modules", ".DS_Store"].includes(entry) || files.length >= 300) continue;
        const p = path.join(dir, entry);
        const stat = fs.statSync(p, { throwIfNoEntry: false });
        if (stat?.isDirectory() && !fs.lstatSync(p).isSymbolicLink()) walk(p, `${rel}${entry}/`);
        else if (stat?.isFile()) {
          const content = stat.size <= MAX_TEXT_FILE ? fs.readFileSync(p) : null;
          const isText = content !== null && !content.includes(0);
          files.push({ path: rel + entry, text: isText ? content.toString("utf-8") : null, hash: isText ? hashText(content) : "" });
        }
      }
    };
    walk(skill.path, "");
    files.sort((a, b) => Number(b.path === "SKILL.md") - Number(a.path === "SKILL.md"));
    return { folder: skill.builtIn ? "" : unexpandPath(skill.folder), files };
  }

  /** A file inside a skill. Neither ".." nor a link may lead out of it. */
  private skillFilePath(root: string, rel: string): string {
    const p = path.resolve(root, rel);
    const parts = rel.split("/");
    if (!rel || path.isAbsolute(rel) || parts.some((s) => !s || s === "." || s === ".." || /[\0\\]/.test(s))) throw new UserError(`“${rel}” isn’t a usable file name.`);
    let parent = path.dirname(p);
    while (!fs.existsSync(parent)) parent = path.dirname(parent);
    const inside = real(root);
    if (!isInside(inside, real(parent)) || !isInside(inside, real(p) === p ? path.join(real(parent), path.basename(p)) : real(p))) throw new UserError(`“${rel}” is a link to somewhere else, so it can’t be changed here.`);
    return p;
  }

  private checkSkillText(content: string) {
    if (!/^---\r?\n[\s\S]*?\r?\n---/.test(content)) throw new UserError("SKILL.md needs a name and description between two --- lines at the top. Agents use them to decide when to use the skill.");
  }

  private async createSkill(body: any): Promise<T.Saved> {
    const config = await this.currentConfig();
    const name = text(body.name);
    if (!Skills.isSkillName(name)) throw new UserError("Use letters, numbers and dashes for the name.");
    const folder = this.homeFolder(text(body.folder));
    if (![Skills.defaultSkillsDir(), ...config.skill_directories].map((f) => path.resolve(f)).includes(folder)) throw new UserError("Choose one of your skill folders.");
    if (Skills.listSkills(config.skill_directories).some((s) => s.name === name)) throw new UserError("There’s already a skill with this name.");
    const dir = path.join(folder, name);
    if (lstatOrNull(dir)) throw new UserError("There’s already a folder with this name.");
    this.checkSkillText(text(body.text));
    const { undo } = await this.versions.change(`Created the skill ${name}`, { edits: [dir] }, () => writeFileAtomic(path.join(dir, "SKILL.md"), text(body.text)));
    return { undo, id: name };
  }

  private async saveSkill(name: string, body: any): Promise<T.Saved> {
    const skill = this.editableSkill(await this.currentConfig(), name, text(body.folder));
    const files = (Array.isArray(body.files) ? body.files : []) as { path: string; text: string; hash: string }[];
    const removed = strings(body.removed);
    if (removed.includes("SKILL.md")) throw new UserError("A skill can’t work without SKILL.md.");
    const paths = files.map((f) => ({ ...f, full: this.skillFilePath(skill.path, text(f.path)) }));
    const gone = removed.map((rel) => this.skillFilePath(skill.path, rel));
    const { undo } = await this.versions.change(`Edited the skill ${name}`, { edits: paths.map((f) => real(f.full)), removes: gone }, () => {
      for (const f of paths) {
        const current = fs.existsSync(f.full) ? hashText(fs.readFileSync(f.full)) : "";
        if (current !== text(f.hash)) throw new UserError(`${f.path} changed while you were editing it. Copy your changes, then reload the page.`, 409);
        if (f.path === "SKILL.md") this.checkSkillText(text(f.text));
        writeFileAtomic(f.full, text(f.text));
      }
    });
    return { undo };
  }

  /** Links to a skill (or to anything in a folder) in agents' own folders. */
  private linksTo(config: Config, target: string): string[] {
    const shared = Skills.listSkills(config.skill_directories);
    return Object.values(config.agents).flatMap((a) =>
      Skills.agentSkills(a.working_directory, shared).filter((s) => s.state === "link" && isInside(real(target), real(s.path))).map((s) => s.path));
  }

  private async deleteSkill(name: string, folder: string): Promise<T.Saved> {
    const config = await this.currentConfig();
    const skill = this.editableSkill(config, name, folder);
    const { undo } = await this.versions.change(`Deleted the skill ${name}`, { removes: [...this.linksTo(config, skill.path), skill.path] }, () => {});
    return { undo };
  }

  private async addSkillFolder(p: string): Promise<T.Saved> {
    const config = await this.currentConfig();
    const folder = this.homeFolder(p);
    if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new UserError("That folder doesn’t exist.");
    if ([Skills.defaultSkillsDir(), ...config.skill_directories].some((f) => real(f) === real(folder))) throw new UserError("That folder is already added.");
    const owner = Object.values(config.agents).find((a) => isInside(real(Skills.agentSkillsDir(a.working_directory)), real(folder)));
    if (owner) throw new UserError(`That’s ${owner.name}’s own folder. To let other agents use the skills in it, share them from the Skills page.`);
    if (Skills.hasSkill(folder)) throw new UserError("That folder is a single skill. Choose the folder it’s in.");
    return this.changeSettings(`Added the folder ${unexpandPath(folder)}`, (doc) => setValue(doc, ["skill_directories"], [...config.skill_directories.map(unexpandPath), unexpandPath(folder)]));
  }

  private async removeSkillFolder(p: string): Promise<T.Saved> {
    const config = await this.currentConfig();
    const folder = path.resolve(expandPath(p));
    const kept = config.skill_directories.filter((f) => path.resolve(f) !== folder);
    if (kept.length === config.skill_directories.length) throw notFound("That folder");
    const links = fs.existsSync(folder) ? this.linksTo(config, folder) : [];
    return this.changeSettings(`Removed the folder ${unexpandPath(folder)}`, (doc) => setValue(doc, ["skill_directories"], kept.length ? kept.map(unexpandPath) : undefined), links);
  }

  /** Skills sitting in agents' own folders, with the different versions of each. */
  private copies(config: Config, shared: Skills.Skill[], maxAgeMs = 0) {
    const sharedPaths = new Set(shared.map((s) => real(s.path)));
    const byName = new Map<string, { agent: string; path: string }[]>();
    for (const [agent, a] of Object.entries(config.agents)) {
      for (const s of Skills.agentSkills(a.working_directory, shared)) {
        if (s.state === "own" && !lstatOrNull(s.path)!.isSymbolicLink() && !sharedPaths.has(real(s.path))) byName.set(s.name, [...(byName.get(s.name) ?? []), { agent, path: s.path }]);
      }
    }
    return [...byName].map(([name, places]) => {
      const sharedCopy = shared.find((s) => s.name === name && !s.hidden);
      const agents = places.map((p) => p.agent);
      // TurboClaw's own skills are always used as they come
      if (sharedCopy?.builtIn) return { name, agents, options: [{ value: "shared", changed: 0 }] };
      const seen = new Set<string>();
      const options = [...(sharedCopy ? [{ value: "shared", path: sharedCopy.path }] : []), ...places.map((p) => ({ value: p.agent, path: p.path }))]
        .filter((o) => {
          let hash: string;
          try {
            hash = Skills.folderHash(o.path, maxAgeMs);
          } catch {
            hash = o.path; // Part of it can't be read, so it can't be called the same as another
          }
          return !seen.has(hash) && seen.add(hash);
        })
        .map((o) => ({ value: o.value, changed: fs.statSync(path.join(o.path, "SKILL.md")).mtimeMs }));
      return { name, agents, options };
    });
  }

  /** Turn agents' separate copies into one shared copy each, linked back to every agent. */
  private async shareSkills(choices: Record<string, string>): Promise<T.Saved & { moved: number; left: number }> {
    const config = await this.currentConfig();
    const shared = Skills.listSkills(config.skill_directories);
    const all = this.copies(config, shared);
    const ready = all.flatMap((c) => {
      const pick = c.options.length === 1 ? c.options[0] : c.options.find((o) => o.value === choices[c.name]);
      return pick ? [{ ...c, pick: pick.value }] : [];
    });
    const own = (agent: string, name: string) => path.join(Skills.agentSkillsDir(config.agents[agent]!.working_directory), name);
    const target = (name: string) => shared.find((s) => s.name === name && !s.hidden)?.path ?? path.join(Skills.newSkillsDir(config.skill_directories), name);
    const edits = ready.flatMap((c) => [...c.agents.map((a) => own(a, c.name)), ...(c.pick === "shared" ? [] : [target(c.name)])]);

    const { undo } = await this.versions.change("Made agents’ skills shared", { edits }, () => {
      for (const c of ready) {
        const dest = target(c.name);
        if (c.pick !== "shared") {
          fs.rmSync(dest, { recursive: true, force: true });
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          Skills.copySkill(own(c.pick, c.name), dest);
        }
        for (const agent of c.agents) {
          fs.rmSync(own(agent, c.name), { recursive: true });
          Skills.linkSkill(dest, config.agents[agent]!.working_directory);
        }
      }
    });
    return { undo, moved: ready.length, left: all.length - ready.length };
  }

  // ── MCP servers ───────────────────────────────────────────────────────────

  private async saveMcp(id: string | null, body: any): Promise<T.Saved> {
    const config = await this.currentConfig();
    if (id !== null && !Object.hasOwn(config.mcp_servers, id)) throw notFound("That server");
    const name = text(body.id).trim();
    // Claude Code builds tool names from this, so it has to be plain
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new UserError("Use letters, numbers and dashes for the name.");
    if (name !== id && Object.hasOwn(config.mcp_servers, name)) throw new UserError("There’s already a server with this name.");

    const before: McpServerConfig = id ? config.mcp_servers[id]! : {};
    const saved = { ...before.env, ...before.headers };
    const keep = strings(body.keep);
    const keys = { ...Object.fromEntries(Object.entries(saved).filter(([k]) => keep.includes(k))), ...Object.fromEntries(Object.entries(body.keys ?? {}).map(([k, v]) => [k, text(v)])) };
    const about = text(body.about).trim();
    const target = text(body.target).trim();
    const server: McpServerConfig = { ...(about && { about }) };
    const hasKeys = Object.keys(keys).length > 0;
    if (body.kind === "url") {
      if (!/^https?:$/.test(URL.canParse(target) ? new URL(target).protocol : "")) throw new UserError("Enter a full web address, starting with https://.");
      Object.assign(server, { url: target }, before.type && { type: before.type }, hasKeys && { headers: keys });
    } else {
      const [command, ...args] = splitCommand(target);
      if (!command) throw new UserError("Enter the command to run.");
      Object.assign(server, { command }, args.length && { args }, hasKeys && { env: keys });
    }

    const users = id ? Object.entries(config.agents).filter(([, a]) => a.mcp_servers?.includes(id)) : [];
    const result = await this.changeSettings(id ? `Changed the server ${name}` : `Added the server ${name}`, (doc) => {
      if (id && id !== name) {
        doc.deleteIn(["mcp_servers", id]);
        for (const [agent, a] of users) setValue(doc, ["agents", agent, "mcp_servers"], a.mcp_servers!.map((m) => (m === id ? name : m)));
      }
      setValue(doc, ["mcp_servers", name], server);
    });
    if (id) this.setMcpResult(id, null);
    return { ...result, id: name };
  }

  private async deleteMcp(id: string): Promise<T.Saved> {
    const config = await this.currentConfig();
    if (!Object.hasOwn(config.mcp_servers, id)) throw notFound("That server");
    const result = await this.changeSettings(`Deleted the server ${id}`, (doc) => {
      doc.deleteIn(["mcp_servers", id]);
      for (const [agent, a] of Object.entries(config.agents)) {
        if (a.mcp_servers?.includes(id)) setValue(doc, ["agents", agent, "mcp_servers"], a.mcp_servers.filter((m) => m !== id));
      }
    });
    this.setMcpResult(id, null);
    return result;
  }

  private async testMcp(id: string): Promise<McpResult> {
    const { config } = await this.config();
    const server = Object.hasOwn(config.mcp_servers, id) && config.mcp_servers[id];
    if (!server) throw notFound("That server");
    const result: McpResult = { tools: [], error: null, at: Date.now() };
    try {
      result.tools = await testMcpServer(server, config.env);
    } catch (error) {
      result.error = (error as Error).message;
    }
    this.setMcpResult(id, result);
    return result;
  }

  /** Claude Code says how each server did whenever an agent starts. */
  recordMcp(agentId: string, servers: McpStatuses): void {
    const config = this.options.config();
    for (const { name, status } of servers) {
      if (!Object.hasOwn(config.mcp_servers, name)) continue;
      const tools = this.mcpResults[name]?.tools ?? [];
      const who = config.agents[agentId]?.name ?? agentId;
      if (status === "connected") this.setMcpResult(name, { tools, error: null, at: Date.now() });
      else if (status === "failed") this.setMcpResult(name, { tools, error: `It didn’t connect when ${who} last ran`, at: Date.now() });
      else if (status === "needs-auth") this.setMcpResult(name, { tools, error: "It needs signing in to", at: Date.now() });
    }
  }

  private setMcpResult(id: string, result: McpResult | null) {
    if (result) this.mcpResults[id] = result;
    else delete this.mcpResults[id];
    this.writeState("mcp", this.mcpResults);
  }

  // ── Jobs ──────────────────────────────────────────────────────────────────

  private async tasks(): Promise<{ tasks: TaskFile[]; broken: string[] }> {
    const { tasksDir } = this.options;
    const { tasks, errors } = await loadTaskFiles(tasksDir);
    let broken: string[] = [];
    if (errors) {
      const good = new Set(tasks.map((t) => t.filename));
      broken = fs.readdirSync(tasksDir).filter((f) => /\.ya?ml$/.test(f)).map((f) => path.join(tasksDir, f)).filter((f) => !good.has(f));
    }
    return { tasks: tasks.sort((a, b) => a.task.name.localeCompare(b.task.name)), broken };
  }

  private async task(id: string): Promise<TaskFile> {
    const found = (await this.tasks()).tasks.find((t) => taskId(t.filename) === id);
    if (!found) throw notFound("That schedule");
    return found;
  }

  private async saveJob(id: string | null, body: any): Promise<T.Saved> {
    const config = await this.currentConfig();
    const old = id === null ? null : await this.task(id);
    const type = text(body.type) as Task["action"]["type"];
    const name = text(body.name).trim();
    if (!name) throw new UserError("Give the schedule a name.");
    if (type !== "command" && !Object.hasOwn(config.agents, text(body.agent))) throw new UserError("Choose an agent.");
    const schedule = text(body.cron).trim();
    try {
      getNextRunTime(schedule, new Date(), config.timezone);
    } catch {
      throw new UserError("That schedule doesn’t make sense. It needs five parts, such as 0 9 * * 1-5.");
    }
    const task = {
      ...old?.task, name, schedule, enabled: body.enabled !== false,
      action: {
        type, session: old?.task.action.session ?? "isolated",
        ...(type !== "command" && { agent: text(body.agent) }),
        ...(type === "agent-message" && { message: text(body.message).trim() }),
        ...(type === "command" && { command: text(body.command).trim() }),
        ...(text(body.check).trim() && { condition: text(body.check).trim() }),
        ...(type !== "command" && text(body.replyTo) && { replyTo: text(body.replyTo) }),
      },
    };
    const valid = validateTask(task);
    if (!valid.success) throw new UserError(type === "command" ? "Say which command to run." : "Write a prompt for the agent.");

    let file = old?.filename;
    if (!file) {
      const base = slug(name) || "job";
      file = path.join(this.options.tasksDir, `${base}.yaml`);
      for (let n = 2; fs.existsSync(file); n++) file = path.join(this.options.tasksDir, `${base}-${n}.yaml`);
    }
    const { undo } = await this.versions.change(old ? `Changed the schedule ${name}` : `Created the schedule ${name}`, { edits: [file] }, async () => {
      fs.mkdirSync(this.options.tasksDir, { recursive: true });
      await saveTask(file, valid.data);
    });
    return { undo, id: taskId(file) };
  }

  private async enableJob(id: string, enabled: boolean): Promise<T.Saved> {
    const { filename, task } = await this.task(id);
    const { undo } = await this.versions.change(`${enabled ? "Turned on" : "Paused"} the schedule ${task.name}`, { edits: [filename] }, () => saveTask(filename, { ...task, enabled }));
    return { undo };
  }

  private async deleteJob(id: string): Promise<T.Saved> {
    const { filename, task } = await this.task(id);
    const { undo } = await this.versions.change(`Deleted the schedule ${task.name}`, { removes: [filename] }, () => {});
    return { undo };
  }

  /** Runs without its check: asking for it is reason enough. */
  private async runJob(id: string) {
    if (this.options.power.paused()) throw new UserError("TurboClaw is stopped. Start it first.");
    const { filename, task } = await this.task(id);
    const { condition: _condition, ...action } = task.action;
    const { config } = await this.config();
    const running = runTask({ filename, task: { ...task, action } }, { queueDir: this.options.queueDir, envVars: config.env, history: this.options.history });
    // A command can take minutes: it shows up under Activity when it's done
    if (task.action.type !== "command") await running;
    else running.catch((error) => logger.error("Job failed", error));
  }

  private async testCheck(command: string) {
    if (!command.trim()) throw new UserError("There’s no check to test.");
    const { config } = await this.config();
    // DRY_RUN lets a check that keeps track of what it has seen skip doing so
    return runCondition(command, { ...config.env, DRY_RUN: "1" }, 45_000);
  }

  // ── Settings ──────────────────────────────────────────────────────────────

  private async changeSettings(label: string, change: Parameters<typeof editConfig>[1], removes: string[] = []): Promise<T.Saved> {
    const { undo } = await this.versions.change(label, { edits: [real(this.options.configPath)], removes }, () => void editConfig(this.options.configPath, change));
    await this.reload();
    return { undo };
  }

  private async saveSettings(input: T.SettingsInput): Promise<T.Saved> {
    const config = await this.currentConfig();
    const users = (Array.isArray(input.users) ? input.users : []).filter((n) => Number.isSafeInteger(n));
    if (!users.length && Object.values(config.agents).some((a) => a.telegram)) throw new UserError("Keep at least one Telegram user. With none, anyone could message your bots.");
    const { voice, limits } = input;
    const isWhole = (key: string) => key === "agent_daily_sessions" || key === "goal_daily_wakes";
    for (const key of Object.keys(DEFAULT_LIMITS)) {
      const value = limits?.[key as keyof T.Limits];
      if (limits && !(typeof value === "number" && Number.isFinite(value) && value > 0 && (!isWhole(key) || Number.isInteger(value)))) throw new UserError("Each limit has to be a number above zero.");
    }
    if (limits && limits.plan_percent > 100) throw new UserError("The share of a plan can’t be more than 100.");
    if (voice.enabled) {
      if (!Object.hasOwn(config.providers, voice.provider)) throw new UserError("Choose who turns voice messages into text.");
      if (!voice.model.trim()) throw new UserError("Enter the model for voice messages.");
    }
    return this.changeSettings("Changed the settings", (doc) => {
      setValue(doc, ["default_model"], input.defaultModel);
      setValue(doc, ["timezone"], input.timezone);
      setValue(doc, ["history_days"], input.historyDays);
      // Only what differs from the default, so that a better default can still reach everyone else
      for (const [key, standard] of Object.entries(DEFAULT_LIMITS)) {
        const value = limits?.[key as keyof T.Limits];
        if (value !== undefined && value !== limitsOf(config)[key as keyof T.Limits]) setValue(doc, ["limits", key], value === standard ? undefined : value);
      }
      if (JSON.stringify(users) !== JSON.stringify(config.allowed_users ?? [])) setValue(doc, ["allowed_users"], users.length ? users : undefined);
      if (voice.enabled || config.transcription) {
        setValue(doc, ["transcription", "enabled"], voice.enabled);
        if (voice.provider) setValue(doc, ["transcription", "provider"], voice.provider);
        if (voice.model) setValue(doc, ["transcription", "model"], voice.model.trim());
        if (!config.transcription) setValue(doc, ["transcription", "retain_audio"], false);
      }
    });
  }

  private settingsFile() {
    const content = fs.readFileSync(this.options.configPath, "utf-8");
    return { text: hideSecrets(content), hash: hashText(content) };
  }

  private async saveSettingsFile(body: any): Promise<T.Saved> {
    const current = fs.readFileSync(this.options.configPath, "utf-8");
    if (hashText(current) !== body.hash) throw new UserError("The settings changed while you were editing. Copy your changes, then reload the page.", 409);
    let next: string;
    try {
      next = restoreSecrets(text(body.text), current);
      parseConfig(next);
    } catch (error) {
      throw new UserError((error as Error).message);
    }
    const { undo } = await this.versions.change("Edited the settings file", { edits: [real(this.options.configPath)] }, () => writeFileAtomic(this.options.configPath, next));
    await this.reload();
    return { undo };
  }

  /**
   * Change or delete a saved key. This can't be undone, and the older copies of
   * the settings file kept for undoing go too, as they have the old key in them.
   */
  private changeKey(change: Parameters<typeof editConfig>[1]): Promise<void> {
    return this.versions.alone(async () => {
      editConfig(this.options.configPath, change);
      this.versions.forget(real(this.options.configPath));
    });
  }

  private async saveKey(body: any) {
    const config = await this.currentConfig();
    const name = text(body.name).trim();
    const value = text(body.value).trim();
    if (body.kind === "env") {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new UserError("Use letters, numbers and underscores for the name.");
      if (!value) throw new UserError("Enter a value.");
    } else {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new UserError("Use letters, numbers and dashes for the name.");
      // Without a key, Codex uses its own sign-in
      if (!value && name !== "openai" && !Object.hasOwn(config.providers, name) && !text(body.url)) throw new UserError("Enter a key.");
      if (text(body.url) && !/^https?:\/\//.test(text(body.url))) throw new UserError("Enter a full web address, starting with https://.");
    }
    await this.changeKey((doc) => {
      if (body.kind === "env") return setValue(doc, ["env", name], value);
      if (!Object.hasOwn(config.providers, name)) setValue(doc, ["providers", name], {});
      if (value) setValue(doc, ["providers", name, "api_key"], value);
      if (text(body.url)) setValue(doc, ["providers", name, "base_url"], text(body.url).trim());
    });
    await this.reload();
  }

  private async deleteKey(kind: string, name: string) {
    const config = await this.currentConfig();
    if (kind === "provider") {
      const users = [...Object.values(config.agents).filter((a) => a.provider === name).map((a) => a.name), ...(config.transcription?.provider === name ? ["Voice messages"] : [])];
      if (users.length) throw new UserError(`${users.join(" and ")} still use${users.length === 1 ? "s" : ""} it.`);
    }
    await this.changeKey((doc) => doc.deleteIn([kind === "env" ? "env" : "providers", name]));
    await this.reload();
  }

  // ── Odds and ends ─────────────────────────────────────────────────────────

  private async reload() {
    try {
      await this.options.reload();
    } catch (error) {
      logger.warn("Settings saved, but could not be applied yet", error);
    }
  }

  private readState<V>(name: string, fallback: V): V {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.stateDir, `${name}.json`), "utf-8"));
    } catch {
      return fallback;
    }
  }

  private writeState(name: string, value: unknown) {
    try {
      writeFileAtomic(path.join(this.stateDir, `${name}.json`), JSON.stringify(value));
    } catch (error) {
      logger.warn("Could not save dashboard state", error);
    }
  }
}

