/**
 * What the dashboard's server sends to its pages. Types only: the pages import this file too.
 */

import type { Run, RunSummary } from "../lib/activity";
export type { Run, RunSummary };
import type { GoalStatus, LogKind, RoutineProgress, TaskStatus } from "../lib/goal-types";
import type { MemoryTag } from "../lib/memory-types";
export type { MemoryTag };

/** Paths are written with ~ for the home folder. Times are milliseconds since 1970. */
export interface State {
  timezone: string;
  power: Power;
  models: string[];
  agents: Agent[];
  skills: Skill[];
  copies: SkillCopies[];
  folders: { path: string; kind: "default" | "added" | "builtIn"; missing: boolean }[];
  mcp: Mcp[];
  jobs: Job[];
  goals: Goal[];
  tasks: SingleTask[];
  /** What agents have been charged for today, in dollars, if any has a provider that charges by use. */
  used: { isCharged: boolean; total: number; agents: Record<string, number> };
  /** How much is used of the plans agents run on. */
  plans: { provider: string; windows: { name: string; percent: number; resetsAt: number }[] }[];
  recent: RunSummary[];
  /** Changes whenever something new is added to the activity record. */
  activity: string;
  problems: Problem[];
  settings: Settings;
}

export interface Power {
  /** Agents, bots and jobs are stopped. The dashboard itself keeps running. */
  paused: boolean;
  /** Changes when TurboClaw restarts. */
  startedAt: number;
  restarting: boolean;
}

/** A folder an agent works with besides its own, such as a code repo. */
export interface ExtraFolder {
  path: string;
  /** What it's for. The agent is told this. */
  about: string;
}

export interface Agent {
  id: string;
  name: string;
  about: string;
  provider: string;
  model: string;
  folder: string;
  extraFolders: (ExtraFolder & { missing: boolean })[];
  memory: "own" | "shared";
  /** Carries on by itself when others have to wait. */
  important: boolean;
  bot: { username?: string; error?: string } | null;
  doing: { title: string; since: number } | null;
  /** Shared skills it uses. */
  skills: string[];
  /** Skills that are only in its own folder. */
  ownSkills: string[];
  mcp: string[];
  /** Seconds between heartbeats, or 0 for none. */
  heartbeat: number;
  /** Tokens used in the last 30 days. */
  tokens: number;
  last: RunSummary | null;
}

export type AgentFile = "instructions" | "role" | "heartbeat";
export interface TextFile {
  name: string;
  text: string;
  /** Sent back when saving, so a newer version isn't overwritten. Empty for a file that doesn't exist yet. */
  hash: string;
}
export type AgentFiles = Record<AgentFile, TextFile>;

/** `until` is the day it goes, or null for one that lasts. `removed` is the day it went. */
export interface Memory {
  id: number;
  agent: string;
  shared: boolean;
  everyone: boolean;
  tag: MemoryTag;
  text: string;
  day: string;
  until: string | null;
  removed: string | null;
  why: string | null;
}
export interface MemoryPage {
  memories: Memory[];
  hasMore: boolean;
}

export interface AgentInput {
  name: string;
  about: string;
  provider: string;
  model: string;
  /** Empty for a new folder named after the agent. */
  folder: string;
  /** Left as they are when missing. */
  extraFolders?: ExtraFolder[];
  memory: "own" | "shared";
  /** Left as it is when missing. */
  important?: boolean;
  skills: string[];
  mcp: string[];
  heartbeat: number;
  /** Only the files that were edited. */
  files: Partial<Record<AgentFile, { text: string; hash: string }>>;
}

export interface Skill {
  name: string;
  folder: string;
  about: string;
  builtIn: boolean;
  /** There is another skill with this name that is used instead. */
  hidden: boolean;
  /** Agent ids. */
  usedBy: string[];
}

export interface SkillFile {
  path: string;
  /** null when it isn't text, or is too big to edit. */
  text: string | null;
  hash: string;
}

/** Copies of one skill in agents' own folders, waiting to become the shared copy. */
export interface SkillCopies {
  name: string;
  agents: string[];
  /** More than one entry means the copies differ and someone has to pick. */
  options: { value: string; label: string; changed: number }[];
}

export interface Secret {
  name: string;
  /** The last few characters, such as "…4f2a". Empty when nothing is saved. */
  end: string;
}

export interface Mcp {
  id: string;
  about: string;
  kind: "command" | "url";
  target: string;
  keys: Secret[];
  tools: string[];
  error: string | null;
  /** When it was last tried, or 0. */
  checked: number;
  usedBy: string[];
}

