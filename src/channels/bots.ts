/**
 * Keeps one Telegram bot running for each agent that has a token, starting and
 * stopping them as the settings change.
 */

import { resolveTranscriptionConfig, type Config, type ResolvedTranscriptionConfig } from "../config";
import { createLogger } from "../lib/logger";
import { startTelegramBot, startTelegramSender } from "./telegram";

const logger = createLogger("bots");
const RETRY_MS = 60_000;

interface Running {
  bot: any;
  /** The settings it was started with. A change means a restart. */
  settings: string;
  stopSender: () => void;
}

export interface BotStatus {
  username?: string;
  error?: string;
}

/** A short reason a bot isn't working, without the token some errors include. */
function explain(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/401|unauthori[sz]ed|404: Not Found/i.test(text)) return "Telegram doesn’t accept its token";
  if (/409|conflict/i.test(text)) return "Something else is using this bot’s token";
  if (/network|fetch|ENOTFOUND|ECONN/i.test(text)) return "Can’t reach Telegram";
  return text.replace(/\d+:[\w-]{20,}/g, "<token>");
}

export class Bots {
  private queue: Promise<unknown> = Promise.resolve();
  private running = new Map<string, Running>();
  private failed = new Map<string, { settings: string; at: number }>();
  readonly status = new Map<string, BotStatus>();

  get size(): number {
    return this.running.size;
  }

  get(agentId: string): any {
    return this.running.get(agentId)?.bot;
  }

  /**
   * Match the running bots to the settings, or stop them all if there are none
   * to match. Bots that failed are tried again every minute.
   *
   * Runs one at a time, or the same bot could be started twice, and asks for the
   * settings only when its turn comes, so the last change always wins.
   */
  sync(settings: () => Config | null): Promise<void> {
    const run = this.queue.then(() => {
      const config = settings();
      return config ? this.match(config) : this.stopRunning();
    });
    this.queue = run.catch(() => {});
    return run;
  }

  stopAll(): Promise<void> {
    return this.sync(() => null);
  }

  private async match(config: Config): Promise<void> {
    const transcription = this.transcription(config);
    const wanted = new Map<string, { token: string; settings: string }>();
    for (const [agentId, agent] of Object.entries(config.agents)) {
      const token = agent.telegram?.bot_token;
      if (token) wanted.set(agentId, { token, settings: JSON.stringify([token, transcription, config.allowed_users]) });
    }

    for (const [agentId, { settings }] of [...this.running]) {
      if (wanted.get(agentId)?.settings !== settings) await this.stop(agentId);
    }
    for (const agentId of [...this.status.keys()]) {
      if (!wanted.has(agentId)) {
        this.status.delete(agentId);
        this.failed.delete(agentId);
      }
    }
    for (const [agentId, { token, settings }] of wanted) {
      if (this.running.has(agentId)) continue;
      const failure = this.failed.get(agentId);
      if (failure?.settings === settings && Date.now() - failure.at < RETRY_MS) continue;
      await this.start(agentId, token, settings, transcription, config.allowed_users);
    }
  }

  private async stopRunning(): Promise<void> {
    await Promise.all([...this.running.keys()].map((id) => this.stop(id)));
  }

  private transcription(config: Config): ResolvedTranscriptionConfig | undefined {
    if (!config.transcription) return undefined;
    try {
      return resolveTranscriptionConfig(config.transcription, config.providers);
    } catch (error) {
      logger.warn("Failed to resolve transcription config", { error });
      return undefined;
    }
  }

  private async start(agentId: string, token: string, settings: string, transcription: ResolvedTranscriptionConfig | undefined, allowedUsers?: number[]) {
    const fail = (error: unknown) => {
      this.failed.set(agentId, { settings, at: Date.now() });
      this.status.set(agentId, { error: explain(error) });
      logger.error("Telegram bot isn't running", { agentId, error: explain(error) });
    };
    let bot: any;
    let lost: { error: unknown } | undefined;
    try {
      bot = await startTelegramBot(token, agentId, transcription, allowedUsers, {
        onStart: (username) => this.status.set(agentId, { username }),
        // It started, then lost its connection for good: forget it, so sync starts it again
        onStop: (error) => {
          lost = { error };
          const current = this.running.get(agentId);
          if (!current || current.bot !== bot) return;
          current.stopSender();
          this.running.delete(agentId);
          fail(error);
        },
      });
      const stopSender = await startTelegramSender(bot, 1, token);
      if (lost) {
        stopSender();
        throw lost.error;
      }
      this.running.set(agentId, { bot, settings, stopSender });
      this.failed.delete(agentId);
      if (!this.status.get(agentId)?.username) this.status.set(agentId, {});
      logger.info("Started Telegram bot for agent", { agentId });
    } catch (error) {
      fail(error);
    }
  }

  /**
   * bot.stop() ends long polling; without it the open connection keeps the
   * process alive after shutdown.
   */
  private async stop(agentId: string): Promise<void> {
    const entry = this.running.get(agentId);
    if (!entry) return;
    this.running.delete(agentId);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      entry.stopSender();
      await Promise.race([
        entry.bot.stop(),
        new Promise((resolve) => { timeout = setTimeout(resolve, 5000); }),
      ]);
    } catch (error) {
      logger.warn("Error stopping bot", error);
    } finally {
      clearTimeout(timeout);
    }
  }
}
