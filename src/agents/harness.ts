/**
 * The harness is the program that runs an agent's model and gives it its tools:
 * Claude Code for Claude, Codex for OpenAI's models, OpenCode for the others.
 */

import fs from "fs";
import os from "os";
import path from "path";
import type { Config } from "../config";
import { createLogger } from "../lib/logger";

const logger = createLogger("harness");

export type Harness = "claude" | "codex" | "opencode";
/** The ones TurboClaw installs itself, when they're missing. */
export type OtherHarness = Exclude<Harness, "claude">;

/** With the versions codex.ts and opencode.ts were tested with. */
const HARNESSES: Record<OtherHarness, { title: string; package: string }> = {
  codex: { title: "Codex", package: "@openai/codex@0.180.0" },
  opencode: { title: "OpenCode", package: "opencode-ai@1.19.6" },
};
const INSTALL_TIMEOUT_MS = 10 * 60_000;
/** How long to leave it, after one couldn't be installed, before trying again unasked. */
const RETRY_MS = 5 * 60_000;

export const harnessTitle = (harness: OtherHarness) => HARNESSES[harness].title;
export const installCommand = (harness: OtherHarness) => `bun add -g ${HARNESSES[harness].package}`;

type Provider = Config["providers"][string];

/** Which harness a provider's models run in. Its own `harness` setting wins. */
export function harnessFor(providerName: string, provider: Provider | undefined): Harness {
  if (provider?.harness) return provider.harness;
  const url = provider?.base_url ?? "";
  // Other companies' services that speak Anthropic's language have it in their address
  if (providerName === "anthropic" || /anthropic/i.test(url)) return "claude";
  if (providerName === "openai" || /^https:\/\/([a-z]+\.)?api\.openai\.com(\/|$)/i.test(url)) return "codex";
  return "opencode";
}

export function agentHarness(config: Config | undefined, agentId: string | undefined): Harness {
  const agent = agentId ? config?.agents?.[agentId] : undefined;
  return agent ? harnessFor(agent.provider, config!.providers?.[agent.provider]) : "claude";
}

const bunFolder = () => process.env.BUN_INSTALL || path.join(os.homedir(), ".bun");

/** Where a harness is, if it's installed. */
export function findHarness(harness: OtherHarness): string | undefined {
  return Bun.which(harness, { PATH: process.env.PATH ?? "" })
    ?? [path.join(bunFolder(), "bin"), path.join(os.homedir(), ".local", "bin")].map((dir) => path.join(dir, harness)).find((p) => fs.existsSync(p));
}

async function install(harness: OtherHarness, bun: string): Promise<string> {
  const { title, package: name } = HARNESSES[harness];
  logger.info(`Installing ${title}`, { command: installCommand(harness) });
  // Not in an agent's folder, whose bunfig.toml could change what is installed
  const proc = Bun.spawn([bun, "add", "-g", name], {
    cwd: os.homedir(), env: { ...process.env, BUN_INSTALL: bunFolder() },
    stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: INSTALL_TIMEOUT_MS, killSignal: "SIGKILL",
  });
  const [said, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  const program = findHarness(harness);
  if (code === 0 && program) {
    logger.info(`Installed ${title}`, { program });
    return program;
  }
  const reason = proc.signalCode ? "it took too long" : said.match(/^error: (.+)$/m)?.[1] ?? `code ${code}`;
  throw new Error(`${title} could not be installed (${reason}). To try it yourself, run: ${installCommand(harness)}`);
}

const installing = new Map<OtherHarness, Promise<string>>();
const failures = new Map<OtherHarness, { message: string; at: number }>();
/** They go one at a time, because all of Bun's global packages share a folder. */
let lastInstall: Promise<unknown> = Promise.resolve();

/** Where a harness is, installing it first if it's missing. Everyone who needs it meanwhile waits for the same installation. */
export async function ensureHarness(harness: OtherHarness, bun = process.execPath): Promise<string> {
  const current = installing.get(harness);
  if (current) return current;
  const found = findHarness(harness);
  if (found) return found;
  failures.delete(harness);
  const started = lastInstall.then(() => install(harness, bun)).catch((error) => {
    failures.set(harness, { message: (error as Error).message, at: Date.now() });
    throw error;
  }).finally(() => installing.delete(harness));
  lastInstall = started.catch(() => {});
  installing.set(harness, started);
  return started;
}

/** Install a harness in the background, if it's missing. Says why if it recently couldn't be. */
export function prepareHarness(harness: OtherHarness, bun?: string): { ready: boolean; error?: string } {
  if (!installing.has(harness) && findHarness(harness)) return { ready: true };
  const failure = failures.get(harness);
  if (failure && Date.now() - failure.at < RETRY_MS) return { ready: false, error: failure.message };
  ensureHarness(harness, bun).catch((error) => logger.error(`${harnessTitle(harness)} could not be installed`, error));
  return { ready: false };
}
