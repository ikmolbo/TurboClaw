import fs from "fs";
import { stripVTControlCharacters } from "util";
import { spawn, type ChildProcess } from "child_process";
import { createLogger } from "../lib/logger";
import { join } from "path";
import os from "os";
import { format } from "date-fns";
import type { Config } from "../config";
import { ensureFilesDir } from "../lib/files";
import { readRole } from "../lib/role";
import { mcpArgs } from "../lib/mcp";
import type { Usage } from "../lib/history";
import type { Goals } from "../lib/goals";
import type { Memories } from "../lib/memory";
import { dollars, isCharged, limitsOf, type PlanWindow } from "../lib/limits";
import { DRAIN_MS } from "../lib/processes";
import { isNewToClaude } from "../lib/harness-sessions";
import { agentHarness, ensureHarness, findHarness, harnessTitle, installCommand, type OtherHarness } from "./harness";
import type { HarnessRun } from "./harness-run";

const logger = createLogger("executor");

export interface ExecutionResult {
  success: boolean;
  output?: string;
  error?: string;
  exitCode?: number;
  /** Tokens used. Only known for streaming runs. */
  usage?: Usage;
  /** Dollars, at API prices, if the program says. */
  cost?: number;
}

/**
 * Model name mapping from shorthand to full model ID
 */
const MODEL_MAP: Record<string, string> = {
  opus: "claude-opus-5-6",
  sonnet: "claude-sonnet-5-6",
  haiku: "claude-haiku-5-5",
};

/**
 * Find the claude executable path
 * Checks `which claude` first, then common locations
 */
export function findClaudePath(): string {
  const possiblePaths = [
    "/usr/local/bin/claude",
    "/opt/homebrew/bin/claude",
    join(os.homedir(), ".bun/bin/claude"),
    join(os.homedir(), ".local/bin/claude"),
  ];

  const { execSync } = require("child_process");

  // Try 'which claude' first
  try {
    const whichResult = execSync("which claude", { encoding: "utf-8" }).trim();
    if (whichResult) {
      return whichResult;
    }
  } catch {
    // Fall through to check common paths
  }

  // Check common paths
  const { existsSync } = require("fs");
  for (const path of possiblePaths) {
    if (existsSync(path)) {
      return path;
    }
  }

  // Default to just 'claude' and let shell resolve it
  return "claude";
}

/**
 * Build a system context string with date, timezone, and OS info
 */
function buildSystemContext(agentId?: string, folders: ExtraFolder[] = [], filesDir?: string | null, hasGoals = false, colleagues: string[] = [], role = ""): string {
  // "Wednesday 18th February 2026"
  const dateStr = format(new Date(), "EEEE do MMMM yyyy");

  // Timezone from system locale
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  // System info
  const platform = os.type();
  const platformName =
    platform === "Darwin" ? "macOS"
    : platform === "Windows_NT" ? "Windows"
    : platform;
  const release = os.release();
  const arch = os.arch();

  let context = `Today's date is ${dateStr}. Timezone: ${timezone}. System: ${platformName} ${release} (${arch}).`;
  if (agentId) {
    context += ` Your agent ID is: ${agentId}`;
  }
  if (role) context += `\n\nYour role, from ROLE.md. Your colleagues can read it too, to know what to give you:\n${role}`;
  if (filesDir) {
    context += `\n\nAttachments people send you are saved in ${filesDir}. Keep other files you download or make there too, unless your instructions give them another place. Name them yyyymmdd-lowercase-filename.ext, such as ${format(new Date(), "yyyyMMdd")}-sales-report.pdf, starting with the date you save them.`;
  }
  if (hasGoals) {
    context += "\n\nFor work that will go on for days or weeks, keep a goal, so that each session carries on where the last one stopped. Before you set one up, use the turboclaw-goals skill, which starts by interviewing your person, one question at a time";
    if (colleagues.length) {
      context += `\n\nOther agents work here too, each with its own instructions, skills and memory:\n${colleagues.map((c) => `- ${c}`).join("\n")}\nFor all of what one does, and what to give it: turboclaw agents show <agent>. If your person asks for something from one of them, or a job is better done by one, give it to them: turboclaw task add "…" --for <agent> --details "…". They're woken to do it, and you're woken with the result. For work that goes on, or has several steps, use a goal. The turboclaw-goals skill has more, under “Giving tasks to other agents”. A helper you start yourself isn't one of them, so never pass its work off as theirs.`;
    }
  }
  if (folders.length > 0) {
    context += "\n\nBesides your working directory, you can use these folders. If one has an AGENTS.md or CLAUDE.md, read it before working there.";
    for (const f of folders) context += `\n- ${f.path}${f.about ? `: ${f.about}` : ""}`;
  }
  return context;
}

