/**
 * The dashboard's web server: its pages, and the API they use.
 *
 * There is no login. It listens on this machine only unless told otherwise,
 * and whoever can open it can do anything TurboClaw can.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import type { Config } from "../config";
import type { Bots } from "../channels/bots";
import type { McpStatuses } from "../agents/executor";
import type { OtherHarness } from "../agents/harness";
import type { Goals } from "../lib/goals";
import type { PlanUsage } from "../lib/limits";
import type { Memories } from "../lib/memory";
import type { History } from "../lib/history";
import { isInside } from "../lib/files";
import { createLogger } from "../lib/logger";
import { Api, UserError } from "./api";

const logger = createLogger("dashboard");

/** The address the pages are built for. */
export const BASE = "/agents";
const BUILD_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../dashboard/build");

/** Stopping, starting and restarting TurboClaw. */
export interface PowerControls {
  startedAt: number;
  paused: () => boolean;
  restarting: () => boolean;
  /** Stop agents, bots and jobs, and stay stopped until start, even after a reboot. */
  stop: () => Promise<void>;
  start: () => Promise<void>;
  restart: () => void;
}

/** The programs, besides Claude Code, that run agents. */
export interface HarnessControls {
  /** Install one in the background if it's missing. */
  prepare: (harness: OtherHarness) => { ready: boolean; error?: string };
  models: (harness: OtherHarness, providerName: string, provider: Config["providers"][string] | undefined) => Promise<string[]>;
}

export interface DashboardOptions {
  baseDir: string;
  configPath: string;
  tasksDir: string;
  queueDir: string;
  /** The settings TurboClaw is running with. */
  config: () => Config;
  history: History;
  goals: Goals;
  memories: Memories;
  plans: PlanUsage;
  bots: Bots;
  /** Apply settings that were just saved. */
  reload: () => Promise<void>;
  power: PowerControls;
  harnesses: HarnessControls;
  buildDir?: string;
}

export interface Dashboard {
  port: number;
  stop: () => void;
  recordMcp: (agentId: string, servers: McpStatuses) => void;
}

const HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export function startDashboard(options: DashboardOptions): Dashboard {
  const settings = options.config().dashboard!;
  const buildDir = options.buildDir ?? BUILD_DIR;
  const api = new Api(options);

  const server = Bun.serve({
    hostname: settings.host,
    port: settings.port,
    maxRequestBodySize: 5 * 1024 * 1024,
    // Testing an MCP server or a check can take a while
    idleTimeout: 60,
    async fetch(request) {
      const response = await handle(request);
      for (const [name, value] of Object.entries(HEADERS)) response.headers.set(name, value);
      return response;
    },
  });
  logger.info("Dashboard running", { url: `http://${settings.host}:${server.port}${BASE}` });
  if (!fs.existsSync(path.join(buildDir, "200.html"))) {
    logger.warn("The dashboard's pages aren't built. Run: cd dashboard && bun install && bun run build");
  }

  /**
   * A web page elsewhere can point its own domain at this machine's address and
   * then call the API as if it were ours, so only known names are answered.
   */
  function isKnownHost(request: Request): boolean {
    const name = (request.headers.get("host") ?? "").replace(/:\d+$/, "").toLowerCase();
    const known = ["localhost", "127.0.0.1", "[::1]", ...(options.config().dashboard?.allowed_hosts ?? [])];
    return known.includes(name);
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (!isKnownHost(request)) return new Response("This address isn’t in the dashboard’s allowed_hosts setting.\n", { status: 403 });
    if (url.pathname === "/") return new Response(null, { status: 302, headers: { Location: BASE } });
    if (url.pathname !== BASE && !url.pathname.startsWith(`${BASE}/`)) return new Response("Not found\n", { status: 404 });

    const rest = url.pathname.slice(BASE.length + 1);
    if (rest !== "api" && !rest.startsWith("api/")) return page(request, rest);

    // Another site can't add this header without asking first, and it is never allowed to
    if (request.method !== "GET" && request.headers.get("x-turboclaw") !== "1") {
      return Response.json({ error: "Missing header" }, { status: 403 });
    }
    try {
      const parts = rest.slice(4).split("/").map(decodeURIComponent);
      const body = request.method === "GET" || request.method === "DELETE" ? {} : await request.json();
      const result = await api.handle(request.method, parts, url.searchParams, body);
      return Response.json(result ?? {}, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!(error instanceof UserError)) logger.warn("Dashboard request failed", { path: rest, error: message });
      return Response.json({ error: message }, { status: error instanceof UserError ? error.status : 500 });
    }
  }

  function page(request: Request, rest: string): Response {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Not allowed\n", { status: 405 });
    let file = "";
    try {
      file = path.join(buildDir, decodeURIComponent(rest));
    } catch {
      return new Response("Bad address\n", { status: 400 });
    }
    if (rest && isInside(buildDir, file) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      // Files under _app/immutable have a new name whenever they change
      const cache = rest.startsWith("_app/immutable/") ? "public, max-age=31536000, immutable" : "no-cache";
      return new Response(Bun.file(file), { headers: { "Cache-Control": cache } });
    }
    if (rest.startsWith("_app/")) return new Response("Not found\n", { status: 404 });
    // Every other address is a page, which the app itself works out
    const shell = path.join(buildDir, "200.html");
    if (!fs.existsSync(shell)) {
      return new Response("The dashboard’s pages aren’t built yet. Run: cd dashboard && bun install && bun run build\n", { status: 503 });
    }
    return new Response(Bun.file(shell), { headers: { "Cache-Control": "no-cache" } });
  }

  return { port: server.port!, stop: () => void server.stop(true), recordMcp: (agentId, servers) => api.recordMcp(agentId, servers) };
}
