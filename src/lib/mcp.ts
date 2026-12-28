/**
 * MCP servers: which ones each agent gets, and checking that one works.
 */

import { stripVTControlCharacters } from "util";
import os from "os";
import path from "path";
import type { Config, McpServerConfig } from "../config";
import { writeFileAtomic } from "./files";
import { createLogger } from "./logger";

const logger = createLogger("mcp");

/** The description is ours; Claude Code gets the rest. */
function forClaude({ about: _about, ...server }: McpServerConfig): Record<string, unknown> {
  return server.url ? { type: "http", ...server } : server;
}

/**
 * Arguments that give Claude Code exactly the servers this agent lists.
 *
 * An agent without an mcp_servers list is left alone: it uses whatever Claude
 * Code itself is set up with, as before this setting existed.
 *
 * The list goes through a private file, because arguments are visible to every
 * user on the machine and these can hold keys.
 */
export function mcpArgs(config: Config, agentId: string, stateDir = path.join(os.homedir(), ".turboclaw", "state", "mcp")): string[] {
  const servers = agentMcpServers(config, agentId);
  if (!servers) return [];

  const mcpServers = Object.fromEntries(Object.entries(servers).map(([name, server]) => [name, forClaude(server)]));
  const file = path.join(stateDir, `${agentId}.json`);
  writeFileAtomic(file, JSON.stringify({ mcpServers }, null, 2));
  return ["--mcp-config", file, "--strict-mcp-config"];
}

/** The servers an agent lists, or null if it has no list and so uses the harness's own. */
export function agentMcpServers(config: Config | undefined, agentId: string | undefined): Record<string, McpServerConfig> | null {
  const names = agentId ? config?.agents?.[agentId]?.mcp_servers : undefined;
  if (!names) return null;
  return Object.fromEntries(names.flatMap((name) => {
    const server = config!.mcp_servers?.[name];
    if (!server) logger.warn("Agent lists an MCP server that isn't in the settings", { agentId, name });
    return server ? [[name, server]] : [];
  }));
}

/** Connect to a server and list its tools. Throws with a readable reason. */
export async function testMcpServer(server: McpServerConfig, env: Record<string, string> = {}, timeoutMs = 20_000): Promise<string[]> {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const client = new Client({ name: "turboclaw", version: "1.0.0" });
  let stderr = "";
  let transport;

  if (server.url) {
    const requestInit = { headers: server.headers };
    if (server.type === "sse") {
      const { SSEClientTransport } = await import("@modelcontextprotocol/sdk/client/sse.js");
      transport = new SSEClientTransport(new URL(server.url), { requestInit });
    } else {
      const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
      transport = new StreamableHTTPClientTransport(new URL(server.url), { requestInit });
    }
  } else {
    const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    transport = new StdioClientTransport({
      command: server.command!,
      args: server.args,
      env: { ...(process.env as Record<string, string>), ...env, ...server.env },
      stderr: "pipe",
    });
    transport.stderr?.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer after ${timeoutMs / 1000} seconds`)), timeoutMs);
  });
  try {
    return await Promise.race([
      (async () => {
        await client.connect(transport as any);
        return (await client.listTools()).tools.map((t) => t.name);
      })(),
      timeout,
    ]);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (/ENOENT|not found in \$PATH/i.test(reason)) throw new Error(`The command ${server.command} isn’t installed`);
    if (/\b40[13]\b|unauthori[sz]ed/i.test(reason)) throw new Error("It refused the sign-in. Check its key");
    const lines = stripVTControlCharacters(stderr).split("\n").map((l) => l.trim()).filter(Boolean);
    // The line that says what happened, which often has a stack trace after it
    const last = lines.find((l) => /^(\w*error|fatal)\b.*:/i.test(l)) ?? lines.at(-1);
    throw new Error(last && /closed/i.test(reason) ? `It stopped straight away: ${last}` : reason);
  } finally {
    clearTimeout(timer);
    await client.close().catch(() => {});
  }
}
