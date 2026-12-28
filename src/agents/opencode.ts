/**
 * Runs an agent in OpenCode, the harness for models that are neither Claude nor
 * OpenAI's, through `opencode acp`: the Agent Client Protocol
 * (https://agentclientprotocol.com). Settings go in an environment variable,
 * because arguments are visible to every user on the machine.
 */

import { Database } from "bun:sqlite";
import fs from "fs";
import os from "os";
import path from "path";
import { writeFileAtomic } from "../lib/files";
import type { McpServerConfig } from "../config";
import type { Usage } from "../lib/history";
import { nativeSession, saveNativeSession } from "../lib/harness-sessions";
import { agentMcpServers } from "../lib/mcp";
import type { HarnessRun } from "./harness-run";
import type { StreamingHandle } from "./executor";
import { Messages, RpcError, runConversation } from "./session-runner";

const KEY_VARIABLE = "TURBOCLAW_PROVIDER_KEY";
/** The Pi can take a while to start one. */
const MCP_TIMEOUT_MS = 60_000;

function mcpServer(server: McpServerConfig) {
  if (server.url) return { type: "remote", url: server.url, ...(server.headers && { headers: server.headers }), enabled: true, timeout: MCP_TIMEOUT_MS };
  return { type: "local", command: [server.command!, ...(server.args ?? [])], environment: server.env ?? {}, enabled: true, timeout: MCP_TIMEOUT_MS };
}

/** Servers set up in OpenCode itself, which an agent with its own list mustn't get. */
function opencodeOwnServers(cwd: string): string[] {
  const home = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config");
  const files = [path.join(home, "opencode"), cwd, path.join(cwd, ".opencode")].flatMap((dir) => ["config.json", "opencode.json", "opencode.jsonc"].map((f) => path.join(dir, f)));
  return files.flatMap((file) => {
    try {
      return Object.keys((Bun.JSONC.parse(fs.readFileSync(file, "utf-8")) as { mcp?: object }).mcp ?? {});
    } catch {
      return [];
    }
  });
}

/** What OpenCode calls a tool, in Claude Code's terms. */
export function opencodeToolUse(tool: string, input: Record<string, any>, servers: string[] = []): { name: string; input: Record<string, any> } {
  const file_path = input.filePath ?? input.path;
  switch (tool) {
    case "bash": return { name: "Bash", input: { command: input.command, description: input.description } };
    case "read": return { name: "Read", input: { file_path } };
    case "write": return { name: "Write", input: { file_path } };
    case "edit": case "multiedit": case "patch": case "apply_patch":
      return { name: "Edit", input: { file_path: file_path ?? String(input.patchText ?? "").match(/^\*\*\* \w+ File: (.+)$/m)?.[1] } };
    case "grep": return { name: "Grep", input: { pattern: input.pattern } };
    case "glob": return { name: "Glob", input: { pattern: input.pattern } };
    case "webfetch": return { name: "WebFetch", input: { url: input.url } };
    case "websearch": return { name: "WebSearch", input: { query: input.query } };
    case "skill": return { name: "Skill", input: { skill: input.name } };
    case "task": return { name: "Agent", input: { description: input.description } };
    case "todowrite": return { name: "TodoWrite", input: {} };
    default: {
      // It joins a server's name and its tool's name with an underscore, having made both plain
      const server = servers.find((s) => tool.startsWith(`${s.replace(/[^a-zA-Z0-9_-]/g, "_")}_`));
      return server ? { name: `mcp__${server}__${tool.slice(server.length + 1)}`, input } : { name: tool, input };
    }
  }
}

/**
 * What a session has used since a given time. It only tells us about the last of
 * the model's answers, and there is one for each step, so this adds them up from
 * its own records.
 */
export function opencodeUsage(session: string, since: number, env: NodeJS.ProcessEnv): Usage | undefined {
  const file = path.join(env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "opencode", "opencode.db");
  let db: Database | undefined;
  try {
    db = new Database(file, { readonly: true });
    const rows = db.query("SELECT data FROM message WHERE session_id = ? AND time_created >= ?").all(session, since) as { data: string }[];
    const used = rows.map((r) => JSON.parse(r.data)).filter((m) => m.role === "assistant" && m.tokens).map((m) => m.tokens);
    if (!used.length) return undefined;
    const sum = (pick: (t: any) => number | undefined) => used.reduce((n, t) => n + (pick(t) ?? 0), 0);
    return { input: sum((t) => t.input), output: sum((t) => (t.output ?? 0) + (t.reasoning ?? 0)), cacheWrite: sum((t) => t.cache?.write), cacheRead: sum((t) => t.cache?.read) };
  } catch {
    return undefined; // Another version may keep them differently
  } finally {
    db?.close();
  }
}

