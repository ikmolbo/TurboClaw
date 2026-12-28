import { z } from "zod";
import * as yaml from "yaml";
import { readFileSync } from "fs";
import { extname, join } from "path";
import * as os from "os";

// Model shorthand mapping
export const MODEL_SHORTHANDS: Record<string, string> = {
  opus: "claude-opus-5-6",
  sonnet: "claude-sonnet-5-6",
  haiku: "claude-haiku-5-5",
};

/**
 * Expand ~ at the start of a path to the home directory
 */
export function expandPath(path: string): string {
  if (path === "~") {
    return os.homedir();
  }
  if (path.startsWith("~/")) {
    return join(os.homedir(), path.slice(2));
  }
  return path;
}

/**
 * Replace the home directory prefix with ~ for portable, readable config storage
 */
export function unexpandPath(path: string): string {
  const home = os.homedir();
  if (path === home) return "~";
  if (path.startsWith(home + "/")) return "~/" + path.slice(home.length + 1);
  return path;
}

/**
 * Expand model shorthand to full model ID
 * Case-insensitive matching for opus, sonnet, haiku
 */
export function expandModelShorthand(model: string): string {
  const lowercased = model.toLowerCase();
  return MODEL_SHORTHANDS[lowercased] ?? model;
}

// Zod Schema for Configuration
const McpServerSchema = z
  .object({
    about: z.string().optional(),
    /** Program to run, for a server that runs on this machine. */
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    /** Web address, for a remote server. */
    url: z.string().optional(),
    type: z.enum(["http", "sse"]).optional(),
    headers: z.record(z.string(), z.string()).optional(),
  })
  .refine((s) => Boolean(s.command) !== Boolean(s.url), {
    message: "needs either a command or a url",
  });

export type McpServerConfig = z.infer<typeof McpServerSchema>;

function isTimezone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const ConfigSchema = z
  .object({
    workspace: z.object({
      path: z.string(),
    }),
    allowed_users: z.array(z.number()).optional(),
    env: z
      .record(z.string(), z.string())
      .optional()
      .transform((val) => val ?? {}),
    skill_directories: z
      .array(z.string())
      .optional()
      .transform((val) => val ?? []),
    providers: z
      .record(
        z.string(),
        z.object({
          api_key: z.string().optional(),
          base_url: z.string().optional(),
          /** The program that runs its models. Worked out from the provider when missing. */
          harness: z.enum(["claude", "codex", "opencode"]).optional(),
        })
      )
      .nullable()
      .optional()
      .transform((val) => val ?? {}),
    agents: z
      .record(
        z.string(),
        z.object({
          name: z.string(),
          about: z.string().optional(),
          provider: z.string(),
          model: z.string(),
          working_directory: z.string(),
          /** Other folders the agent works with, such as code repos, and what each is for. */
          /** Carries on by itself when others have to wait, because a plan or the day's limit is nearly used up. */
          important: z.boolean().optional(),
          extra_folders: z.array(z.object({ path: z.string(), about: z.string().optional() })).optional(),
          heartbeat: z
            .object({
              interval: z.union([z.number(), z.literal(false)]),
              active_hours: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/).optional(),
              telegram_chat_id: z.number().optional(),
            })
            .optional(),
          memory_mode: z.enum(["shared", "isolated"]).optional(),
          /** Names from mcp_servers. When set, the agent gets these and no others. */
          mcp_servers: z.array(z.string()).optional(),
          telegram: z
            .object({
              bot_token: z.string(),
            })
            .optional(),
        })
      )
      .nullable()
      .optional()
      .transform((val) => val ?? {}),
    /** MCP servers agents can be given. Each agent lists the ones it uses. */
    mcp_servers: z
      .record(z.string(), McpServerSchema)
      .nullable()
      .optional()
      .transform((val) => val ?? {}),
    /** Model picked for new agents in the dashboard. */
    default_model: z.string().optional(),
    /** Time zone for job schedules. */
    timezone: z.string().refine(isTimezone, { message: "is not a known time zone" }).default("UTC"),
    /** What agents may use. See src/lib/limits.ts, which has the defaults. */
    limits: z
      .object({
        session_cost: z.number().positive(),
        session_minutes: z.number().positive(),
        agent_daily_cost: z.number().positive(),
        daily_cost: z.number().positive(),
        agent_daily_sessions: z.number().int().positive(),
        goal_daily_wakes: z.number().int().positive(),
        plan_percent: z.number().positive().max(100),
      })
      .partial()
      .strict()
      .optional(),
    /** How long activity is kept. */
    history_days: z.number().int().min(1).default(90),
    dashboard: z
      .object({
        enabled: z.boolean().default(false),
        port: z.number().int().min(1).max(65535).default(4280),
        host: z.string().default("127.0.0.1"),
        /** Web addresses the dashboard may be opened at, besides localhost. */
        allowed_hosts: z.array(z.string()).default([]),
      })
      .optional(),
    transcription: z
      .object({
        enabled: z.boolean(),
        provider: z.string(),
        model: z.string(),
        retain_audio: z.boolean(),
      })
      .optional(),
  });

