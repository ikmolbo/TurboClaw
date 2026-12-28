/**
 * Phase 10: Daemon — Foreground process daemon
 *
 * Exports:
 *   - DaemonOptions interface
 *   - writePidFile(pidFile): void
 *   - removePidFile(pidFile): void
 *   - checkResetContext(agentId, resetDir?): boolean
 *   - handleMessage(message, config, options?): Promise<void>
 *   - runDaemon(options?): Promise<void>
 */

import { createLogger, enableFileLogging, disableFileLogging } from "../lib/logger";
import { LogRotator } from "../lib/log-rotator";
import { loadConfig, type Config } from "../config";
import { createDaemonCrashGuard } from "../lib/crash-guard";
import {
  readIncoming,
  readOutgoing,
  deleteMessage,
  writeIncoming,
  initializeQueue,
  type IncomingMessage,
} from "../lib/queue";
import { executePrompt, executePromptStreaming, type McpStatuses, type StreamingHandle } from "../agents/executor";
import { harnessFor } from "../agents/harness";
import { TelegramStreamer } from "../channels/telegram";
import { Bots } from "../channels/bots";
import { writeFileAtomic } from "../lib/files";
import { Goals, goalOfJob, goalsFile, noteSession } from "../lib/goals";
import { describeStep, History, type Run } from "../lib/history";
import { HeldMessages, PLAN_MARGIN, PlanUsage, Told, USAGE_LIMIT_WAIT_MS, isCharged, isFromPerson, isUsageLimit, limitsOf, reachedLimit, type PlanWindow, type Reached } from "../lib/limits";
import { Memories, memoryFile } from "../lib/memory";
import { importMemoryFiles } from "../lib/memory-import";
import { ensureTidyJob } from "../lib/memory-tidy";
import { wakeAgents } from "../lib/goal-wake";
import { tellPerson } from "../lib/person";
import { stopCommands } from "../lib/processes";
import { addBuiltInSkills } from "../lib/skills";
import { getOrCreateSessionId, readSessionId, writeSessionId } from "../lib/sessions";
import { catchUp, processTasksNonBlocking } from "../scheduler/index";
import path from "path";
import os from "os";
import fs from "fs";
import { randomUUID } from "crypto";

const logger = createLogger("daemon");

const PLAN_CHECK_MS = 5 * 60_000;

/**
 * Check if the current local time falls within a "HH:MM-HH:MM" active-hours range.
 * Handles overnight ranges (e.g. "22:00-06:00").
 */
export function isWithinActiveHours(range: string): boolean {
  const [startStr, endStr] = range.split("-");
  const [startH, startM] = startStr.split(":").map(Number);
  const [endH, endM] = endStr.split(":").map(Number);

  const now = new Date();
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;

  if (startMinutes <= endMinutes) {
    // Normal range (e.g. 07:00-22:00)
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  } else {
    // Overnight range (e.g. 22:00-06:00)
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  }
}

// ============================================================================
// TYPES
// ============================================================================

export interface DaemonOptions {
  configPath?: string;
  queueDir?: string;
  tasksDir?: string;
  pidFile?: string;
  baseDir?: string;
  resetDir?: string;
  interruptDir?: string;
  _onStart?: () => void;
}

// ============================================================================
// PID FILE MANAGEMENT
// ============================================================================

/**
 * Write the current process PID to the specified file.
 * Creates intermediate directories if they don't exist.
 */
export function writePidFile(pidFile: string): void {
  const dir = path.dirname(pidFile);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(pidFile, String(process.pid), "utf-8");
}

/**
 * Remove the PID file if it exists. Does not throw if absent.
 */
export function removePidFile(pidFile: string): void {
  try {
    if (fs.existsSync(pidFile)) {
      fs.unlinkSync(pidFile);
    }
  } catch {
    // Silently ignore errors
  }
}

// ============================================================================
// RESET CONTEXT SIGNAL
// ============================================================================

/**
 * Check if a reset signal file exists for the given agentId.
 * If it does, delete it and return true. Otherwise return false.
 *
 * Default resetDir: ~/.turboclaw/reset
 */
export function checkResetContext(agentId: string, resetDir?: string): boolean {
  const dir = resetDir ?? path.join(os.homedir(), ".turboclaw", "reset");
  const signalFile = path.join(dir, agentId);

  try {
    if (fs.existsSync(signalFile)) {
      fs.unlinkSync(signalFile);
      return true;
    }
  } catch {
    // Silently ignore errors
  }

  return false;
}

