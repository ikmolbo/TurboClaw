/** Which models a provider's agents can choose from, for the dashboard. */

import type { Config } from "../config";
import type { OtherHarness } from "./harness";

type Provider = Config["providers"][string];

const TIMEOUT_MS = 40_000;
/** Providers list everything they have, but an agent needs one that writes. */
const NOT_FOR_AGENTS = /whisper|transcri|tts|speech|orpheus|embed|rerank|moderation|guard|dall-e|image|ocr/i;

/** From the provider itself, which OpenAI and everyone who copies it answers at /models. */
async function askProvider(provider: Provider): Promise<string[]> {
  const response = await fetch(`${provider.base_url!.replace(/\/+$/, "")}/models`, {
    headers: provider.api_key ? { authorization: `Bearer ${provider.api_key}` } : {},
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`It answered with ${response.status}`);
  const { data } = (await response.json()) as { data?: { id: string }[] };
  return (data ?? []).map((m) => m.id).sort();
}

/** From OpenCode, which knows many providers' addresses and models. */
async function askOpenCode(program: string, name: string, provider: Provider | undefined): Promise<string[]> {
  const settings = { enabled_providers: [name], provider: { [name]: { options: provider?.api_key ? { apiKey: "{env:TURBOCLAW_PROVIDER_KEY}" } : {} } } };
  const proc = Bun.spawn([program, "models", name], {
    env: { ...process.env, TURBOCLAW_PROVIDER_KEY: provider?.api_key, OPENCODE_CONFIG_CONTENT: JSON.stringify(settings) },
    stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: TIMEOUT_MS,
  });
  const [said, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) throw new Error(`OpenCode doesn't know ${name}, or its key is wrong`);
  return said.split("\n").filter((line) => line.startsWith(`${name}/`)).map((line) => line.slice(name.length + 1).trim());
}

/** Best first, where the harness says which that is. */
export async function listModels(harness: OtherHarness, program: string, name: string, provider: Provider | undefined): Promise<string[]> {
  if (harness === "codex") return (await import("./codex")).codexModels(program);
  const models = await (provider?.base_url ? askProvider(provider) : askOpenCode(program, name, provider));
  return models.filter((m) => !NOT_FOR_AGENTS.test(m));
}
