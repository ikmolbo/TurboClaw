/**
 * Phase 9 Scheduler — unified module
 *
 * Merges schema.ts, parser.ts, executor.ts, tick.ts into a single file.
 * Uses the `croner` library instead of the custom cron parser.
 */

import { stripVTControlCharacters } from "util";
import { runShell } from "../lib/processes";
import { z } from "zod";
import { Cron } from "croner";
import * as YAML from "yaml";
import fs from "fs";
import path from "path";
import { writeIncoming } from "../lib/queue";
import { createLogger } from "../lib/logger";
import type { History } from "../lib/history";

const logger = createLogger("scheduler");

// ============================================================================
// TYPES & SCHEMA
// ============================================================================

const TaskActionSchema = z.object({
  type: z.enum(["agent-message", "heartbeat", "command"]),
  agent: z.string().optional(),
  message: z.string().optional(),
  command: z.string().optional(),
  condition: z.string().optional(),
  replyTo: z.string().optional(),
  /** Session mode for agent-message tasks: "isolated" (default) starts a
   *  throwaway session; "latest" continues the agent's current session. */
  session: z.enum(["isolated", "latest"]).default("isolated"),
});

const TaskSchema = z.object({
  name: z.string().min(1, "Task name is required"),
  schedule: z.string().min(1, "Cron schedule is required"),
  action: TaskActionSchema,
  lastRun: z.string().nullable().optional(),
  enabled: z.boolean().default(true),
});

export type Task = z.infer<typeof TaskSchema>;

export type TaskFile = {
  filename: string;
  task: Task;
};

// ============================================================================
// SCHEMA VALIDATION
// ============================================================================

export function validateTask(
  data: unknown
): { success: true; data: Task } | { success: false; error: string } {
  const result = TaskSchema.safeParse(data);

  if (!result.success) {
    return {
      success: false,
      error: result.error.message || "Validation failed",
    };
  }

  const task = result.data;

  if (task.action.type === "agent-message") {
    if (!task.action.agent) {
      return { success: false, error: "agent-message requires 'agent' field" };
    }
    if (!task.action.message) {
      return { success: false, error: "agent-message requires 'message' field" };
    }
  }

  if (task.action.type === "heartbeat") {
    if (!task.action.agent) {
      return { success: false, error: "heartbeat requires 'agent' field" };
    }
  }

  if (task.action.type === "command") {
    if (!task.action.command) {
      return { success: false, error: "command requires 'command' field" };
    }
  }

  return { success: true, data: task };
}

// ============================================================================
// CRON SCHEDULING (croner-based)
// ============================================================================

export function shouldRunNow(
  cronExpr: string,
  lastRun: string | null | undefined,
  now: Date = new Date(),
  timezone = "UTC"
): boolean {
  try {
    if (!cronExpr) return false;
    const job = new Cron(cronExpr, { timezone });

    // Get next run after just before the current minute starts
    const startOfCurrentMinute = new Date(now);
    startOfCurrentMinute.setUTCSeconds(0, 0);
    const justBefore = new Date(startOfCurrentMinute.getTime() - 1);

    const nextRun = job.nextRun(justBefore);
    if (!nextRun) return false;

    // Does croner's next run fall in the current minute?
    const cronFiresNow =
      nextRun.getUTCFullYear() === now.getUTCFullYear() &&
      nextRun.getUTCMonth() === now.getUTCMonth() &&
      nextRun.getUTCDate() === now.getUTCDate() &&
      nextRun.getUTCHours() === now.getUTCHours() &&
      nextRun.getUTCMinutes() === now.getUTCMinutes();

    if (!cronFiresNow) return false;

    // Prevent duplicate run within same minute
    if (!lastRun) return true;
    const lastRunDate = new Date(lastRun);
    if (isNaN(lastRunDate.getTime())) return true;

    const lastRunMinute = Math.floor(lastRunDate.getTime() / 60000);
    const nowMinute = Math.floor(now.getTime() / 60000);
    return nowMinute > lastRunMinute;
  } catch {
    return false;
  }
}

export function getNextRunTime(cronExpr: string, from: Date = new Date(), timezone = "UTC"): Date {
  const job = new Cron(cronExpr, { timezone });
  const next = job.nextRun(from);
  if (!next) throw new Error(`Could not compute next run time for: ${cronExpr}`);
  return next;
}

/** The fewest minutes between two of a schedule's next runs. */
export function shortestGap(cronExpr: string, timezone = "UTC"): number {
  const runs = new Cron(cronExpr, { timezone }).nextRuns(30);
  return Math.min(Infinity, ...runs.slice(1).map((run, i) => (run.getTime() - runs[i]!.getTime()) / 60_000));
}

// ============================================================================
// FILE I/O
// ============================================================================

