/**
 * What stops agents from running up a bill. Each layer catches what the one
 * before it missed: one session, one goal, one agent's day, everyone's day.
 *
 * An account with a plan, such as a Claude subscription, isn't charged for what
 * it uses, so there only the share of its allowance counts. Limits in dollars
 * are for agents whose provider charges for every token.
 */

import fs from "fs";
import path from "path";
import { harnessFor } from "../agents/harness";
import type { Config } from "../config";
import type { Entry, Usage } from "./activity";
import { hashText, writeFileAtomic } from "./files";
import type { IncomingMessage } from "./queue";

export interface Limits {
  /** Dollars, for one session, if its provider charges by use. It can be told to carry on. */
  session_cost: number;
  /** Minutes, for a session that nobody is waiting for. */
  session_minutes: number;
  /** Dollars a day, counting only what is charged for. Work that nobody asked for just now waits until tomorrow. */
  agent_daily_cost: number;
  daily_cost: number;
  /** Sessions a day that an agent may be woken for, however cheap they are. */
  agent_daily_sessions: number;
  /** How often agents may be woken for one goal in a day. */
  goal_daily_wakes: number;
  /** How much of a plan's 5-hour or weekly allowance may go before only important agents carry on by themselves. */
  plan_percent: number;
}

export const DEFAULT_LIMITS: Limits = { session_cost: 5, session_minutes: 60, agent_daily_cost: 15, daily_cost: 40, agent_daily_sessions: 100, goal_daily_wakes: 20, plan_percent: 90 };

export const limitsOf = (config: Config | undefined): Limits => ({ ...DEFAULT_LIMITS, ...config?.limits });

/** Whether an agent's provider charges for what it uses, rather than for a plan. */
export function isCharged(config: Config | undefined, agentId: string | undefined): boolean {
  const agent = agentId ? config?.agents?.[agentId] : undefined;
  if (!config || !agent) return false;
  const provider = config.providers?.[agent.provider];
  if (provider?.api_key || provider?.base_url) return true;
  const has = (name: string) => Boolean(config.env?.[name] ?? process.env[name]);
  switch (harnessFor(agent.provider, provider)) {
    case "claude": return has("ANTHROPIC_API_KEY") || has("ANTHROPIC_AUTH_TOKEN");
    case "codex": return has("OPENAI_API_KEY");
    default: return true;
  }
}

export const dollars = (n: number) => `$${n.toFixed(2).replace(/\.00$/, "")}`;

/**
 * For programs that don't say what a session cost. It goes by the prices of a
 * top model, in dollars per million tokens, so it's high for any other.
 */
export function estimateCost(usage: Usage | undefined): number {
  return usage ? (usage.input * 5 + usage.output * 25 + usage.cacheWrite * 6.25 + usage.cacheRead * 0.5) / 1_000_000 : 0;
}

const dayIn = (timezone: string) => {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, dateStyle: "short" });
  return (at: number) => format.format(at);
};

/** What was charged for today, for everyone and each agent, and how often each was woken. Entries are newest first. */
export function usedToday(entries: Entry[], config: Config, now = Date.now()): { cost: number; agents: Map<string, { cost: number; woken: number }> } {
  const day = dayIn(config.timezone);
  const today = day(now);
  const agents = new Map<string, { cost: number; woken: number }>();
  let total = 0;
  for (const e of entries) {
    const at = e.kind === "run" ? e.startedAt : e.at;
    // They are in the order they ended, and a session can start the day before
    if (now - at > 2 * 86_400_000) break;
    if (e.kind !== "run" || !e.agentId || day(at) !== today) continue;
    const used = agents.get(e.agentId) ?? { cost: 0, woken: 0 };
    const cost = isCharged(config, e.agentId) ? e.cost ?? estimateCost(e.usage) : 0;
    used.cost += cost;
    if (e.source !== "message") used.woken++;
    total += cost;
    agents.set(e.agentId, used);
  }
  return { cost: total, agents };
}

export interface Reached {
  /** Which limit: "all" for everyone's, or the agent's id. */
  who: string;
  why: string;
}

/** The limit that stops this agent from being woken now, if there is one. */
export function reachedLimit(entries: Entry[], config: Config, agentId: string, now = Date.now()): Reached | null {
  const limits = limitsOf(config);
  const used = usedToday(entries, config, now);
  const mine = used.agents.get(agentId) ?? { cost: 0, woken: 0 };
  const name = config.agents[agentId]?.name ?? agentId;
  // An important agent isn't stopped by what the others have used
  if (used.cost >= limits.daily_cost && isCharged(config, agentId) && !config.agents[agentId]?.important) return { who: "all", why: `Your agents have used about ${dollars(used.cost)} today, and the limit is ${dollars(limits.daily_cost)}` };
  if (mine.cost >= limits.agent_daily_cost) return { who: agentId, why: `${name} has used about ${dollars(mine.cost)} today, and the limit for one agent is ${dollars(limits.agent_daily_cost)}` };
  if (mine.woken >= limits.agent_daily_sessions) return { who: agentId, why: `${name} has been woken ${mine.woken} times today, and the limit is ${limits.agent_daily_sessions}` };
  return null;
}