// ============================================================================
// INTERRUPT SIGNAL
// ============================================================================

/**
 * Check if an interrupt signal file exists for the given agentId.
 * If it does, delete it and return the file contents (target session ID,
 * or empty string for "interrupt any session"). Returns null if no signal.
 *
 * Default interruptDir: ~/.turboclaw/interrupt
 */
export function readInterruptSignal(agentId: string, interruptDir?: string): string | null {
  const dir = interruptDir ?? path.join(os.homedir(), ".turboclaw", "interrupt");
  const signalFile = path.join(dir, agentId);

  try {
    if (fs.existsSync(signalFile)) {
      const content = fs.readFileSync(signalFile, "utf-8").trim();
      fs.unlinkSync(signalFile);
      return content;
    }
  } catch {
    // Silently ignore errors
  }

  return null;
}

// ============================================================================
// FAILURE REPLIES
// ============================================================================

/**
 * Text sent to the user when Claude fails without producing any output,
 * so a failed message never just goes unanswered.
 */
export function failureMessage(error?: string): string {
  const [firstLine = ""] = (error ?? "").trim().split("\n");
  const reason = firstLine.slice(0, 200);
  return `Sorry, something went wrong and I couldn't reply.${reason ? ` Reason: ${reason}` : ""}`;
}

// ============================================================================
// MESSAGE HANDLER
// ============================================================================

/**
 * Send an agent's reply. Telegram being unreachable, or the agent having no bot,
 * must never stop the daemon: it returns what went wrong instead, if anything.
 */
