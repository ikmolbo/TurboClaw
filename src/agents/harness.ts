/**
 * The harness is the program that runs an agent's model and gives it its tools:
 * Codex for OpenAI's models, Claude Code for all the others.
 */

import fs from "fs";
import os from "os";
import path from "path";
import type { Config } from "../config";
import { createLogger } from "../lib/logger";

const logger = createLogger("harness");

export type Harness = "claude" | "codex";

/** Installed when missing. This is the version codex.ts was tested with. */
const CODEX_PACKAGE = "@openai/codex@0.180.0";
export const INSTALL_COMMAND = `bun add -g ${CODEX_PACKAGE}`;
const INSTALL_TIMEOUT_MS = 10 * 60_000;
/** How long to leave it, after it couldn't be installed, before trying again unasked. */
const RETRY_MS = 5 * 60_000;

type Provider = Config["providers"][string];

/** Which harness a provider's models run in. Its own `harness` setting wins. */
export function harnessFor(providerName: string, provider: Provider | undefined): Harness {
  if (provider?.harness) return provider.harness;
  const url = provider?.base_url ?? "";
  if (/^https:\/\/([a-z]+\.)?api\.openai\.com(\/|$)/i.test(url)) return "codex";
  // Under that name, another address is taken to be a stand-in for OpenAI, unless it says otherwise
  return providerName === "openai" && !/anthropic/i.test(url) ? "codex" : "claude";
}

export function agentHarness(config: Config | undefined, agentId: string | undefined): Harness {
  const agent = agentId ? config?.agents?.[agentId] : undefined;
  return agent ? harnessFor(agent.provider, config!.providers?.[agent.provider]) : "claude";
}

const bunFolder = () => process.env.BUN_INSTALL || path.join(os.homedir(), ".bun");

/** Where Codex is, if it's installed. */
export function findCodex(): string | undefined {
  return Bun.which("codex", { PATH: process.env.PATH ?? "" })
    ?? [path.join(bunFolder(), "bin"), path.join(os.homedir(), ".local", "bin")].map((dir) => path.join(dir, "codex")).find((p) => fs.existsSync(p));
}

async function install(bun: string): Promise<string> {
  logger.info("Installing Codex", { command: INSTALL_COMMAND });
  // Not in an agent's folder, whose bunfig.toml could change what is installed
  const proc = Bun.spawn([bun, "add", "-g", CODEX_PACKAGE], {
    cwd: os.homedir(), env: { ...process.env, BUN_INSTALL: bunFolder() },
    stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: INSTALL_TIMEOUT_MS, killSignal: "SIGKILL",
  });
  const [said, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  const program = findCodex();
  if (code === 0 && program) {
    logger.info("Installed Codex", { program });
    return program;
  }
  const reason = proc.signalCode ? "it took too long" : said.match(/^error: (.+)$/m)?.[1] ?? `code ${code}`;
  throw new Error(`Codex could not be installed (${reason}). To try it yourself, run: ${INSTALL_COMMAND}`);
}

let installing: Promise<string> | undefined;
let failure: { message: string; at: number } | undefined;

/** Where Codex is, installing it first if it's missing. Everyone who needs it meanwhile waits for the same installation. */
export async function ensureCodex(bun = process.execPath): Promise<string> {
  if (!installing) {
    const found = findCodex();
    if (found) return found;
    failure = undefined;
    installing = install(bun).catch((error) => {
      failure = { message: (error as Error).message, at: Date.now() };
      throw error;
    }).finally(() => { installing = undefined; });
  }
  return installing;
}

/** Install Codex in the background, if it's missing. Says why if it recently couldn't be. */
export function prepareCodex(bun?: string): { ready: boolean; error?: string } {
  if (!installing && findCodex()) return { ready: true };
  if (failure && Date.now() - failure.at < RETRY_MS) return { ready: false, error: failure.message };
  ensureCodex(bun).catch((error) => logger.error("Codex could not be installed", error));
  return { ready: false };
}