/** How much of one of a plan's allowances is used, as Claude Code and Codex report it. */
export interface PlanWindow {
  /** "5-hour" or "weekly", for example. */
  name: string;
  /** Out of 100. */
  percent: number;
  /** Milliseconds since 1970. */
  resetsAt: number;
}

export const windowName = (minutes: number) => (minutes === 10_080 ? "weekly" : minutes === 1440 ? "daily" : minutes % 60 ? `${minutes}-minute` : `${minutes / 60}-hour`);

/**
 * What each provider last said about its plan. Everything else on the same
 * account counts towards it, and it's only heard when an agent runs, so it can be
 * behind. Once a window has started again, what was said about it is forgotten.
 */
export class PlanUsage {
  private plans: Record<string, PlanWindow[]> = {};

  constructor(private file: string) {
    try {
      this.plans = JSON.parse(fs.readFileSync(file, "utf-8"));
    } catch {
      // Nothing heard yet
    }
  }

  heard(provider: string, windows: PlanWindow[]): void {
    const others = this.windows(provider).filter((w) => !windows.some((n) => n.name === w.name));
    this.plans = { ...this.plans, [provider]: [...windows, ...others] };
    writeFileAtomic(this.file, JSON.stringify(this.plans));
  }

  windows(provider: string, now = Date.now()): PlanWindow[] {
    return (this.plans[provider] ?? []).filter((w) => w.resetsAt > now);
  }

  /** Those that are used up to here. The one that lasts longest comes first. */
  nearlyUsed(provider: string, percent: number, now = Date.now()): PlanWindow | undefined {
    return this.windows(provider, now).filter((w) => w.percent >= percent).sort((a, b) => b.resetsAt - a.resetsAt)[0];
  }

  all(now = Date.now()): { provider: string; windows: PlanWindow[] }[] {
    return Object.keys(this.plans).map((provider) => ({ provider, windows: this.windows(provider, now) })).filter((p) => p.windows.length);
  }
}

/** Past the limit by this much, work already going on is stopped too, and done later. */
export const PLAN_MARGIN = 5;

/** The provider's own limit, such as a Claude plan's for the session or week. It isn't the agent's failure, and passes. */
export const isUsageLimit = (error = "") => /\b(hit|reached) your [\w' ]*limit|usage ?limit|credit balance is too low|out of credits/i.test(error);
/** How long to leave it before finding out whether it has passed. */
export const USAGE_LIMIT_WAIT_MS = 30 * 60_000;

/** Someone is waiting for the answer to these, so they're never held back. */
export const isFromPerson = (message: IncomingMessage) => message.channel === "telegram" && message.sender !== "scheduler" && message.sender !== "heartbeat";

/** Messages that wait until there's room for them again. */
export class HeldMessages {
  constructor(private queueDir: string) {}

  private get dir() {
    return path.join(this.queueDir, "held");
  }

  /** Asking for the same thing again while it waits doesn't make it happen twice. */
  hold(message: IncomingMessage): void {
    if (message.sender === "heartbeat") return; // There will be another
    const key = hashText([message.agentId, message.jobId, message.message].join("\n")).replace(/[^\w-]/g, "").slice(0, 40);
    writeFileAtomic(path.join(this.dir, `${key}.json`), JSON.stringify(message));
  }

  /** Put back whatever may go on now. */
  release(mayRun: (agentId: string) => boolean): void {
    let files: string[];
    try {
      files = fs.readdirSync(this.dir).filter((f) => f.endsWith(".json"));
    } catch {
      return; // Nothing has ever been held
    }
    for (const file of files) {
      const from = path.join(this.dir, file);
      try {
        const { agentId = "" } = JSON.parse(fs.readFileSync(from, "utf-8")) as IncomingMessage;
        if (mayRun(agentId)) fs.renameSync(from, path.join(this.queueDir, "incoming", file));
      } catch {
        fs.rmSync(from, { force: true });
      }
    }
  }
}

/** Remembers what the person was told today, so that they're told once. */
export class Told {
  constructor(private file: string) {}

  isNew(what: string, day: string): boolean {
    let told: Record<string, string> = {};
    try {
      told = JSON.parse(fs.readFileSync(this.file, "utf-8"));
    } catch {
      // Nothing yet
    }
    if (told[what] === day) return false;
    writeFileAtomic(this.file, JSON.stringify({ ...Object.fromEntries(Object.entries(told).filter(([, d]) => d === day)), [what]: day }));
    return true;
  }
}
