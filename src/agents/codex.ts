/**
 * Runs an agent in Codex, OpenAI's harness, through `codex app-server`. That
 * sends the reply as it is written, and takes its settings (including keys for
 * MCP servers) as messages, so nothing private shows in the list of processes.
 *
 * https://learn.chatgpt.com/docs/app-server explains the messages, and
 * `codex app-server generate-ts` describes them in full.
 */

import fs from "fs";
import os from "os";
import path from "path";
import type { McpServerConfig } from "../config";
import type { Usage } from "../lib/history";
import { nativeSession, saveNativeSession } from "../lib/harness-sessions";
import { windowName } from "../lib/limits";
import { agentMcpServers } from "../lib/mcp";
import { agentSkillsDir } from "../lib/skills";
import type { StreamingHandle } from "./executor";
import type { HarnessRun } from "./harness-run";
import { Messages, RpcError, runConversation } from "./session-runner";

const KEY_VARIABLE = "TURBOCLAW_PROVIDER_KEY";
const CLIENT = { clientInfo: { name: "turboclaw", title: "TurboClaw", version: "1.0.0" }, capabilities: null };

/** As for Claude's agents, any tool may be used, and slow ones are waited for. */
const MCP_SETTINGS = { default_tools_approval_mode: "approve", startup_timeout_sec: 60, tool_timeout_sec: 3600 };

function mcpServer(server: McpServerConfig, env: Record<string, string>) {
  if (server.url) return { url: server.url, ...(server.headers && { http_headers: server.headers }), ...MCP_SETTINGS };
  return { command: server.command, args: server.args ?? [], env: { ...env, ...server.env }, ...MCP_SETTINGS };
}

/** Servers set up in Codex itself, which an agent with its own list mustn't get. */
function codexOwnServers(cwd: string): string[] {
  const home = process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
  return [path.join(home, "config.toml"), path.join(cwd, ".codex", "config.toml")].flatMap((file) => {
    try {
      const { mcp_servers } = Bun.TOML.parse(fs.readFileSync(file, "utf-8")) as { mcp_servers?: object };
      return Object.keys(mcp_servers ?? {});
    } catch {
      return [];
    }
  });
}

/** What an item says about a tool being used, in Claude Code's terms. */
export function codexToolUses(item: any): { name: string; input: Record<string, any> }[] {
  switch (item?.type) {
    case "commandExecution": {
      const actions: any[] = item.commandActions ?? [];
      const only = actions.length === 1 ? actions[0] : undefined;
      if (only?.type === "read") return [{ name: "Read", input: { file_path: only.path ?? only.name } }];
      if (only?.type === "search" && only.query) return [{ name: "Grep", input: { pattern: only.query } }];
      // Without the shell it was wrapped in
      const command = actions.map((a) => a.command).filter(Boolean).join(" && ") || item.command;
      return [{ name: "Bash", input: { command } }];
    }
    case "fileChange":
      return (item.changes ?? []).map((c: any) => ({ name: (c.kind?.type ?? c.kind) === "add" ? "Write" : "Edit", input: { file_path: c.path } }));
    case "mcpToolCall": return [{ name: `mcp__${item.server}__${item.tool}`, input: item.arguments ?? {} }];
    case "webSearch": return [{ name: "WebSearch", input: { query: item.query || item.action?.query || item.action?.url } }];
    case "collabAgentToolCall": return item.prompt ? [{ name: "Agent", input: { description: String(item.prompt).split("\n")[0]!.slice(0, 200) } }] : [];
    case "imageView": return [{ name: "Read", input: { file_path: item.path } }];
    default: return [];
  }
}