export async function loadTaskFiles(
  tasksDir: string
): Promise<{ tasks: TaskFile[]; errors: number }> {
  if (!fs.existsSync(tasksDir)) {
    return { tasks: [], errors: 0 };
  }

  let entries: string[];
  try {
    entries = fs.readdirSync(tasksDir);
  } catch {
    return { tasks: [], errors: 0 };
  }

  const yamlFiles = entries.filter(
    (f) => f.endsWith(".yaml") || f.endsWith(".yml")
  );

  const tasks: TaskFile[] = [];
  let errors = 0;

  for (const filename of yamlFiles) {
    const filepath = path.join(tasksDir, filename);
    try {
      let raw = await Bun.file(filepath).text();
      // Bare cron expressions starting with * are invalid YAML (alias syntax).
      // Auto-quote them so hand-edited task files don't break.
      raw = raw.replace(/^(\s*schedule:\s*)(\*.*)$/m, '$1"$2"');
      const parsed = YAML.parse(raw);
      const validation = validateTask(parsed);
      if (validation.success) {
        tasks.push({ filename: filepath, task: validation.data });
      } else {
        logger.warn(`Invalid task in ${filename}: ${validation.error}`);
        errors++;
      }
    } catch (err) {
      logger.warn(`Failed to load task file ${filename}`, err);
      errors++;
    }
  }

  return { tasks, errors };
}

export async function saveTask(filepath: string, task: Task): Promise<void> {
  const tmpPath = `${filepath}.tmp`;
  await Bun.write(tmpPath, YAML.stringify(task));
  fs.renameSync(tmpPath, filepath);
}

// ============================================================================
// EXECUTION
// ============================================================================

/** The id of a job is its file name without the ending. */
export function taskId(filename: string): string {
  return path.basename(filename).replace(/\.ya?ml$/, "");
}

/**
 * Run a job's check.
 *
 * Exit 0 runs the job. Exit 1 means there is nothing to do, as with `test` and
 * `grep`. Anything else (a missing command, a script that crashed) means the
 * check itself is broken: the job is skipped too, but it is worth telling someone.
 */
export async function runCondition(
  condition: string,
  envVars: Record<string, string> = {},
  timeoutMs?: number
): Promise<{ result: "pass" | "quiet" | "broken"; output: string }> {
  const { stdout, stderr, exitCode, killed, stopped } = await runShell(condition, { env: { ...process.env, ...envVars }, timeout: timeoutMs, stoppable: true });
  if (stopped) return { result: "quiet", output: "Stopped" };
  const output = stripVTControlCharacters(stderr.trim() || stdout.trim()).slice(-2000);
  if (exitCode === 0) return { result: "pass", output: stdout.trim().slice(-2000) };
  if (exitCode === 1) return { result: "quiet", output };
  return { result: "broken", output: output || (killed ? "It took too long and was stopped" : `It ended with code ${exitCode}`) };
}

export async function executeTask(
  task: Task,
  queueDir?: string,
  envVars?: Record<string, string>,
  jobId?: string
): Promise<{ success: boolean; message?: string; error?: string; skipped?: boolean; broken?: boolean; stopped?: boolean }> {
  const { action } = task;
  const job = jobId ? { jobId, jobName: task.name } : {};

  // Check condition gate first
  if (action.condition) {
    const check = await runCondition(action.condition, envVars);
    if (check.result === "quiet") return { success: false, error: "Condition not met", skipped: true };
    if (check.result === "broken") return { success: false, error: check.output, skipped: true, broken: true };
  }

  switch (action.type) {
    case "agent-message": {
      const hasReplyTo = !!action.replyTo;
      await writeIncoming(
        {
          channel: hasReplyTo ? "telegram" : "internal",
          sender: "scheduler",
          senderId: action.replyTo ?? "scheduler",
          agentId: action.agent!,
          message: action.message!,
          timestamp: Date.now(),
          messageId: `scheduler-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          sessionMode: action.session === "latest" ? "current" : "isolated",
          ...job,
        },
        queueDir
      );
      return { success: true, message: "Message queued" };
    }

    case "heartbeat": {
      const hasReplyTo = !!action.replyTo;
      await writeIncoming(
        {
          channel: hasReplyTo ? "telegram" : "internal",
          sender: "heartbeat",
          senderId: action.replyTo ?? "heartbeat",
          agentId: action.agent!,
          message: "🫀 Automated heartbeat check",
          timestamp: Date.now(),
          messageId: `heartbeat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          ...job,
        },
        queueDir
      );
      return { success: true, message: "Heartbeat queued" };
    }

    case "command": {
      const { stdout, stderr, exitCode, stopped } = await runShell(action.command!, { env: { ...process.env, ...envVars }, stoppable: true });
      if (stopped) return { success: false, error: "Stopped", stopped: true };
      if (exitCode !== 0) {
        return {
          success: false,
          error: `Command failed (exit ${exitCode}): ${stderr || stdout}`.trim(),
        };
      }
      return { success: true, message: stdout.trim() };
    }

    default: {
      return { success: false, error: `Unknown action type: ${(action as any).type}` };
    }
  }
}

