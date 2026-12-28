/**
 * What is recorded about each run and check. Types only, shared with the dashboard's pages.
 */

export interface Usage {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface Run {
  kind: "run";
  id: string;
  /** Empty for a job that runs a command without an agent. */
  agentId: string;
  source: "message" | "job" | "heartbeat" | "other";
  jobId?: string;
  jobName?: string;
  startedAt: number;
  endedAt: number;
  status: "ok" | "failed" | "stopped";
  request: string;
  steps: string[];
  reply: string;
  error?: string;
  usage?: Usage;
  /** Dollars, at API prices. Worked out from the usage when missing. */
  cost?: number;
}

/** A job whose check ran and didn't start the job. */
export interface Check {
  kind: "check";
  id: string;
  jobId: string;
  jobName: string;
  agentId: string;
  at: number;
  /** "quiet": nothing to do. "broken": the check itself didn't work. */
  result: "quiet" | "broken";
  error?: string;
}

export type RunSummary = Omit<Run, "request" | "steps" | "reply"> & { title: string; tokens: number };
export type Entry = RunSummary | Check;