export function runCodex(run: HarnessRun): StreamingHandle {
  const { cwd, message, callbacks, options, provider, model } = run;
  const env: Record<string, string | undefined> = { ...run.env };
  const key = provider?.api_key ?? (provider?.base_url ? undefined : env.OPENAI_API_KEY);
  if (key) env[KEY_VARIABLE] = key;
  // Without a key or an address, Codex uses its own sign-in
  const ownProvider = key || provider?.base_url;

  const listed = agentMcpServers(options.config, options.agentId);
  const servers = Object.entries(listed ?? {});
  const usable = servers.filter(([, s]) => s.type !== "sse"); // Codex can't use the older kind
  const settings = {
    model,
    modelProvider: ownProvider ? "turboclaw" : "openai",
    cwd,
    approvalPolicy: "never",
    sandbox: "danger-full-access",
    developerInstructions: run.systemContext,
    config: {
      ...(ownProvider && {
        model_providers: {
          turboclaw: { name: "TurboClaw", base_url: provider?.base_url ?? "https://api.openai.com/v1", wire_api: "responses", ...(key && { env_key: KEY_VARIABLE }) },
        },
      }),
      project_doc_max_bytes: 1_000_000,
      project_doc_fallback_filenames: ["CLAUDE.md"],
      // Commands get the agent's own PATH and variables, not what a login shell would set
      allow_login_shell: false,
      shell_environment_policy: { inherit: "all", ignore_default_excludes: true },
      web_search: "live",
      features: {
        omit_skill_descriptions: false,
        // Otherwise it can carry on by itself after replying
        goals: false,
        // Start every server now, so that the dashboard can show which ones work
        mcp_lazy_stdio_startup: false,
        // An agent with its own list of servers doesn't get the apps connected to the ChatGPT account either
        ...(listed && { apps: false }),
      },
      ...(listed && {
        mcp_servers: {
          ...Object.fromEntries(codexOwnServers(cwd).map((name) => [name, { enabled: false }])),
          ...Object.fromEntries(usable.map(([name, s]) => [name, mcpServer(s, options.config?.env ?? {})])),
        },
      }),
    },
  };

  const messages = new Messages(callbacks.onChunk);
  return runConversation({ name: "Codex", args: [run.program, "app-server"], cwd, env, maxCost: run.maxCost }, callbacks, messages, (rpc) => {
    let thread: string | undefined;
    let turn: string | undefined;
    // By turn, because resuming repeats the figures of the one before
    const usage = new Map<string, Usage>();
    const status = new Map(servers.filter(([, s]) => s.type === "sse").map(([name]) => [name, "failed"]));
    let done!: (error?: Error) => void;
    const ended = new Promise<Error | undefined>((resolve) => { done = resolve; });

    const open = async (): Promise<string> => {
      const { sessionId, isNewSession } = options;
      const known = sessionId && nativeSession("codex", sessionId);
      if (known) {
        try {
          return (await rpc.call("thread/resume", { threadId: known, excludeTurns: true, ...settings })).thread.id;
        } catch (error) {
          if (!(error instanceof RpcError)) throw error;
          if (error.data?.type === "modelProviderMismatch" || /model provider/i.test(error.message)) {
            // It was signed in another way then. It won't go on with that conversation, but will with a copy
            const { id } = (await rpc.call("thread/fork", { threadId: known, excludeTurns: true, ...settings })).thread;
            saveNativeSession("codex", sessionId, id, false);
            return id;
          }
          if (!/not found|no rollout/i.test(error.message)) throw error;
        }
      }
      const { id } = (await rpc.call("thread/start", settings)).thread;
      if (sessionId) saveNativeSession("codex", sessionId, id, isNewSession ?? false);
      return id;
    };

    return {
      async run() {
        await rpc.call("initialize", CLIENT);
        rpc.notify("initialized");
        if (!ownProvider) {
          const { account, requiresOpenaiAuth } = await rpc.call("account/read", {});
          if (!account && requiresOpenaiAuth) throw new Error("Codex is not logged in. Add an OpenAI key, or run: codex login --device-auth");
        }
        if (fs.existsSync(agentSkillsDir(cwd))) await rpc.call("skills/extraRoots/set", { extraRoots: [agentSkillsDir(cwd)] });
        thread = await open();
        turn = (await rpc.call("turn/start", { threadId: thread, input: [{ type: "text", text: message, text_elements: [] }] })).turn.id;
        const error = await ended;
        if (error) throw error;
      },

      onNotification(method, params) {
        // A helper the agent started has a thread of its own
        if (thread && params.threadId && params.threadId !== thread) return;
        switch (method) {
          case "item/agentMessage/delta": return messages.add(params.itemId, params.delta);
          case "item/started":
            for (const use of codexToolUses(params.item)) callbacks.onToolUse?.(use);
            return;
          case "item/completed":
            if (params.item?.type === "agentMessage") messages.finish(params.item.id, params.item.text ?? "", /answer/.test(params.item.phase ?? ""));
            return;
          case "thread/tokenUsage/updated": {
            const last = params.tokenUsage?.last;
            if (!last) return;
            const before = usage.get(params.turnId);
            const cached = last.cachedInputTokens ?? 0;
            const written = last.cacheWriteInputTokens ?? 0;
            usage.set(params.turnId, {
              input: (before?.input ?? 0) + Math.max(0, last.inputTokens - cached - written),
              output: (before?.output ?? 0) + last.outputTokens,
              cacheWrite: (before?.cacheWrite ?? 0) + written,
              cacheRead: (before?.cacheRead ?? 0) + cached,
            });
            return;
          }
          case "mcpServer/startupStatus/updated": {
            if (params.status !== "ready" && params.status !== "failed") return;
            const signIn = params.status === "failed" && /auth|log ?in/i.test(`${params.failureReason ?? ""}`);
            status.set(params.name, params.status === "ready" ? "connected" : signIn ? "needs-auth" : "failed");
            callbacks.onMcpStatus?.([...status].map(([name, s]) => ({ name, status: s })));
            return;
          }
          case "account/rateLimits/updated": {
            const { primary, secondary } = params.rateLimits ?? {};
            const windows = [primary, secondary].flatMap((w) => (w?.windowDurationMins && w.resetsAt ? [{ name: windowName(w.windowDurationMins), percent: Math.round(w.usedPercent), resetsAt: w.resetsAt * 1000 }] : []));
            if (windows.length) callbacks.onPlanUsage?.(windows);
            return;
          }
          case "turn/completed": {
            const { status: how, error } = params.turn ?? {};
            return done(how === "failed" ? new Error(error?.message ?? "Codex could not finish") : undefined);
          }
        }
      },

      onRequest: (method) => (method === "mcpServer/elicitation/request" ? { action: "decline", content: null } : undefined),

      interrupt() {
        if (!thread || !turn) return false;
        rpc.call("turn/interrupt", { threadId: thread, turnId: turn }).catch(() => {});
        return true;
      },
      usage: () => (turn ? usage.get(turn) : undefined),
    };
  });
}

/** The models Codex offers whoever is signed in, its favourite first. */
export function codexModels(program: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    let models: { model: string; isDefault: boolean }[] = [];
    runConversation({ name: "Codex", args: [program, "app-server"], cwd: os.homedir(), env: process.env }, {
      onChunk: () => {},
      onComplete: (result) => (result.success ? resolve([...models.filter((m) => m.isDefault), ...models.filter((m) => !m.isDefault)].map((m) => m.model)) : reject(new Error(result.error))),
      onError: reject,
    }, new Messages(() => {}), (rpc) => ({
      async run() {
        await rpc.call("initialize", CLIENT, 30_000);
        rpc.notify("initialized");
        models = (await rpc.call("model/list", {}, 30_000)).data;
      },
      onNotification: () => {},
      interrupt: () => false,
      usage: () => undefined,
    }));
  });
}