// ============================================================================
// RUNNING A JOB AND RECORDING WHAT HAPPENED
// ============================================================================

/**
 * Run a job and add the outcome to the activity record. Only commands are
 * recorded as runs here: a message to an agent is recorded when the agent
 * picks it up.
 */
export async function runTask(
  { filename, task }: TaskFile,
  options: { queueDir?: string; envVars?: Record<string, string>; history?: History } = {}
): Promise<Awaited<ReturnType<typeof executeTask>>> {
  const { queueDir, envVars, history } = options;
  const id = taskId(filename);
  const about = { jobId: id, jobName: task.name, agentId: task.action.agent ?? "" };
  const run = task.action.type === "command" && !task.action.condition
    ? history?.start({ ...about, source: "job", request: task.action.command! })
    : undefined;

  let result: Awaited<ReturnType<typeof executeTask>>;
  try {
    result = await executeTask(task, queueDir, envVars, id);
  } catch (err) {
    result = { success: false, error: err instanceof Error ? err.message : String(err) };
  }

  if (result.skipped) {
    history?.check({ ...about, result: result.broken ? "broken" : "quiet", error: result.broken ? result.error : undefined });
    if (result.broken) logger.error("Task check is broken", { name: task.name, error: result.error });
    else logger.debug("Task skipped (condition not met)", { name: task.name });
    return result;
  }

  if (task.action.type === "command" || !result.success) {
    // With a check in front, whether there is a run to record is only known now
    const record = run ?? history?.start({ ...about, source: "job", request: task.action.command ?? task.action.message ?? "" });
    record?.end({ status: result.success ? "ok" : result.stopped ? "stopped" : "failed", reply: result.message, error: result.error });
  }
  if (result.stopped) logger.info("Task stopped", { name: task.name });
  else if (result.success) logger.info("Task executed", { name: task.name, message: result.message });
  else logger.error("Task failed", { name: task.name, error: result.error });
  return result;
}

// ============================================================================
// TICK — process all due tasks non-blocking
// ============================================================================

/** After longer than this, it isn't what was wanted any more. */
const CATCH_UP_MS = 12 * 3_600_000;

/**
 * Run what should have run since a moment ago but didn't, because TurboClaw was
 * restarting or the machine was off. Each runs once, however often it was missed.
 */
export async function catchUp(
  tasksDir: string,
  queueDir: string,
  since: Date,
  now: Date = new Date(),
  envVars?: Record<string, string>,
  options: { timezone?: string; history?: History } = {}
): Promise<string[]> {
  const from = new Date(Math.max(since.getTime(), now.getTime() - CATCH_UP_MS));
  // This minute's are run as usual
  const until = Math.floor(now.getTime() / 60_000) * 60_000;
  const { tasks } = await loadTaskFiles(tasksDir);
  const caught: string[] = [];
  for (const { filename, task } of tasks) {
    if (!task.enabled) continue;
    let due: Date;
    try {
      due = getNextRunTime(task.schedule, from, options.timezone);
    } catch {
      continue; // It never runs, which the dashboard says
    }
    if (due.getTime() >= until || (task.lastRun && new Date(task.lastRun) >= due)) continue;
    task.lastRun = now.toISOString();
    await saveTask(filename, task);
    caught.push(task.name);
    logger.info("Running what was missed", { name: task.name, due: due.toISOString() });
    runTask({ filename, task }, { queueDir, envVars, history: options.history }).catch((err) => logger.error("Task threw exception", { name: task.name, error: err }));
  }
  return caught;
}

export async function processTasksNonBlocking(
  tasksDir: string,
  queueDir: string,
  now: Date = new Date(),
  envVars?: Record<string, string>,
  options: { timezone?: string; history?: History } = {}
): Promise<{ executed: number; skipped: number; errors: number }> {
  const result = { executed: 0, skipped: 0, errors: 0 };

  const { tasks, errors } = await loadTaskFiles(tasksDir);
  result.errors += errors;

  for (const { filename, task } of tasks) {
    // Skip disabled tasks
    if (!task.enabled) {
      result.skipped++;
      continue;
    }

    // Check if task should run now
    if (!shouldRunNow(task.schedule, task.lastRun, now, options.timezone)) {
      continue;
    }

    // CRITICAL: Update lastRun FIRST before execution
    task.lastRun = now.toISOString();
    await saveTask(filename, task);

    result.executed++;

    // Fire in background (non-blocking)
    runTask({ filename, task }, { queueDir, envVars, history: options.history }).catch((err) => {
      logger.error("Task threw exception", { name: task.name, error: err });
    });
  }

  return result;
}