export function runOpenCode(run: HarnessRun): StreamingHandle {
  const { cwd, message, callbacks, options, provider, providerName, model } = run;
  const listed = agentMcpServers(options.config, options.agentId);
  const names = Object.keys(listed ?? {});

  // It only takes extra instructions as a file
  const contextFile = path.join(os.homedir(), ".turboclaw", "state", "opencode", `${options.agentId}.md`);
  writeFileAtomic(contextFile, run.systemContext);

  // Without Exa there is no web search
  const env: Record<string, string | undefined> = { ...run.env, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_ENABLE_EXA: "1" };
  if (provider?.api_key) env[KEY_VARIABLE] = provider.api_key;
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    model: `${providerName}/${model}`,
    // Otherwise it may send the conversation's title to some other model
    small_model: `${providerName}/${model}`,
    enabled_providers: [providerName],
    // Naming the model lets it use one that OpenCode doesn't know yet, or a service it has never heard of
    provider: {
      [providerName]: {
        options: { ...(provider?.api_key && { apiKey: `{env:${KEY_VARIABLE}}` }), ...(provider?.base_url && { baseURL: provider.base_url }) },
        models: { [model]: {} },
      },
    },
    // Nobody is there to answer a question or give permission
    permission: { "*": "allow", question: "deny" },
    instructions: [contextFile],
    autoupdate: false,
    share: "disabled",
    snapshot: false,
    ...(listed && {
      mcp: {
        ...Object.fromEntries(opencodeOwnServers(cwd).map((name) => [name, { enabled: false }])),
        ...Object.fromEntries(Object.entries(listed).map(([name, s]) => [name, mcpServer(s)])),
      },
    }),
  });

  const messages = new Messages(callbacks.onChunk);
  return runConversation({ name: "OpenCode", args: [run.program, "acp"], cwd, env, maxCost: run.maxCost }, callbacks, messages, (rpc) => {
    let session: string | undefined;
    let isPrompted = false;
    let promptedAt = 0;
    let usage: Usage | undefined;
    const tools = new Map<string, { name: string; told: boolean }>();

    const open = async (): Promise<string> => {
      const { sessionId, isNewSession } = options;
      const known = sessionId && nativeSession("opencode", sessionId);
      if (known) {
        try {
          await rpc.call("session/resume", { sessionId: known, cwd, mcpServers: [] });
          return known;
        } catch (error) {
          if (!(error instanceof RpcError && /not found/i.test(error.message))) throw error;
        }
      }
      const { sessionId: id } = await rpc.call("session/new", { cwd, mcpServers: [] });
      if (sessionId) saveNativeSession("opencode", sessionId, id, isNewSession ?? false);
      return id;
    };

    return {
      async run() {
        await rpc.call("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "turboclaw", version: "1.0.0" } });
        session = await open();
        isPrompted = true;
        promptedAt = Date.now();
        const result = await rpc.call("session/prompt", { sessionId: session, prompt: [{ type: "text", text: message }] }, null).catch((error: Error) => {
          throw new Error(error.message.replace(/^Internal error: /, ""));
        });
        const u = result?.usage;
        if (u) usage = { input: u.inputTokens ?? 0, output: u.outputTokens ?? 0, cacheWrite: u.cachedWriteTokens ?? 0, cacheRead: u.cachedReadTokens ?? 0 };
        if (!messages.last() && result?.stopReason === "refusal") throw new Error("The model refused to answer");
      },

      onNotification(method, params) {
        // Until the message is sent, anything said is from before
        if (method !== "session/update" || !isPrompted || params.sessionId !== session) return;
        const u = params.update ?? {};
        if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") messages.add(u.messageId ?? "", u.content.text);
        if (u.sessionUpdate === "tool_call") tools.set(u.toolCallId, { name: u.title, told: false });
        if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
          const tool = tools.get(u.toolCallId);
          // The first update has the name; what it was asked to do comes when it starts
          if (!tool || tool.told || (u.status !== "in_progress" && u.status !== "completed" && u.status !== "failed")) return;
          tool.told = true;
          callbacks.onToolUse?.(opencodeToolUse(tool.name, u.rawInput ?? {}, names));
        }
      },

      onRequest(method, params) {
        if (method !== "session/request_permission") return undefined;
        const allow = (params.options ?? []).find((o: any) => /^allow/.test(o.kind));
        return { outcome: allow ? { outcome: "selected", optionId: allow.optionId } : { outcome: "cancelled" } };
      },

      interrupt() {
        if (!isPrompted) return false;
        rpc.notify("session/cancel", { sessionId: session });
        return true;
      },
      usage: () => (session && isPrompted ? opencodeUsage(session, promptedAt, run.env) : undefined) ?? usage,
    };
  });
}