/** The other agents, with what each is for. */
function colleagues(options: ExecuteOptions): string[] {
  return Object.entries(options.config?.agents ?? {})
    .filter(([id]) => id !== options.agentId)
    .map(([id, a]) => `${id}${a.name.toLowerCase() === id ? "" : ` (${a.name})`}${a.about ? `: ${a.about.replace(/\s+/g, " ").slice(0, 200)}` : ""}`);
}

type ExtraFolder = { path: string; about?: string };

/** The agent's extra folders. A missing one is left out, so it can't stop the agent from starting. */
function extraFolders(options: ExecuteOptions): ExtraFolder[] {
  const agent = options.agentId ? options.config?.agents?.[options.agentId] : undefined;
  return (agent?.extra_folders ?? []).filter((f) => fs.existsSync(f.path));
}

/**
 * Options shared between executePrompt and executePromptStreaming
 */
export interface ExecuteOptions {
  continue?: boolean;
  reset?: boolean;
  config?: Config;
  agentId?: string;
  /** Claude session UUID. When provided, --session-id or --resume is passed. */
  sessionId?: string;
  /** When true, use --session-id (new session). When false, use --resume (continue). */
  isNewSession?: boolean;
  /** Where the agent's long-term goals are kept, and what it remembers. */
  goals?: Goals;
  memories?: Memories;
  /** The goal or task this session is for. */
  goalId?: number;
}

/**
 * The message, with what the agent remembers and where its goals stand in front
 * when it needs telling. It isn't part of the system prompt, because changing
 * that during a conversation means paying for the whole of it again.
 */
function withRecords(message: string, { goals, memories, config, agentId, sessionId }: ExecuteOptions): string {
  // A command such as /compact only works at the very start
  if (!agentId || !sessionId || message.startsWith("/")) return message;
  const tryTo = (what: string, work: () => string | null | undefined) => {
    try {
      return work();
    } catch (error) {
      logger.error(`Could not tell the agent ${what}`, error);
      return null;
    }
  };
  const isShared = config?.agents?.[agentId]?.memory_mode !== "isolated";
  return [
    tryTo("what it remembers", () => memories?.startFor({ agent: agentId, shared: isShared }, sessionId)),
    tryTo("where its goals stand", () => goals?.briefFor(agentId, sessionId)),
    message,
  ].filter(Boolean).join("\n\n");
}

/** The environment every harness gets: ours, the settings', and who the agent is. */
export function baseEnv(options: ExecuteOptions): NodeJS.ProcessEnv {
  // CLAUDECODE would make Claude Code think it is running inside itself
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CLAUDECODE;
  // A conversation can go on for months. Beyond this it is summed up, or each reply would cost more than the last
  env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ??= "200000";
  Object.assign(env, options.config?.env);
  if (options.agentId) env.TURBOCLAW_AGENT_ID = options.agentId;
  // So that what it starts can be traced back to this, however many agents it goes through
  if (options.goalId) env.TURBOCLAW_GOAL_ID = String(options.goalId);
  else delete env.TURBOCLAW_GOAL_ID;
  return env;
}

/** Why a session was cut short, for whoever is reading. */
export const overBudget = (config: Config | undefined) => `I stopped here, because this session reached its limit of ${dollars(limitsOf(config).session_cost)}. Say “carry on” if you want me to go on. The limit is in the dashboard's settings.`;

/** Said only to other harnesses, whose own instructions are for someone watching a terminal. */
const REPLY_CONTEXT = `Your last message is sent to the person as your reply, in Markdown. They may not see anything you write before it, or the output of your commands, so put everything they need in it. Nobody can answer questions or give approval while you work: if you need something, ask in your reply.`;

