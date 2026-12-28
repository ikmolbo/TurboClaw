/**
 * Activity: a record of everything agents and jobs have done.
 *
 * One file per day in ~/.turboclaw/history, one JSON line per run or check.
 * Short summaries stay in memory; the full text is read back when asked for.
 */

import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import type { Check, Entry, Run, RunSummary, Usage } from "./activity";
import { createLogger } from "./logger";

const logger = createLogger("history");

export type { Check, Entry, Run, RunSummary, Usage };

const MAX_TEXT = 50_000;
const MAX_STEPS = 300;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);

/** First line with some words in it, without Markdown marks. */
function firstLine(text: string): string {
  const line = text.split("\n").map((l) => l.replace(/[*_`#>]+/g, "").trim()).find((l) => /\w/.test(l)) ?? "";
  return clip(line, 100);
}

/**
 * New tokens read and written. Tokens read back from the cache are left out:
 * they are re-sent on every step and would drown out the rest.
 */
function countTokens(usage?: Usage): number {
  return usage ? usage.input + usage.output + usage.cacheWrite : 0;
}

function summarise({ request, steps: _steps, reply, ...run }: Run): RunSummary {
  // A job sends the same request every time, so its answer says more
  const title = run.status === "failed" ? firstLine(run.error ?? reply) : run.source === "message" ? firstLine(request) : firstLine(reply);
  return { ...run, title: title || run.jobName || firstLine(request) || "No reply", tokens: countTokens(run.usage) };
}

/** What a tool call did, in a few words. */
export function describeStep(tool: string, input: Record<string, any>): string {
  const file = (p: unknown) => (typeof p === "string" ? path.basename(p) : "a file");
  const mcp = tool.match(/^mcp__(.+?)__(.+)$/);
  if (mcp) return `Used ${mcp[2]} from ${mcp[1]}`;
  switch (tool) {
    case "Bash": return clip(input.description || `Ran ${input.command ?? "a command"}`, 300);
    case "Skill": return `Used the skill ${input.skill ?? input.command ?? ""}`.trim();
    case "Read": return `Read ${file(input.file_path)}`;
    case "Write": return `Wrote ${file(input.file_path)}`;
    case "Edit": return `Edited ${file(input.file_path)}`;
    case "Grep": case "Glob": return clip(`Searched files for ${input.pattern ?? ""}`, 300);
    case "WebSearch": return clip(`Searched the web for ${input.query ?? ""}`, 300);
    case "WebFetch": return clip(`Read ${input.url ?? "a web page"}`, 300);
    case "Agent": case "Task": return clip(`Asked a helper: ${input.description ?? ""}`, 300);
    default: return `Used ${tool}`;
  }
}

/** A run that is happening now. */
export interface ActiveRun {
  id: string;
  step(text: string): void;
  end(result: { status: Run["status"]; reply?: string; error?: string; usage?: Usage; cost?: number }): void;
}

export class History {
  private entries: Entry[] = [];
  private running = new Map<string, Run>();

  constructor(private dir: string, private keepDays: () => number = () => 90) {
    fs.mkdirSync(this.runningDir, { recursive: true, mode: 0o700 });
    this.load();
    this.closeUnfinished();
  }

  /** Runs and checks, newest first. */
  all(): Entry[] {
    return this.entries;
  }

  active(): Run[] {
    return [...this.running.values()];
  }

  start(run: Pick<Run, "agentId" | "source" | "jobId" | "jobName" | "request">): ActiveRun {
    const record: Run = {
      kind: "run", id: randomUUID(), startedAt: Date.now(), endedAt: 0, status: "stopped", steps: [], reply: "",
      ...run, request: clip(run.request, MAX_TEXT),
    };
    this.running.set(record.id, record);
    const marker = path.join(this.runningDir, `${record.id}.json`);
    this.quietly(() => fs.writeFileSync(marker, JSON.stringify(record), { mode: 0o600 }));

    return {
      id: record.id,
      step: (text) => {
        if (record.steps.length < MAX_STEPS) record.steps.push(clip(text, 400));
      },
      end: ({ status, reply = "", error, usage, cost }) => {
        // Ending twice (an error, then the process closing) must not record it twice
        if (!this.running.delete(record.id)) return;
        Object.assign(record, { endedAt: Date.now(), status, reply: clip(reply, MAX_TEXT), error: error && clip(error.trim(), 4000), usage, cost });
        this.append(record);
        this.quietly(() => fs.rmSync(marker, { force: true }));
      },
    };
  }

  check(check: Omit<Check, "kind" | "id" | "at">): void {
    this.append({ kind: "check", id: randomUUID(), at: Date.now(), ...check });
  }

  /** The whole run, including its text. */
  get(id: string): Run | null {
    const live = this.running.get(id);
    if (live) return live;
    const summary = this.entries.find((e) => e.kind === "run" && e.id === id) as RunSummary | undefined;
    if (!summary) return null;
    return (this.readDay(this.fileFor(summary.startedAt)).find((r) => r.id === id) as Run | undefined) ?? null;
  }

  private get runningDir() {
    return path.join(this.dir, "running");
  }

  private fileFor(at: number): string {
    return path.join(this.dir, `${new Date(at).toISOString().slice(0, 10)}.jsonl`);
  }

  private append(record: Run | Check): void {
    const at = record.kind === "run" ? record.startedAt : record.at;
    this.entries.unshift(record.kind === "run" ? summarise(record) : record);
    this.quietly(() => {
      const file = this.fileFor(at);
      const isNewDay = !fs.existsSync(file);
      fs.appendFileSync(file, JSON.stringify(record) + "\n", { mode: 0o600 });
      if (isNewDay) this.trim();
    });
  }

  private readDay(file: string): (Run | Check)[] {
    let text: string;
    try {
      text = fs.readFileSync(file, "utf-8");
    } catch {
      return [];
    }
    return text.split("\n").flatMap((line) => {
      if (!line) return [];
      try {
        return [JSON.parse(line)];
      } catch {
        return []; // half a line, from a crash or power cut
      }
    });
  }

  private days(): string[] {
    return fs.readdirSync(this.dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
  }

  private load(): void {
    this.trim();
    this.entries = this.days()
      .flatMap((f) => this.readDay(path.join(this.dir, f)))
      .map((r) => (r.kind === "run" ? summarise(r) : r))
      .sort((a, b) => when(b) - when(a));
  }

  /** Runs that were still going when TurboClaw last stopped. */
  private closeUnfinished(): void {
    for (const name of fs.readdirSync(this.runningDir)) {
      const file = path.join(this.runningDir, name);
      try {
        const record: Run = JSON.parse(fs.readFileSync(file, "utf-8"));
        this.append({ ...record, endedAt: fs.statSync(file).mtimeMs, status: "failed", error: "TurboClaw stopped before this finished" });
      } catch (error) {
        logger.warn("Unreadable unfinished run", { name, error });
      }
      fs.rmSync(file, { force: true });
    }
  }

  private trim(): void {
    const oldest = Date.now() - this.keepDays() * 86_400_000;
    const cutoff = new Date(oldest).toISOString().slice(0, 10);
    for (const f of this.days()) if (f.slice(0, 10) < cutoff) fs.rmSync(path.join(this.dir, f), { force: true });
    this.entries = this.entries.filter((e) => when(e) >= oldest);
  }

  /** Failing to save activity must never stop an agent from working. */
  private quietly(fn: () => void): void {
    try {
      fn();
    } catch (error) {
      logger.error("Could not save activity", error);
    }
  }
}

export function when(entry: Entry): number {
  return entry.kind === "run" ? entry.startedAt : entry.at;
}