export interface McpInput {
  id: string;
  about: string;
  kind: "command" | "url";
  target: string;
  /** New or replaced values. */
  keys: Record<string, string>;
  /** Names of saved values to keep. */
  keep: string[];
}

export interface Job {
  id: string;
  name: string;
  type: "agent-message" | "command" | "heartbeat";
  agent: string;
  message: string;
  command: string;
  cron: string;
  enabled: boolean;
  check: string;
  replyTo: string;
  last: { at: number; result: "ok" | "failed" | "stopped" | "quiet" | "broken"; run?: string } | null;
  next: number | null;
  running: boolean;
  problem: string | null;
}

export type JobInput = Pick<Job, "name" | "type" | "agent" | "message" | "command" | "cron" | "enabled" | "check" | "replyTo">;

/** Days are YYYY-MM-DD. */
export interface Goal {
  id: number;
  agent: string;
  title: string;
  outcome: string;
  status: GoalStatus;
  start: string;
  due: string | null;
  measure: string | null;
  target: number | null;
  /** The latest reading of the measure, and the first. */
  now: number | null;
  first: number | null;
  done: number;
  open: number;
  /** Why TurboClaw paused it, if it did. */
  stopped: string | null;
  /** Tasks that need an answer, with why. */
  waiting: { id: number; agent: string; title: string; reason: string; single: boolean }[];
  /** What agents are in the middle of. */
  doing: { id: number; agent: string; title: string }[];
  /** Days between reviews, or null for none, and the day the next is due. */
  reviewEvery: number | null;
  nextReview: string | null;
  /** Changes to the plan have to be agreed first. */
  askFirst: boolean;
  rules: string;
  /** When the agent works on it, as a cron schedule. Null for only when asked. */
  wake: string | null;
}

/** A task given to an agent by itself. */
export interface SingleTask {
  id: number;
  title: string;
  agent: string;
  /** Who gave it, or null for a person. */
  from: string | null;
  /** The goal it helps with, which shows it instead of the Tasks page. */
  goal: number | null;
  status: TaskStatus;
  due: string | null;
  /** The result, the question, or whatever was last noted. */
  said: string;
  link: string | null;
}

export interface GoalDetail {
  plan: string;
  tasks: { id: number; agent: string; title: string; details: string; status: TaskStatus; due: string | null; every: string | null; after_id: number | null; routine: RoutineProgress | null; /** Given by itself, to help with this goal. */ single: boolean }[];
  /** Newest first. */
  log: { id: number; at: number; task: number | null; by: string; kind: LogKind; text: string; link: string | null; value: number | null }[];
}

export interface Problem {
  id: string;
  title: string;
  why: string;
  page: "agent" | "goals" | "tasks" | "jobs" | "mcp" | "skills" | "settings";
  /** Which agent, job or server it is about. */
  about?: string;
  /** It already happened, so it can be marked as seen. */
  past: boolean;
}

export interface Limits {
  session_cost: number;
  session_minutes: number;
  agent_daily_cost: number;
  daily_cost: number;
  agent_daily_sessions: number;
  goal_daily_wakes: number;
  plan_percent: number;
}

export interface Settings {
  limits: Limits;
  defaultModel: string;
  historyDays: number;
  voice: { enabled: boolean; provider: string; model: string };
  users: number[];
  /** Each with the program that runs its models. */
  providers: (Secret & { url: string; harness: "claude" | "codex" | "opencode"; usedBy: string[] })[];
  env: Secret[];
}

/** The models a provider's agents can choose from, best first. */
export interface Models {
  models: string[];
  /** The program that runs them is being installed, so ask again soon. */
  installing?: boolean;
  /** Why there is no list. */
  error?: string;
}

export interface SettingsInput {
  /** Left as they are when missing. */
  limits?: Limits;
  defaultModel: string;
  timezone: string;
  historyDays: number;
  voice: { enabled: boolean; provider: string; model: string };
  users: number[];
}

/** Checks with the same outcome on the same day are shown as one line. */
export interface CheckGroup {
  kind: "checks";
  id: string;
  jobId: string;
  jobName: string;
  agentId: string;
  result: "quiet" | "broken";
  error?: string;
  count: number;
  from: number;
  to: number;
}

export interface ActivityPage {
  entries: (RunSummary | CheckGroup)[];
  more: boolean;
}

export interface FolderListing {
  path: string;
  folders: { name: string; skills: number }[];
  skills: number;
}

export interface ChangeInfo {
  id: string;
  label: string;
  at: number;
  undoable: boolean;
}

export interface Saved {
  /** Pass to /undo to put things back. Missing when a change can't be undone. */
  undo?: string;
  id?: string;
}