/** Run a request in Codex or OpenCode. It reports back exactly as Claude Code does. */
function executeElsewhere(harness: OtherHarness, workingDirectory: string, message: string, callbacks: StreamingCallbacks, options: ExecuteOptions): StreamingHandle {
  let handle: StreamingHandle | undefined;
  let cancelled = false;
  const start = async () => {
    let program = findHarness(harness);
    if (!program) {
      callbacks.onToolUse?.({ name: "Bash", input: { command: installCommand(harness), description: `Installing ${harnessTitle(harness)}` } });
      program = await ensureHarness(harness);
    }
    const agent = options.config!.agents[options.agentId!]!;
    const folders = extraFolders(options);
    // Loaded only when used, so a problem in it can't affect Claude's agents
    const begin = harness === "codex" ? (await import("./codex")).runCodex : (await import("./opencode")).runOpenCode;
    if (cancelled) return;
    const run: HarnessRun = {
      program, cwd: workingDirectory, message, env: baseEnv(options), options, callbacks,
      providerName: agent.provider, provider: options.config!.providers[agent.provider], model: agent.model,
      maxCost: isCharged(options.config, options.agentId) ? { dollars: limitsOf(options.config).session_cost, message: overBudget(options.config) } : undefined,
      systemContext: `${buildSystemContext(options.agentId, folders, ensureFilesDir(workingDirectory), Boolean(options.goals), colleagues(options), readRole(workingDirectory))}\n\n${REPLY_CONTEXT}`,
    };
    handle = begin(run);
  };
  start().catch((error) => {
    if (!cancelled) callbacks.onError(error instanceof Error ? error : new Error(String(error)));
  });
  return {
    cancel: () => {
      if (handle) return handle.cancel();
      if (cancelled) return;
      cancelled = true;
      // Not started yet. An installation carries on, ready for next time
      queueMicrotask(() => callbacks.onComplete({ success: false, error: `${harnessTitle(harness)} was stopped before it finished`, exitCode: 1 }));
    },
  };
}

/**
 * Build the args and env for spawning claude
 */
function buildSpawnParams(
  workingDirectory: string,
  message: string,
  options: ExecuteOptions
): { claudePath: string; args: string[]; env: NodeJS.ProcessEnv } {
  const claudePath = findClaudePath();

  const env = baseEnv(options);

  // Apply provider configuration
  if (options.config && options.agentId) {
    const agent = options.config.agents?.[options.agentId];
    if (agent) {
      const provider = options.config.providers[agent.provider];

      if (provider) {
        if (provider.api_key) {
          env.ANTHROPIC_API_KEY = provider.api_key;
        }
        if (provider.base_url) {
          env.ANTHROPIC_BASE_URL = provider.base_url;
        }
      }

      // Map model shorthand to full model ID
      const modelName = MODEL_MAP[agent.model.toLowerCase()] ?? agent.model;
      env.ANTHROPIC_MODEL = modelName;
    }
  }

  // Prepare arguments
  const args: string[] = [
    "--dangerously-skip-permissions",
  ];

  // --session-id creates a new session with that UUID; --resume continues an existing one
  if (options.sessionId) {
    if (isNewToClaude(options.sessionId, options.isNewSession ?? false)) {
      args.push("--session-id", options.sessionId);
    } else {
      args.push("--resume", options.sessionId);
    }
  }

  if (options.config && options.agentId) {
    args.push(...mcpArgs(options.config, options.agentId));
  }

  if (isCharged(options.config, options.agentId)) args.push("--max-budget-usd", String(limitsOf(options.config).session_cost));

  const folders = extraFolders(options);
  if (folders.length > 0) args.push("--add-dir", ...folders.map((f) => f.path));
  args.push("--append-system-prompt", buildSystemContext(options.agentId, folders, options.agentId ? ensureFilesDir(workingDirectory) : null, Boolean(options.goals), colleagues(options), options.agentId ? readRole(workingDirectory) : ""));
  args.push("-p", message);

  return { claudePath, args, env };
}

/**
 * Calls back once when Claude has finished, with its exit code and, if it was
 * killed, why. A program it left in the background can keep its output open for
 * ever, so after it exits that is only waited for briefly.
 */
function whenFinished(child: ChildProcess, callback: (code: number, killed?: string) => void): void {
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (code: number | null, signal?: NodeJS.Signals | null) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (code !== null) return callback(code);
    callback(-1, `Claude was stopped before it finished${signal === "SIGKILL" ? ", perhaps because the machine ran out of memory" : ""}`);
  };
  child.on("exit", (code, signal) => {
    timer = setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(code, signal);
    }, DRAIN_MS);
  });
  child.on("close", finish);
}

/** Ask Claude to stop, and make it stop if it doesn't. */
function cancelHandle(child: ChildProcess): StreamingHandle {
  return {
    cancel: () => {
      child.kill();
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 3000).unref();
    },
  };
}

/**
 * Execute a Claude prompt (non-streaming).
 * Returns a Promise<ExecutionResult>.
 */