export type Config = z.infer<typeof ConfigSchema>;

export interface ResolvedTranscriptionConfig {
  enabled: boolean;
  base_url: string;
  api_key: string;
  model: string;
  retain_audio: boolean;
}

/**
 * Resolve transcription config by looking up provider credentials from the providers map.
 * @throws Error if provider not found in providers map
 */
export function resolveTranscriptionConfig(
  transcription: { enabled: boolean; provider: string; model: string; retain_audio: boolean },
  providers: Record<string, { api_key?: string; base_url?: string }>
): ResolvedTranscriptionConfig {
  const providerConfig = providers[transcription.provider];
  if (!providerConfig) {
    throw new Error(`Transcription provider '${transcription.provider}' not found in providers config`);
  }
  return {
    enabled: transcription.enabled,
    base_url: providerConfig.base_url ?? "",
    api_key: providerConfig.api_key ?? "",
    model: transcription.model,
    retain_audio: transcription.retain_audio,
  };
}

/**
 * Load configuration from YAML or JSON file
 * @param configPath Path to config file
 * @returns Validated configuration object with paths expanded
 * @throws Error if file doesn't exist, is invalid YAML/JSON, or fails schema validation
 */
export async function loadConfig(configPath: string): Promise<Config> {
  // Read file content
  let content: string;
  try {
    content = readFileSync(configPath, "utf-8");
  } catch (error) {
    throw new Error(`Failed to read config file: ${configPath}`);
  }

  return parseConfig(content, extname(configPath));
}

/**
 * Parse and check the text of a config file, without reading it from disk.
 */
export function parseConfig(content: string, ext = ".yaml"): Config {
  let rawConfig: unknown;

  try {
    if (ext === ".yaml" || ext === ".yml") {
      rawConfig = yaml.parse(content);
    } else if (ext === ".json") {
      rawConfig = JSON.parse(content);
    } else {
      throw new Error(`Unsupported config file format: ${ext}. Use .yaml or .json`);
    }
  } catch (error) {
    if (error instanceof Error) {
      throw new Error(`Failed to parse config file: ${error.message}`);
    }
    throw error;
  }

  // Validate against schema
  const result = ConfigSchema.safeParse(rawConfig);

  if (!result.success) {
    const errors = result.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${errors}`);
  }

  const config = result.data;

  // Expand paths and model shorthands
  config.workspace.path = expandPath(config.workspace.path);
  config.skill_directories = config.skill_directories.map(expandPath);

  for (const agentId of Object.keys(config.agents)) {
    const agent = config.agents[agentId];
    agent.working_directory = expandPath(agent.working_directory);
    for (const folder of agent.extra_folders ?? []) folder.path = expandPath(folder.path);
    agent.model = expandModelShorthand(agent.model);
  }

  return config;
}
