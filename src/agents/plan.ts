/**
 * How much of a Claude plan is used, from Claude Code's own /usage command. It
 * uses no tokens, and counts everything done on the account, not only by agents.
 */

import os from "os";
import type { Config } from "../config";
import type { PlanWindow } from "../lib/limits";
import { baseEnv, findClaudePath } from "./executor";

const TIMEOUT_MS = 30_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 28, 4:40pm (Europe/London)", or only the time when it's today. */
function parseReset(text: string, now: number): number | null {
  const m = text.match(/resets (?:([A-Z][a-z]{2})[a-z]* (\d+)(?:, (\d{4}))?,? (?:at )?)?(\d+)(?::(\d+))?\s*(am|pm) \(([^)]+)\)/);
  if (!m) return null;
  const [, month, day, year, hour, minute = "0", half, zone] = m;
  try {
    const parts = (at: number) => Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(at).map((p) => [p.type, Number(p.value)]));
    const today = parts(now);
    const asUtc = Date.UTC(Number(year ?? today.year), month ? MONTHS.indexOf(month) : today.month! - 1, Number(day ?? today.day), (Number(hour) % 12) + (half === "pm" ? 12 : 0), Number(minute));
    // As if it were UTC, then moved by how far that place is from it
    const there = parts(asUtc);
    let at = 2 * asUtc - Date.UTC(there.year!, there.month! - 1, there.day!, there.hour!, there.minute!);
    if (!month && at <= now) at += 86_400_000;
    if (month && !year && at < now - 86_400_000) at = new Date(at).setUTCFullYear(new Date(at).getUTCFullYear() + 1);
    return at;
  } catch {
    return null;
  }
}

/** Empty for an account without a plan, or if it's worded in a way we don't know. */
export function parseUsage(text: string, now = Date.now()): PlanWindow[] {
  return [["5-hour", /^Current session: .*$/m], ["weekly", /^Current week \(all models\): .*$/m]].flatMap(([name, line]) => {
    const found = text.match(line as RegExp)?.[0];
    const percent = found?.match(/([\d.]+)% used/)?.[1];
    if (!found || percent === undefined) return [];
    // Without a time, it's good until we've asked a couple more times
    return [{ name: name as string, percent: Number(percent), resetsAt: parseReset(found, now) ?? now + 15 * 60_000 }];
  });
}

async function ask(env: NodeJS.ProcessEnv): Promise<PlanWindow[]> {
  const proc = Bun.spawn([findClaudePath(), "--strict-mcp-config", "--no-session-persistence", "-p", "/usage"], {
    cwd: os.homedir(), env, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: TIMEOUT_MS, killSignal: "SIGKILL",
  });
  const [text] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return parseUsage(text);
}

/** Whether two answers are about the same account: its week starts again at the same moment. */
export function isSameAccount(a: PlanWindow[], b: PlanWindow[]): boolean {
  const weekly = (windows: PlanWindow[]) => windows.find((w) => w.name === "weekly")?.resetsAt;
  const [one, other] = [weekly(a), weekly(b)];
  return one !== undefined && other !== undefined && Math.abs(one - other) < 5 * 60_000;
}

/**
 * `known` is what agents' own sessions have said. A token made for running agents
 * may not be allowed to see this, but whoever is signed in on this machine is.
 * They're only gone by if that is the same account.
 */
export async function readClaudePlan(config: Config, known: PlanWindow[]): Promise<PlanWindow[]> {
  const env = baseEnv({ config });
  const windows = await ask(env);
  if (windows.length || !env.CLAUDE_CODE_OAUTH_TOKEN) return windows;
  const { CLAUDE_CODE_OAUTH_TOKEN: _token, ...signedIn } = env;
  const others = await ask(signedIn);
  return isSameAccount(others, known) ? others : [];
}