export async function executePrompt(
  workingDirectory: string,
  message: string,
  options: ExecuteOptions & { onStart?: (handle: StreamingHandle) => void } = {}
): Promise<ExecutionResult> {
  message = withRecords(message, options);
  const harness = agentHarness(options.config, options.agentId);
  if (harness !== "claude") {
    logger.info(`Executing ${harnessTitle(harness)}`, { workingDir: workingDirectory, messageLength: message.length, agentId: options.agentId });
    return new Promise((resolve) => {
      const handle = executeElsewhere(harness, workingDirectory, message, {
        onChunk: () => {},
        onComplete: resolve,
        onError: (error) => resolve({ success: false, error: error.message, exitCode: -1 }),
      }, options);
      options.onStart?.(handle);
    });
  }

  const { claudePath, args, env } = buildSpawnParams(workingDirectory, message, options);
  args.push("--output-format=json"); // Which says what it used

  logger.info("Executing Claude", {
    workingDir: workingDirectory,
    messageLength: message.length,
    continue: options.continue ?? true,
    reset: options.reset ?? false,
    agentId: options.agentId,
  });

  return new Promise<ExecutionResult>((resolve) => {
    let output = "";
    let errorOutput = "";

    const childProcess = spawn(claudePath, args, {
      cwd: workingDirectory,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    childProcess.stdout?.on("data", (data: Buffer) => {
      output += data.toString();
    });

    childProcess.stderr?.on("data", (data: Buffer) => {
      errorOutput += data.toString();
    });

    childProcess.on("error", (error: Error) => {
      logger.error("Failed to execute Claude", error);
      resolve({
        success: false,
        error: `Failed to spawn Claude: ${error.message}`,
        exitCode: -1,
      });
    });

    options.onStart?.(cancelHandle(childProcess));

    whenFinished(childProcess, (code, killed) => {
      const ended = parseEvent(output);
      const result = Array.isArray(ended) ? ended.at(-1) : ended;
      const isOverBudget = result?.subtype === "error_max_budget_usd";
      const used = { usage: readUsage(result?.usage), cost: typeof result?.total_cost_usd === "number" ? result.total_cost_usd as number : undefined };
      if (result?.type === "result") output = isOverBudget ? overBudget(options.config) : String(result.result ?? "");
      if (code === 0) {
        logger.info("Claude execution completed", {
          exitCode: code,
          outputLength: output.length,
        });
        resolve({
          success: true,
          output: output.trim(),
          exitCode: code,
          ...used,
        });
      } else {
        logger.error("Claude execution failed", {
          exitCode: code,
          error: killed ?? errorOutput,
        });
        resolve({
          success: false,
          error: killed ?? (isOverBudget ? "It reached the limit for one session" : stripVTControlCharacters(errorOutput) || "Claude execution failed"),
          output: output.trim(),
          exitCode: code,
          ...used,
        });
      }
    });
  });
}

/**
 * Streaming callbacks
 */
export interface ToolUseEvent {
  name: string;
  input: Record<string, any>;
}

/** How each of the agent's MCP servers fared when Claude started. */
export type McpStatuses = { name: string; status: string }[];

export interface StreamingCallbacks {
  onChunk: (chunk: string) => void;
  onToolUse?: (tool: ToolUseEvent) => void;
  onMcpStatus?: (servers: McpStatuses) => void;
  /** How much of the plan is used, if the account has one. */
  onPlanUsage?: (windows: PlanWindow[]) => void;
  onComplete: (result: ExecutionResult) => void;
  onError: (error: Error) => void;
}

/**
 * Streaming handle returned by executePromptStreaming
 */
export interface StreamingHandle {
  cancel: () => void;
}

/** One line of stream-json output, or null if it isn't JSON. */
function parseEvent(line: string): any {
  if (!line.trim()) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function readUsage(usage: any): Usage | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  return {
    input: n(usage.input_tokens),
    output: n(usage.output_tokens),
    cacheWrite: n(usage.cache_creation_input_tokens),
    cacheRead: n(usage.cache_read_input_tokens),
  };
}

function addUp(all: Usage[]): Usage | undefined {
  if (!all.length) return undefined;
  const sum = (key: keyof Usage) => all.reduce((n, u) => n + u[key], 0);
  return { input: sum("input"), output: sum("output"), cacheWrite: sum("cacheWrite"), cacheRead: sum("cacheRead") };
}

/**
 * Execute a Claude prompt with streaming output.
 * Uses --output-format=stream-json for real-time token streaming.
 * Returns a handle with cancel() immediately (synchronous).
 */
export function executePromptStreaming(
  workingDirectory: string,
  message: string,
  callbacks: StreamingCallbacks,
  options: ExecuteOptions = {}
): StreamingHandle {
  message = withRecords(message, options);
  const harness = agentHarness(options.config, options.agentId);
  if (harness !== "claude") {
    logger.info(`Executing ${harnessTitle(harness)} (streaming)`, { workingDir: workingDirectory, messageLength: message.length, agentId: options.agentId });
    return executeElsewhere(harness, workingDirectory, message, callbacks, options);
  }

  const { claudePath, args, env } = buildSpawnParams(workingDirectory, message, options);

  // Enable stream-json output for real-time token streaming
  args.push("--output-format=stream-json", "--verbose", "--include-partial-messages");

  logger.info("Executing Claude (streaming)", {
    workingDir: workingDirectory,
    messageLength: message.length,
    agentId: options.agentId,
  });

  let resultText = "";
  let textFromChunks = "";
  let errorOutput = "";
  let lineBuffer = "";
  let usage: Usage | undefined;
  let cost: number | undefined;
  let isOverBudget = false;
  /** What each of the model's answers used, in case it is stopped before it adds them up. */
  const usageSoFar = new Map<string, Usage>();

  const handleLine = (line: string) => {
    const event = parseEvent(line);
    if (!event) return;

    // Token-level streaming via --include-partial-messages
    if (event.type === "stream_event") {
      const delta = event.event?.type === "content_block_delta" ? event.event.delta : undefined;
      if (delta?.type === "text_delta" && delta.text) {
        textFromChunks += delta.text;
        callbacks.onChunk(delta.text);
      }
    } else if (event.type === "assistant" && Array.isArray(event.message?.content)) {
      const used = readUsage(event.message.usage);
      if (used && event.message.id) usageSoFar.set(event.message.id, used);
      for (const block of event.message.content) {
        if (block.type === "tool_use" && block.name) {
          callbacks.onToolUse?.({ name: block.name, input: block.input ?? {} });
        }
      }
    } else if (event.type === "system" && event.subtype === "init" && Array.isArray(event.mcp_servers)) {
      callbacks.onMcpStatus?.(event.mcp_servers);
    } else if (event.type === "rate_limit_event") {
      const windows = Object.entries(event.rate_limit_info?.unifiedWindows ?? {}).flatMap(([name, w]: [string, any]): PlanWindow[] =>
        typeof w?.utilization === "number" && typeof w.resetsAt === "number"
          ? [{ name: { five_hour: "5-hour", seven_day: "weekly" }[name] ?? name.replace(/_/g, " "), percent: Math.round(w.utilization * 100), resetsAt: w.resetsAt * 1000 }]
          : []);
      if (windows.length) callbacks.onPlanUsage?.(windows);
    } else if (event.type === "result") {
      if (typeof event.result === "string") resultText = event.result;
      usage = readUsage(event.usage);
      if (typeof event.total_cost_usd === "number") cost = event.total_cost_usd;
      isOverBudget = event.subtype === "error_max_budget_usd";
    }
  };

  const childProcess = spawn(claudePath, args, {
    cwd: workingDirectory,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  childProcess.stdout?.on("data", (data: Buffer) => {
    lineBuffer += data.toString();
    const lines = lineBuffer.split("\n");
    lineBuffer = lines.pop() ?? ""; // Keep incomplete last line in buffer

    for (const line of lines) handleLine(line);
  });

  childProcess.stderr?.on("data", (data: Buffer) => {
    errorOutput += data.toString();
  });

  childProcess.on("error", (error: Error) => {
    logger.error("Failed to execute Claude (streaming)", error);
    callbacks.onError(error);
  });

  whenFinished(childProcess, (code, killed) => {
    // Process any remaining data in the line buffer
    handleLine(lineBuffer);

    // Prefer the result event text, fall back to accumulated chunks
    const output = [resultText || textFromChunks, isOverBudget && overBudget(options.config)].filter(Boolean).join("\n\n");
    usage ??= addUp([...usageSoFar.values()]);

    if (code === 0) {
      callbacks.onComplete({
        success: true,
        output: output.trim(),
        exitCode: code,
        usage,
        cost,
      });
    } else {
      callbacks.onComplete({
        success: false,
        error: killed ?? (isOverBudget ? "It reached the limit for one session" : stripVTControlCharacters(errorOutput) || "Claude execution failed"),
        output: output.trim(),
        exitCode: code,
        usage,
        cost,
      });
    }
  });

  return cancelHandle(childProcess);
}