async function deliver(streamer: InstanceType<typeof TelegramStreamer> | null, output: string): Promise<string | undefined> {
  try {
    await streamer?.finalize(output);
  } catch (err) {
    logger.error("Could not send the reply", err);
    return `The answer couldn’t be sent: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** What started a run, for the activity record. */
function runSource(message: IncomingMessage): Run["source"] {
  if (message.sender === "heartbeat") return "heartbeat";
  if (message.sender === "scheduler") return "job";
  return message.channel === "telegram" ? "message" : "other";
}

/**
 * Handle an incoming message by dispatching it to the appropriate agent
 * via executePromptStreaming. Returns a Promise that resolves when the
 * execution completes (onComplete or onError is called).
 */
export async function handleMessage(
  message: IncomingMessage,
  config: Config,
  options?: {
    queueDir?: string;
    resetDir?: string;
    bot?: any;
    activeExecutions?: Map<string, { handle: StreamingHandle; sessionId: string }>;
    interruptedAgents?: Set<string>;
    history?: History;
    goals?: Goals;
    memories?: Memories;
    /** The provider's own limit was reached, so this has to be done later. */
    onUsageLimit?: (message: IncomingMessage) => void;
    onMcpStatus?: (agentId: string, servers: McpStatuses) => void;
    onPlanUsage?: (agentId: string, windows: PlanWindow[]) => void;
    /** Sessions that nobody is waiting for, each with a way to stop it until there's room for it. */
    canWait?: Map<string, () => void>;
  }
): Promise<void> {
  const agentId = message.agentId;

  // Ignore if agentId is missing or not in config
  if (!agentId || !config.agents[agentId]) {
    return;
  }

  const agent = config.agents[agentId];
  const workingDirectory = agent.working_directory;

  // Check for reset signal
  const shouldReset = checkResetContext(agentId, options?.resetDir);

  // Resolve session ID for this execution
  let sessionId: string;
  let isNewSession = false;
  if (shouldReset) {
    // Fresh session on reset
    sessionId = randomUUID();
    writeSessionId(agentId, sessionId);
    isNewSession = true;
  } else if (message.sessionId) {
    // Reply-to: switch to the referenced session
    writeSessionId(agentId, message.sessionId);
    sessionId = message.sessionId;
  } else if (message.sessionMode === "isolated") {
    // Isolated: new throwaway session, don't persist to sessions.yaml
    sessionId = randomUUID();
    isNewSession = true;
  } else if (message.sessionMode === "current") {
    // Explicit current: use existing session without creating one
    const existing = readSessionId(agentId);
    if (existing) {
      sessionId = existing;
    } else {
      const result = getOrCreateSessionId(agentId);
      sessionId = result.sessionId;
      isNewSession = result.isNew;
    }
  } else {
    // Default: continue existing session (or create one if this is the first message)
    const result = getOrCreateSessionId(agentId);
    sessionId = result.sessionId;
    isNewSession = result.isNew;
  }

  const execOptions = { agentId, config, reset: shouldReset, sessionId, isNewSession, goals: options?.goals, memories: options?.memories, goalId: goalOfJob(message.jobId) ?? undefined };

  // A session that was for a goal always leaves something for the next one to go by
  const startedAt = Date.now();
  const goalId = goalOfJob(message.jobId);
  const noteGoal = (result: { success: boolean; output?: string; error?: string }) => {
    if (goalId === null || !options?.goals) return;
    try {
      noteSession(options.goals, goalId, agentId, startedAt, result);
      // Stopped by a person isn't the agent's failure
      if (result.error === "it was stopped") {
        // Without a schedule, it would only be started again in an hour
        const [task] = options.goals.goal(goalId).single ? options.goals.tasks(goalId) : [];
        if (task && task.agent === agentId && task.status !== "done" && task.status !== "dropped") options.goals.waitTask("turboclaw", task.id, "It was stopped while it was being done. Answer to have it carried on, or drop it.");
        return;
      }
      const lead = options.goals.goal(goalId).agent;
      for (const news of options.goals.countTries(goalId, agentId, startedAt, agent.name)) {
        tellPerson(config, lead, news, options.queueDir).catch((error) => logger.error("Could not send word about a goal", error));
      }
    } catch (error) {
      logger.error("Could not record how work on the goal went", error);
    }
  };

  const run = options?.history?.start({
    agentId,
    source: runSource(message),
    jobId: message.jobId,
    jobName: message.jobName,
    request: message.message,
  });

  // Nobody is waiting for these, so nobody would notice one that never ends
  const minutes = limitsOf(config).session_minutes;
  let isTooLong = false;
  let isPutOff = false;
  const stopIfTooLong = (handle: StreamingHandle) => {
    if (isFromPerson(message)) return () => {};
    options?.canWait?.set(agentId, () => {
      isPutOff = true;
      handle.cancel();
    });
    const timer = setTimeout(() => {
      isTooLong = true;
      logger.warn("Stopping a session that has gone on too long", { agentId, minutes });
      handle.cancel();
    }, minutes * 60_000);
    return () => {
      clearTimeout(timer);
      options?.canWait?.delete(agentId);
    };
  };
  const putOff = "It was stopped to leave the rest of the plan's allowance for what matters most. It will be done once that starts again";
  const tooLong = `It was stopped after ${minutes} minutes, the most a session may take when nobody is waiting for it`;
  let isDone = () => {};

  // Heartbeat messages use non-streaming execution (no tool-call UI needed)
  if (message.sender === "heartbeat") {
    const result = await executePrompt(workingDirectory, message.message, {
      ...execOptions,
      onStart: (handle) => {
        options?.activeExecutions?.set(agentId, { handle, sessionId });
        isDone = stopIfTooLong(handle);
      },
    });
    isDone();
    options?.activeExecutions?.delete(agentId);
    const output = result.output || "";
    if (options?.interruptedAgents?.delete(agentId)) {
      run?.end({ status: "stopped", reply: output, usage: result.usage, cost: result.cost });
      logger.info("Heartbeat interrupted", { agentId });
      return;
    }
    let undelivered: string | undefined;
    // Strip ANSI escape codes and check if output is just HEARTBEAT_OK
    const cleaned = output.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, "").trim();
    if (cleaned === "HEARTBEAT_OK") {
      logger.info("Heartbeat OK — no action needed", { agentId });
    } else if (message.channel === "telegram") {
      const chatId = parseInt(message.senderId as string);
      const streamer = new TelegramStreamer(options?.bot ?? null, chatId, agentId, sessionId);
      undelivered = await deliver(streamer, output);
    } else {
      logger.info("Heartbeat response (no telegram channel)", { agentId, output: output.substring(0, 100) });
    }
    run?.end({ status: result.success && !undelivered ? "ok" : "failed", reply: output, error: (isTooLong && tooLong) || result.error || undelivered, usage: result.usage, cost: result.cost });
    return;
  }

  // Regular messages use streaming execution
  let streamer: InstanceType<typeof TelegramStreamer> | null = null;
  if (message.channel === "telegram") {
    const chatId = parseInt(message.senderId as string);
    streamer = new TelegramStreamer(options?.bot ?? null, chatId, agentId, sessionId);
  }

  return new Promise<void>((resolve) => {
    const handle = executePromptStreaming(
      workingDirectory,
      message.message,
      {
        onChunk: (chunk: string) => {
          if (streamer) {
            streamer.appendChunk(chunk);
          }
        },
        onMcpStatus: (servers) => options?.onMcpStatus?.(agentId, servers),
        onPlanUsage: (windows) => options?.onPlanUsage?.(agentId, windows),
        onToolUse: (tool) => {
          run?.step(describeStep(tool.name, tool.input));
          if (streamer) {
            streamer.appendToolUse(tool.name, tool.input);
          }
        },
        onComplete: async (result) => {
          isDone();
          if (isTooLong) result = { ...result, success: false, error: tooLong };
          if (isPutOff) result = { ...result, success: false, error: putOff };
          options?.activeExecutions?.delete(agentId);

          // If this agent was interrupted, clean up and send "Interrupted." instead
          const wasInterrupted = options?.interruptedAgents?.has(agentId);
          if (!isPutOff && (result.success || isFromPerson(message) || !isUsageLimit(`${result.error} ${result.output}`))) {
            noteGoal(wasInterrupted ? { ...result, success: false, error: "it was stopped" } : result);
          }
          if (wasInterrupted) {
            options!.interruptedAgents!.delete(agentId);
            run?.end({ status: "stopped", reply: result.output, usage: result.usage, cost: result.cost });
            logger.info("Execution interrupted", { agentId });
            if (streamer) {
              await deliver(streamer, "");
              const chatId = parseInt(message.senderId as string);
              try {
                await options?.bot?.api.sendMessage(chatId, "Interrupted.");
              } catch (err) {
                logger.warn("Failed to send interrupt notification", { err });
              }
            }
            resolve();
            return;
          }

          if (isPutOff) {
            run?.end({ status: "stopped", reply: result.output, error: putOff, usage: result.usage, cost: result.cost });
            if (goalId !== null) options?.goals?.note("turboclaw", goalId, `${putOff}. Check what was left half done.`, "auto");
            await deliver(streamer, "");
            new HeldMessages(options?.queueDir ?? path.join(os.homedir(), ".turboclaw", "queue")).hold(message);
            resolve();
            return;
          }

          if (!result.success && !isFromPerson(message) && isUsageLimit(`${result.error} ${result.output}`)) {
            run?.end({ status: "failed", reply: result.output, error: result.output || result.error, usage: result.usage, cost: result.cost });
            await deliver(streamer, "");
            options?.onUsageLimit?.(message);
            resolve();
            return;
          }

          if (!result.success) {
            logger.error("Claude execution failed", { agentId, exitCode: result.exitCode, error: result.error });
          }
          const output = result.output || (result.success ? "" : failureMessage(result.error));
          const undelivered = await deliver(streamer, output);
          run?.end({
            status: result.success && !undelivered ? "ok" : "failed",
            reply: result.output,
            // Claude often explains a failure in its output and leaves stderr empty
            error: result.success ? undelivered : (result.error !== "Claude execution failed" && result.error) || result.output || result.error,
            usage: result.usage,
            cost: result.cost,
          });
          resolve();
        },
        onError: async (error: Error) => {
          isDone();
          options?.activeExecutions?.delete(agentId);
          run?.end({ status: "failed", error: error.message });
          noteGoal({ success: false, error: error.message });
          logger.error("Executor error", error);
          await deliver(streamer, failureMessage(error.message));
          resolve();
        },
      },
      execOptions
    );

    isDone = stopIfTooLong(handle);
    // Store the handle so the daemon loop can interrupt this execution
    if (agentId) {
      options?.activeExecutions?.set(agentId, { handle, sessionId });
    }
  });
}

// ============================================================================
// MAIN DAEMON
// ============================================================================

/**
 * Run the foreground daemon.
 *
 * 1. Set up paths
 * 2. Create CrashGuard and check shouldAllowRestart()
 * 3. Write PID file
 * 4. try { ... } finally { removePidFile }
 * 5. Inside try:
 *    a. _onStart hook
 *    b. Load config
 *    c. Initialize queue
 *    d. Start Telegram bots, and the web dashboard if it is on
 *    e. If neither is running, run one scheduler tick and return
 *    f. Otherwise run main polling loop
 *
 * Resolves with "restart" if it was asked to restart from the dashboard.
 */
export async function runDaemon(options?: DaemonOptions): Promise<"restart" | void> {
  const baseDir = options?.baseDir ?? path.join(os.homedir(), ".turboclaw");
  const configPath =
    options?.configPath ?? path.join(os.homedir(), ".turboclaw", "config.yaml");
  const queueDir =
    options?.queueDir ?? path.join(os.homedir(), ".turboclaw", "queue");
  const tasksDir =
    options?.tasksDir ?? path.join(os.homedir(), ".turboclaw", "tasks");
  const pidFile =
    options?.pidFile ?? path.join(os.homedir(), ".turboclaw", "daemon.pid");
  const resetDir =
    options?.resetDir ?? path.join(os.homedir(), ".turboclaw", "reset");
  const interruptDir =
    options?.interruptDir ?? path.join(os.homedir(), ".turboclaw", "interrupt");

  // Set up file logging with rotation
  const logsDir = path.join(baseDir, "logs");
  const rotator = new LogRotator({
    filePath: path.join(logsDir, "daemon.log"),
  });
  enableFileLogging(rotator);

  // Check crash guard
  const crashGuard = createDaemonCrashGuard(baseDir);
  const { allowed } = await crashGuard.shouldAllowRestart();
  if (!allowed) {
    logger.error("Crash guard prevented daemon restart");
    return;
  }

  // Write PID file before entering main logic
  writePidFile(pidFile);

  try {
    // Call the _onStart hook (test hook: called after PID file written)
    options?._onStart?.();

    // Load configuration (reloaded periodically in the main loop)
    let config = await loadConfig(configPath);

    // Initialize queue directories
    await initializeQueue(queueDir);

    for (const [agentId, agent] of Object.entries(config.agents)) {
      try {
        const added = addBuiltInSkills(agent.working_directory);
        if (added.length) logger.info("Gave an agent new built-in skills", { agentId, skills: added });
      } catch (error) {
        logger.error("Could not give an agent the built-in skills", { agentId, error });
      }
    }

    const history = new History(path.join(baseDir, "history"), () => config.history_days);
    const goals = new Goals(goalsFile(baseDir), () => config.timezone);
    const memories = new Memories(memoryFile(baseDir), () => config.timezone);
    const takeInMemories = () => {
      try {
        const added = importMemoryFiles(memories, config);
        if (Object.keys(added).length) logger.info("Took in memories from files", added);
        ensureTidyJob(tasksDir, path.join(baseDir, "state", "tidy-job"));
      } catch (error) {
        logger.error("Could not take in memories from files", error);
      }
    };
    takeInMemories();

    const plans = new PlanUsage(path.join(baseDir, "state", "plan-usage.json"));

    // Start Telegram bots for agents with telegram config
    const bots = new Bots();

    // "Stop" in the dashboard: everything but the dashboard is off. Kept in a
    // file, so it holds after a restart too. Without the dashboard there would be
    // no way to start again, so it only counts while the dashboard is on.
    const pausedFile = path.join(baseDir, "state", "stopped");
    let paused = Boolean(config.dashboard?.enabled) && fs.existsSync(pausedFile);
    let restarting = false;
    let running = true;
    // Telegram can take a long time to answer, so nothing that matters waits for this
    const syncBots = () => bots.sync(() => (paused || !running ? null : config)).catch((error) => logger.error("Could not update the bots", error));

    // Pick up settings changes: the dashboard calls this after saving, and the
    // main loop calls it every minute for changes made any other way.
    const reloadConfig = async () => {
      const newConfig = await loadConfig(configPath);
      if (JSON.stringify(newConfig) !== JSON.stringify(config)) {
        config = newConfig;
        takeInMemories();
        logger.debug("Config reloaded");
      }
      void syncBots();
    };

    const activeExecutions = new Map<string, { handle: StreamingHandle; sessionId: string }>();
    const interruptedAgents = new Set<string>();
    const busyAgents = new Set<string>();

    /** Stop what agents and jobs are doing, and wait a moment for them to say so. */
    const interruptAll = async () => {
      stopCommands();
      const told = new Set<StreamingHandle>();
      // An agent can be busy a moment before it can be interrupted, so keep looking
      for (let i = 0; i < 50 && busyAgents.size > 0; i++) {
        for (const [agentId, { handle }] of activeExecutions) {
          if (told.has(handle)) continue;
          told.add(handle);
          interruptedAgents.add(agentId);
          handle.cancel();
        }
        await Bun.sleep(100);
      }
    };

    const power = {
      startedAt: Date.now(),
      paused: () => paused,
      restarting: () => restarting,
      stop: async () => {
        fs.mkdirSync(path.dirname(pausedFile), { recursive: true });
        fs.writeFileSync(pausedFile, "");
        paused = true;
        // Before the bots, which are needed to tell people their request was interrupted
        await interruptAll();
        void syncBots();
        logger.info("Stopped from the dashboard");
      },
      start: async () => {
        fs.rmSync(pausedFile, { force: true });
        paused = false;
        void syncBots();
        logger.info("Started from the dashboard");
      },
      restart: () => {
        restarting = true;
        running = false;
        logger.info("Restarting from the dashboard");
      },
    };

    // Loaded only when it is on: nothing else needs a web server
    let dashboard: import("../dashboard/server").Dashboard | undefined;
    const openDashboard = async () => {
      if (dashboard || !config.dashboard?.enabled) return;
      try {
        const { startDashboard } = await import("../dashboard/server");
        const { findHarness, prepareHarness } = await import("../agents/harness");
        const { listModels } = await import("../agents/models");
        const harnesses: import("../dashboard/server").HarnessControls = {
          prepare: (harness) => prepareHarness(harness),
          models: (harness, name, provider) => listModels(harness, findHarness(harness)!, name, provider),
        };
        dashboard = startDashboard({ baseDir, configPath, tasksDir, queueDir, config: () => config, history, goals, memories, plans, bots, reload: reloadConfig, power, harnesses });
      } catch (error) {
        // Its address may not be ready yet, soon after the machine starts
        logger.error("The dashboard could not start. Trying again in a minute", error);
      }
    };
    await openDashboard();
    if (config.dashboard?.enabled) void syncBots();
    else await syncBots();

    // If there is nothing to keep running for (no bots and no dashboard),
    // run one scheduler tick and return
    if (bots.size === 0 && !config.dashboard?.enabled) {
      await processTasksNonBlocking(tasksDir, queueDir, new Date(), config.env, { timezone: config.timezone, history });
      return;
    }

    // Set up graceful shutdown
    const shutdown = () => {
      logger.info("Daemon shutdown signal received");
      running = false;
    };

    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);

    // Main polling loop
    let lastSchedulerRun = 0;
    let lastConfigReload = Date.now();
    const SCHEDULER_INTERVAL_MS = 30 * 1000; // 30 seconds
    const CONFIG_RELOAD_INTERVAL_MS = 60 * 1000; // 1 minute
    const POLL_INTERVAL_MS = 1000; // 1 second
    const lastHeartbeat = new Map<string, number>();

    /** When schedules were last looked at, kept in a file so that it's known after a restart. */
    const tickFile = path.join(baseDir, "state", "last-tick");
    const readTick = () => {
      try {
        return Number(fs.readFileSync(tickFile, "utf-8")) || 0;
      } catch {
        return 0;
      }
    };
    const writeTick = (at: number) => {
      try {
        writeFileAtomic(tickFile, String(at));
      } catch (error) {
        logger.warn("Could not note the time", error);
      }
    };

    const canWait = new Map<string, () => void>();
    /** Remember it, and if it has got too close, stop what can be done later. */
    const heardPlan = (provider: string, windows: PlanWindow[]) => {
      plans.heard(provider, windows);
      if (!plans.nearlyUsed(provider, Math.min(99, limitsOf(config).plan_percent + PLAN_MARGIN))) return;
      for (const [agentId, stop] of [...canWait]) {
        const agent = config.agents[agentId];
        if (agent?.provider !== provider || agent.important) continue;
        logger.warn("Stopping work until the plan's allowance starts again", { agentId });
        stop();
      }
    };
    /** Ask how much of a Claude plan is used. In the background: it can take a few seconds. */
    const askPlan = () => {
      const provider = Object.values(config.agents).map((a) => a.provider).find((p) => harnessFor(p, config.providers[p]) === "claude");
      const agentId = Object.keys(config.agents).find((id) => config.agents[id]!.provider === provider);
      if (!provider || isCharged(config, agentId)) return;
      import("../agents/plan").then(({ readClaudePlan }) => readClaudePlan(config, plans.windows(provider))).then((windows) => windows.length && heardPlan(provider, windows))
        .catch((error) => logger.warn("Could not find out how much of the plan is used", error));
    };
    let lastAskedPlan = 0;

    // Work that nobody asked for just now waits while a limit is reached
    const held = new HeldMessages(queueDir);
    const told = new Told(path.join(baseDir, "state", "limits-told.json"));
    /** Until when each provider's own limit is taken to last. */
    const usageLimits = new Map<string, number>();
    const reached = (agentId: string): (Reached & { until?: string }) | null => {
      const provider = config.agents[agentId]?.provider ?? "";
      if ((usageLimits.get(provider) ?? 0) > Date.now()) return { who: `usage:${provider}`, why: `The usage limit of your ${provider} account has been reached` };
      // Leave what's left for the agents that matter most, and for the person
      const window = !config.agents[agentId]?.important && plans.nearlyUsed(provider, limitsOf(config).plan_percent);
      if (window) {
        const until = new Intl.DateTimeFormat("en-GB", { timeZone: config.timezone, weekday: "short", hour: "2-digit", minute: "2-digit" }).format(window.resetsAt);
        return { who: `plan:${provider}`, why: `${window.percent}% of your ${provider} plan's ${window.name} allowance is used`, until: `${until} (${config.timezone})` };
      }
      return reachedLimit(history.all(), config, agentId);
    };
    const mayRun = (agentId: string) => !reached(agentId);
    const holdBack = async (message: IncomingMessage): Promise<boolean> => {
      const agentId = message.agentId ?? "";
      if (isFromPerson(message) || !config.agents[agentId]) return false;
      const limit = reached(agentId);
      if (!limit) return false;
      held.hold(message);
      logger.warn("Held back until there's room under the limit", { agentId, reason: limit.why });
      if (told.isNew(limit.who, goals.today())) {
        // Everyone's limit matters more than whose bot says so
        const isForAll = limit.who !== agentId;
        const from = isForAll ? Object.keys(config.agents).find((id) => config.agents[id]!.telegram) : agentId;
        const important = Object.values(config.agents).filter((a) => a.important).map((a) => a.name);
        await tellPerson(config, from, limit.until
          ? `${limit.why}. What your agents start by themselves waits until ${limit.until}, to leave some for you${important.length ? ` and ${important.join(" and ")}` : ""}.`
          : limit.who.startsWith("usage:")
          ? `${limit.why}. What your agents start by themselves waits, and is tried again every half hour until it works.`
          : `${limit.why}. ${isForAll ? "What they start by themselves waits until tomorrow. You can still message any of them" : "What it starts by itself waits until tomorrow. You can still message it"}, and change the limit in the dashboard under Settings.`, queueDir);
      }
      return true;
    };

    while (running) {
      // Reload config periodically (picks up model, heartbeat, env changes without restart)
      const reloadNow = Date.now();
      if (reloadNow - lastConfigReload >= CONFIG_RELOAD_INTERVAL_MS) {
        lastConfigReload = reloadNow;
        try {
          if (reloadNow - lastAskedPlan >= PLAN_CHECK_MS) {
            lastAskedPlan = reloadNow;
            askPlan();
          }
          held.release(mayRun);
          memories.expire();
          for (const store of [goals, memories]) store.backUp();
          // Not while stopped, or while the agent may still be on it
          for (const { goalId, agent } of paused ? [] : goals.singlesToRetry()) {
            if (!busyAgents.has(agent)) await wakeAgents(goals, goalId, [agent], config, queueDir);
          }
        } catch (error) {
          logger.error("Could not look after the goals and memories", error);
        }
        try {
          await reloadConfig();
          await openDashboard();
        } catch (error) {
          logger.warn("Config reload failed, keeping previous config", { error });
        }
      }
      // Nothing starts while stopped. Messages wait in the queue, or at Telegram.
      if (paused) {
        // What would have run meanwhile was stopped on purpose
        if (Date.now() - lastSchedulerRun >= SCHEDULER_INTERVAL_MS) writeTick((lastSchedulerRun = Date.now()));
        await Bun.sleep(POLL_INTERVAL_MS);
        continue;
      }

      // Process incoming queue
      try {
        const queued = await readIncoming(queueDir, { skipAgentIds: busyAgents });
        if (queued) {
          await deleteMessage(queued.id, "incoming", queueDir);
          const agentId = queued.message.agentId ?? "";
          if (await holdBack(queued.message)) continue;
          busyAgents.add(agentId);
          const bot = bots.get(agentId);
          handleMessage(queued.message, config, {
            queueDir, resetDir, bot,
            activeExecutions, interruptedAgents, history, goals, memories, canWait,
            onMcpStatus: (id, servers) => dashboard?.recordMcp(id, servers),
            onPlanUsage: (id, windows) => heardPlan(config.agents[id]?.provider ?? "", windows),
            onUsageLimit: (message) => {
              usageLimits.set(config.agents[agentId]?.provider ?? "", Date.now() + USAGE_LIMIT_WAIT_MS);
              held.hold(message);
              logger.warn("Waiting for the provider's usage limit to pass", { agentId });
            },
          })
            .catch((err) => {
              logger.error("handleMessage error", err);
            })
            .finally(() => {
              busyAgents.delete(agentId);
            });
        }
      } catch (error) {
        logger.error("Error reading incoming queue", error);
      }

      // Check for interrupt signals on busy agents
      for (const agentId of busyAgents) {
        const targetSessionId = readInterruptSignal(agentId, interruptDir);
        if (targetSessionId !== null) {
          const execution = activeExecutions.get(agentId);
          if (execution) {
            // Empty string = interrupt any session; otherwise must match
            if (targetSessionId === "" || targetSessionId === execution.sessionId) {
              interruptedAgents.add(agentId);
              execution.handle.cancel();
              logger.info("Interrupt signal processed", { agentId, targetSessionId });
            } else {
              logger.info("Interrupt signal ignored — session mismatch", {
                agentId,
                targetSessionId,
                runningSessionId: execution.sessionId,
              });
            }
          }
        }
      }

      // Run scheduler tick every ~30s
      const now = Date.now();
      if (now - lastSchedulerRun >= SCHEDULER_INTERVAL_MS) {
        lastSchedulerRun = now;
        const lastTick = readTick();
        writeTick(now);
        // Longer than a minute, and something may have been missed
        if (lastTick && now - lastTick > 90_000) {
          catchUp(tasksDir, queueDir, new Date(lastTick), new Date(now), config.env, { timezone: config.timezone, history }).catch((err) => logger.error("Could not catch up on what was missed", err));
        }
        processTasksNonBlocking(tasksDir, queueDir, new Date(), config.env, { timezone: config.timezone, history }).catch((err) => {
          logger.error("Scheduler tick error", err);
        });
      }

      // Check heartbeats for agents with heartbeat config
      for (const [agentId, agent] of Object.entries(config.agents)) {
        const hb = agent.heartbeat;
        if (!hb || !hb.interval || hb.interval === false) continue;

        const lastBeat = lastHeartbeat.get(agentId) ?? 0;
        const intervalMs = (hb.interval as number) * 1000;
        if (now - lastBeat < intervalMs) continue;

        // Only log skip reasons once per due heartbeat (not every poll cycle)
        if (!hb.telegram_chat_id) {
          logger.debug("Heartbeat skipped — no telegram_chat_id configured", { agentId });
          lastHeartbeat.set(agentId, now);
          continue;
        }
        if (hb.active_hours && !isWithinActiveHours(hb.active_hours)) {
          logger.debug("Heartbeat skipped — outside active hours", { agentId, active_hours: hb.active_hours });
          lastHeartbeat.set(agentId, now);
          continue;
        }

        // Read HEARTBEAT.md from agent's working directory
        try {
          const heartbeatPath = path.join(agent.working_directory, "HEARTBEAT.md");
          const file = Bun.file(heartbeatPath);
          const exists = await file.exists();
          if (!exists) {
            logger.warn("HEARTBEAT.md not found, skipping heartbeat", { agentId, heartbeatPath });
            lastHeartbeat.set(agentId, now);
            continue;
          }

          const content = await file.text();
          const trimmed = content.trim();
          // Skip if empty or only comments
          const nonCommentLines = trimmed.split("\n").filter((line) => !line.startsWith("#") && line.trim() !== "");
          if (nonCommentLines.length === 0) {
            logger.warn("HEARTBEAT.md is empty or only comments, skipping", { agentId });
            lastHeartbeat.set(agentId, now);
            continue;
          }

          // Queue heartbeat as an incoming message
          await writeIncoming(
            {
              channel: "telegram",
              sender: "heartbeat",
              senderId: String(hb.telegram_chat_id),
              message: content,
              timestamp: now,
              messageId: `heartbeat-${agentId}-${now}`,
              agentId,
            },
            queueDir
          );

          lastHeartbeat.set(agentId, now);
          logger.info("Queued heartbeat for agent", { agentId });
        } catch (error) {
          logger.error("Failed to queue heartbeat", { agentId, error });
        }
      }

      await Bun.sleep(POLL_INTERVAL_MS);
    }

    await interruptAll();
    dashboard?.stop();
    await bots.stopAll();

    // Remove signal handlers
    process.off("SIGTERM", shutdown);
    process.off("SIGINT", shutdown);
    if (restarting) return "restart";
  } finally {
    disableFileLogging();
    removePidFile(pidFile);
  }
}
