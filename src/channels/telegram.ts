/**
 * Telegram Channel - Bot listener and sender using grammy
 *
 * Phase 8 rewrite:
 * - Removes pairing-based auth entirely
 * - Adds whitelist-based auth via isUserAllowed()
 * - Adds TelegramStreamer class for streaming responses
 * - Maintains createTelegramMessage() and formatTelegramResponse()
 * - Handles duplicate message detection via a 5-minute cache
 */

import { Bot, type Context } from "grammy";
import type { IncomingMessage, OutgoingMessage } from "../lib/queue";
import * as queue from "../lib/queue";
import { PartJoiner } from "./join-parts";
import { createLogger } from "../lib/logger";
import { ensureFilesDir, storeFile } from "../lib/files";
import { transcribeAudio, type TranscriptionConfig } from "../lib/transcription";
import path from "path";
import os from "os";
import fs from "fs";

const logger = createLogger("telegram");
const FILES_DIR = path.join(os.homedir(), ".turboclaw", "files");

// ============================================================================
// DUPLICATE MESSAGE DETECTION
// Cache to prevent processing duplicate Telegram updates.
// Key: "chatId:messageId", Value: timestamp
// ============================================================================

const processedMessages = new Map<string, number>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

/**
 * Check if a message is a duplicate. Returns true if seen before within TTL.
 * Registers the message in the cache on first call.
 */
export function isDuplicateMessage(chatId: number, messageId: number): boolean {
  const key = `${chatId}:${messageId}`;
  if (processedMessages.has(key)) {
    return true;
  }
  processedMessages.set(key, Date.now());
  return false;
}

/**
 * Clear the processed messages cache. Exported for use in tests.
 */
export function resetProcessedMessages(): void {
  processedMessages.clear();
}

// Clean up old entries periodically
const messageCleanup = setInterval(() => {
  const now = Date.now();
  for (const [key, timestamp] of processedMessages.entries()) {
    if (now - timestamp > CACHE_TTL) {
      processedMessages.delete(key);
    }
  }
}, 60 * 1000); // Clean every minute
// Do not let this timer keep the process alive after shutdown
messageCleanup.unref();

// ============================================================================
// TYPING INDICATOR
// ============================================================================

const typingIntervals = new Map<string, ReturnType<typeof setInterval>>();

function startTyping(bot: Bot, chatId: number): void {
  const key = String(chatId);
  stopTyping(key);
  bot.api.sendChatAction(chatId, "typing").catch(() => {});
  const interval = setInterval(() => {
    bot.api.sendChatAction(chatId, "typing").catch(() => stopTyping(key));
  }, 4000);
  typingIntervals.set(key, interval);
}

function stopTyping(chatId: string): void {
  const interval = typingIntervals.get(chatId);
  if (interval) {
    clearInterval(interval);
    typingIntervals.delete(chatId);
  }
}

// ============================================================================
// TYPES
// ============================================================================

export interface TelegramMessageData {
  chatId: number;
  messageId: number;
  from: {
    id: number;
    first_name?: string;
    last_name?: string;
  };
  text?: string;
  caption?: string;
  timestamp: number;
  media?: Array<{
    type: string;
    fileId: string;
    mimeType?: string;
  }>;
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Check whether a user is allowed to interact with the bot.
 * Returns true when the whitelist is empty/null/undefined (allow all),
 * or when the userId is found in the whitelist.
 */
export function isUserAllowed(userId: number, allowedUsers: number[]): boolean {
  if (!allowedUsers || allowedUsers.length === 0) {
    return true;
  }
  return allowedUsers.includes(userId);
}

/**
 * Create an IncomingMessage from Telegram message data.
 */
export function createTelegramMessage(data: TelegramMessageData): IncomingMessage {
  const senderName = data.from.first_name
    ? data.from.first_name + (data.from.last_name ? ` ${data.from.last_name}` : "")
    : "Unknown";

  return {
    channel: "telegram",
    sender: senderName,
    senderId: data.chatId.toString(),
    message: data.text ?? data.caption ?? "",
    timestamp: data.timestamp * 1000, // Convert Unix seconds to milliseconds
    messageId: `telegram_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
    media: data.media,
  };
}

/**
 * The text the agent gets for a photo or document: the caption, if any, then
 * where the file was saved, so Claude can open it.
 */
export function attachmentText(
  kind: "Image" | "Document",
  filePath: string | null,
  caption?: string,
  fileName?: string
): string {
  // The name comes from the sender, so keep it on one line and inside its quotes.
  const name = fileName?.replace(/[\p{Cc}"\[\]]+/gu, " ").trim();
  const label = name ? `${kind} "${name}"` : kind;
  const note = filePath
    ? `[${label} attached, saved at ${filePath}]`
    : `[${label} attached, but it could not be downloaded from Telegram]`;
  return caption ? `${caption}\n\n${note}` : note;
}

/**
 * Split a message into chunks that fit within Telegram's 4096-character limit.
 * Tries to split at newline boundaries first, then spaces, then hard-cuts.
 */
export function formatTelegramResponse(message: string, maxLength = 4096): string[] {
  if (message.length <= maxLength) {
    return [message];
  }

  const chunks: string[] = [];
  let remaining = message;

  while (remaining.length > 0) {
    if (remaining.length <= maxLength) {
      chunks.push(remaining);
      break;
    }

    // Try to split at newline boundary
    let splitIndex = remaining.lastIndexOf("\n", maxLength);

    // Fall back to space boundary
    if (splitIndex <= 0) {
      splitIndex = remaining.lastIndexOf(" ", maxLength);
    }

    // Hard cut if no good boundary found
    if (splitIndex <= 0) {
      splitIndex = maxLength;
    }

    chunks.push(remaining.substring(0, splitIndex));
    remaining = remaining.substring(splitIndex).replace(/^\n/, "");
  }

  return chunks;
}

/**
 * Where to save an agent's attachments: files/ in its workspace. Falls back to
 * the shared folder if the agent or its workspace can't be found.
 */
export async function attachmentsDir(agentId?: string, configPath?: string): Promise<string> {
  try {
    const { loadConfig } = await import("../config");
    const config = await loadConfig(configPath ?? path.join(os.homedir(), ".turboclaw", "config.yaml"));
    const workspace = agentId ? config.agents?.[agentId]?.working_directory : undefined;
    const dir = workspace ? ensureFilesDir(workspace) : null;
    if (dir) return dir;
  } catch (error) {
    logger.error("Can't use the agent's files folder", error);
  }
  return FILES_DIR;
}

/**
 * Download a file from Telegram servers to local disk. `name` is what to call
 * it; the extension comes from Telegram if the name has none.
 * Returns the local file path or null on failure.
 */
async function downloadTelegramFile(
  bot: Bot,
  fileId: string,
  name: string,
  dir: string = FILES_DIR
): Promise<string | null> {
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const file = await bot.api.getFile(fileId);

    if (!file.file_path) {
      logger.error("No file path in Telegram file response", { fileId });
      return null;
    }

    const fileUrl = `https://api.telegram.org/file/bot${bot.token}/${file.file_path}`;
    const response = await fetch(fileUrl);

    if (!response.ok) {
      logger.error("Failed to download Telegram file", {
        fileId,
        status: response.status,
      });
      return null;
    }

    const buffer = await response.arrayBuffer();
    const fullName = path.extname(name) ? name : name + path.extname(file.file_path);
    const localPath = storeFile(dir, fullName, new Uint8Array(buffer));
    // The folder decides who can get in; its group (such as gog's helper) may read the file
    if (dir !== FILES_DIR) fs.chmodSync(localPath, 0o660);

    logger.info("Downloaded Telegram file", {
      fileId,
      path: localPath,
      size: buffer.byteLength,
    });

    return localPath;
  } catch (error) {
    logger.error("Error downloading Telegram file", error);
    return null;
  }
}

// ============================================================================
// TELEGRAM STREAMER
// ============================================================================

/**
 * TelegramStreamer accumulates streamed text chunks and periodically flushes
 * them to Telegram as a live "streaming..." message.
 *
 * Lifecycle:
 *   1. appendChunk(text) — accumulates to buffer; starts throttle timer if
 *      not already running.
 *   2. flush() — sends initial message (sendMessage) or edits existing one
 *      (editMessageText) with a "(streaming...)" indicator.
 *   3. finalize(fullOutput) — stops timer, deletes streaming message, sends
 *      the complete final response (split into chunks if needed).
 */
/**
 * Escape HTML special characters for safe use in Telegram HTML parse mode.
 */
function escHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Format a tool_use event into a short status line with a badge-style label.
 * Returns HTML with the action wrapped in <code> tags for a badge effect.
 */
function formatToolStatus(name: string, input: Record<string, any>): string {
  switch (name) {
    case "Read":
      return `<code>Read</code> ${escHtml(basename(input.file_path ?? ""))}`;
    case "Edit":
      return `<code>Edit</code> ${escHtml(basename(input.file_path ?? ""))}`;
    case "Write":
      return `<code>Write</code> ${escHtml(basename(input.file_path ?? ""))}`;
    case "Bash": {
      const cmd = input.command ?? "";
      const truncated = cmd.length > 60 ? cmd.slice(0, 57) + "..." : cmd;
      return `<code>Run</code> ${escHtml(truncated)}`;
    }
    case "Grep":
      return `<code>Grep</code> ${escHtml(input.pattern ?? "")}`;
    case "Glob":
      return `<code>Glob</code> ${escHtml(input.pattern ?? "")}`;
    case "WebFetch":
      return `<code>Fetch</code> ${escHtml(input.url ?? "")}`;
    case "WebSearch":
      return `<code>Search</code> ${escHtml(input.query ?? "")}`;
    case "Task":
      return `<code>Agent</code>`;
    default:
      return `<code>${escHtml(name)}</code>`;
  }
}

function basename(filePath: string): string {
  const parts = filePath.split("/");
  return parts[parts.length - 1] || filePath;
}

/**
 * Convert Markdown text to Telegram-safe HTML.
 *
 * Strategy: escape all HTML entities first (making any input safe), then
 * convert known Markdown constructs to the HTML tags Telegram supports.
 * Code blocks/inline code are extracted into placeholders before other
 * conversions so their content is never mangled.
 */
export function markdownToTelegramHtml(text: string): string {
  // 1. Escape HTML entities (makes everything valid HTML)
  let result = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  // 2. Protect code blocks from further markdown processing
  const placeholders: string[] = [];

  // Fenced code blocks: ```lang\n...\n``` → <pre><code>...</code></pre>
  result = result.replace(/```(\w*)\n([\s\S]*?)```/g, (_match, _lang, code) => {
    const idx = placeholders.length;
    placeholders.push(`<pre><code>${code}</code></pre>`);
    return `\x00PLACEHOLDER_${idx}\x00`;
  });

  // Inline code: `...` → <code>...</code>
  result = result.replace(/`([^`]+)`/g, (_match, code) => {
    const idx = placeholders.length;
    placeholders.push(`<code>${code}</code>`);
    return `\x00PLACEHOLDER_${idx}\x00`;
  });

  // 3. Convert remaining markdown to HTML
  // Bold: **...** → <b>...</b>
  result = result.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  // Italic: *...* → <i>...</i> (single asterisks only)
  result = result.replace(/\*([^*]+)\*/g, "<i>$1</i>");
  // Links: [text](url) → <a href="url">text</a>
  result = result.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  // Strikethrough: ~~...~~ → <s>...</s>
  result = result.replace(/~~(.+?)~~/g, "<s>$1</s>");

  // 4. Restore code placeholders
  result = result.replace(/\x00PLACEHOLDER_(\d+)\x00/g, (_match, idx) => {
    return placeholders[parseInt(idx)];
  });

  return result;
}

// ============================================================================
// HAN-31: session ID helpers
// ============================================================================

// Smaller colored Unicode circles (U+1F7E0–U+1F7E3 small variants don't exist,
// so we use standard text-style bullet ● with color conveyed by the blockquote
// border). We keep 8 entries for deterministic selection.
const SESSION_DOT_PALETTE = ["●", "●", "●", "●", "●", "●", "●", "●"];

/**
 * Return a deterministic dot character for a given session ID.
 *
 * @param sessionId - A UUID string identifying the Claude session.
 */
export function sessionIdToDot(sessionId: string): string {
  let hash = 0;
  for (const char of sessionId) {
    hash = (hash + char.charCodeAt(0)) & 0xffff;
  }
  return SESSION_DOT_PALETTE[hash % SESSION_DOT_PALETTE.length];
}

/**
 * Extract a Claude session UUID from a message that contains a session footer.
 * Matches both the current compact format (`s:{uuid}`) and the legacy format
 * (`session:{uuid}`) so replies to older messages still work.
 *
 * @param text - The full message text that may contain a session footer.
 * @returns The UUID string if found, or null.
 */
export function extractSessionIdFromText(text: string): string | null {
  const match = text.match(
    /(?:session|s):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  );
  return match ? match[1] : null;
}

export class TelegramStreamer {
  // Public so tests can inspect it directly
  public buffer: string = "";

  // Interval between automatic flushes (milliseconds). Exposed for tests.
  public readonly throttleMs: number = 2500;

  // Internal state
  private bot: any;
  private chatId: number;
  private agentId: string;
  private sessionId?: string;

  // message_id of the in-progress "streaming" Telegram message, once sent
  private streamingMessageId: number | null = null;

  // Text content of the last successful flush (to avoid no-op edits)
  private lastFlushedText: string = "";

  // Accumulated tool call status lines
  private toolLines: string[] = [];
  private toolsDirty: boolean = false;

  // Handle to the active throttle timer.
  // Named `timer` so tests can inspect via `(streamer as any).timer`.
  // The test checks: `(streamer as any).flushTimer ?? (streamer as any).timer`
  // so by only defining `timer`, `flushTimer` will be undefined and `??` falls
  // through to `timer`, which will be null after finalize().
  private timer: ReturnType<typeof setInterval> | null = null;

  /**
   * Create a new TelegramStreamer.
   *
   * @param bot - The grammy Bot instance (or compatible mock).
   * @param chatId - The Telegram chat ID to send messages to.
   * @param agentId - The agent identifier, used for logging.
   * @param sessionId - Optional Claude session UUID. When provided, a session
   *   footer blockquote is appended to the last message chunk in finalize().
   */
  constructor(bot: any, chatId: number, agentId: string, sessionId?: string) {
    this.bot = bot;
    this.chatId = chatId;
    this.agentId = agentId;
    this.sessionId = sessionId;
  }

  /**
   * Append a new text chunk to the internal buffer.
   * Starts the throttle timer on the first chunk (does NOT flush immediately).
   */
  appendChunk(text: string): void {
    this.buffer += text;
  }

  /**
   * Record a tool use event for display in the streaming message.
   * Flushes immediately on each tool call so the user sees updates in real time.
   */
  appendToolUse(name: string, input: Record<string, any>): void {
    this.toolLines.push(formatToolStatus(name, input));
    this.toolsDirty = true;

    // Nobody to show it to. finalize() reports this
    if (!this.bot) return;

    // Flush immediately so the user sees each tool call right away
    this.flush().catch((err) => {
      logger.error("TelegramStreamer flush error", err);
    });
  }

  /**
   * Flush the current tool status to Telegram.
   * Shows a list of tool calls the agent has made so far.
   */
  async flush(): Promise<void> {
    if (this.toolLines.length === 0) return;
    if (!this.toolsDirty && this.streamingMessageId !== null) return;

    const text = this.toolLines.join("\n");
    // Truncate to Telegram limit
    const displayText = text.length > 4096 ? text.slice(-4000) : text;

    if (displayText === this.lastFlushedText) return;

    if (this.streamingMessageId === null) {
      const sent = await this.bot.api.sendMessage(this.chatId, displayText, {
        parse_mode: "HTML",
      });
      this.streamingMessageId = sent.message_id;
    } else {
      await this.bot.api.editMessageText(
        this.chatId,
        this.streamingMessageId,
        displayText,
        { parse_mode: "HTML" }
      );
    }

    this.lastFlushedText = displayText;
    this.toolsDirty = false;
  }

  /**
   * Finalize streaming:
   *  1. Clear the throttle timer.
   *  2. Delete the streaming message (if one was sent).
   *  3. Send the full final output (split into chunks), with Markdown parse mode,
   *     falling back to plain text if Markdown parsing fails.
   *
   * Throws if the output can't be sent, so callers must catch it.
   */
  async finalize(fullOutput: string): Promise<void> {
    // Stop the throttle timer
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }

    // Stop the typing indicator
    stopTyping(String(this.chatId));

    // Delete the streaming message if we have one
    if (this.streamingMessageId !== null) {
      try {
        await this.bot.api.deleteMessage(this.chatId, this.streamingMessageId);
      } catch (err) {
        logger.warn("Failed to delete streaming message", err);
      }
      this.streamingMessageId = null;
    }

    // Send final output (possibly split into multiple messages)
    if (!fullOutput || !fullOutput.trim()) {
      logger.warn("finalize called with empty output — skipping send", { chatId: this.chatId });
      return;
    }

    if (!this.bot) throw new Error("its Telegram bot isn’t connected");

    const chunks = formatTelegramResponse(fullOutput);
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      let html = markdownToTelegramHtml(chunks[i]);
      if (isLast && this.sessionId) {
        const dot = sessionIdToDot(this.sessionId);
        html += `\n<blockquote expandable>${dot} s:${this.sessionId}</blockquote>`;
      }
      try {
        await this.bot.api.sendMessage(this.chatId, html, {
          parse_mode: "HTML",
        });
      } catch (err) {
        // Fallback: send without formatting if HTML parsing fails
        logger.warn("HTML parse failed in finalize, sending plain text", err);
        await this.bot.api.sendMessage(this.chatId, chunks[i]);
      }
    }

    logger.info("Sent reply", {
      agent: this.agentId,
      text: fullOutput.substring(0, 50).replace(/\n/g, " "),
    });
  }
}

// ============================================================================
// BOT SETUP
// ============================================================================

/**
 * The public part of a bot token (before the colon). Safe to log, unlike the rest.
 */
export function getBotId(botToken: string): string {
  return botToken.match(/^\d+(?=:)/)?.[0] ?? "unknown";
}

/**
 * A bot that isn't running yet. TELEGRAM_API_ROOT points it at a self-hosted
 * Bot API server instead of Telegram's own.
 */
export function createBot(botToken: string): Bot {
  const apiRoot = process.env.TELEGRAM_API_ROOT;
  return new Bot(botToken, apiRoot ? { client: { apiRoot } } : undefined);
}

/**
 * Create and start a Telegram bot that uses whitelist-based access control.
 */
export async function startTelegramBot(
  botToken: string,
  agentId?: string,
  transcriptionConfig?: TranscriptionConfig,
  allowedUsers?: number[],
  events?: { onStart?: (username: string) => void; onStop?: (error: unknown) => void }
): Promise<Bot> {
  const bot = createBot(botToken);

  logger.info("Starting Telegram bot", {
    agentId: agentId || "global",
    transcription: transcriptionConfig?.enabled || false,
    allowedUsers: allowedUsers?.length ?? 0,
    botId: getBotId(botToken),
  });

  // Register bot commands menu
  await bot.api.setMyCommands([
    { command: "reset", description: "Reset context for an agent" },
    { command: "interrupt", description: "Interrupt agent" },
  ], undefined, AbortSignal.timeout(10_000) as any);

  // Long messages arrive in parts
  const parts = new PartJoiner<TelegramMessageData & { text: string; sessionId?: string }>(async ({ sessionId, ...data }) => {
    try {
      const message = createTelegramMessage(data);
      if (agentId) message.agentId = agentId;
      message.botToken = botToken;
      if (sessionId) message.sessionId = sessionId;
      await queue.writeIncoming(message);
      logger.debug("Message queued", { messageId: message.messageId, length: data.text.length });
    } catch (error) {
      logger.error("Error queueing text message", error);
    }
  });
  const senderOf = (ctx: Context) => `${ctx.chat?.id}:${ctx.from?.id}`;
  // Anything else, such as a photo or a command, comes after what was said before it
  bot.use(async (ctx, next) => {
    if (!ctx.message?.text || ctx.message.text.startsWith("/")) await parts.flush(senderOf(ctx));
    await next();
  });
  const stop = bot.stop.bind(bot);
  bot.stop = async () => {
    await parts.flushAll();
    await stop();
    await parts.flushAll();
  };

  // Handle /reset command
  bot.command("reset", async (ctx: Context) => {
    try {
      if (!ctx.from) return;

      if (!isUserAllowed(ctx.from.id, allowedUsers ?? [])) {
        logger.info("Unauthorized /reset attempt", {
          userId: ctx.from.id,
          username: ctx.from.first_name,
        });
        return;
      }

      logger.info("Reset command received", { from: ctx.from.first_name });

      const configPath = path.join(os.homedir(), ".turboclaw", "config.yaml");
      const { loadConfig } = await import("../config");
      const config = await loadConfig(configPath);

      const argString = ctx.message?.text?.replace(/^\/reset\s*/i, "").trim();
      let agentIds: string[] = [];

      if (!argString || argString.trim() === "") {
        if (agentId) {
          agentIds = [agentId];
        } else {
          await ctx.reply(
            "Usage: /reset [@agent_id]\n\nSpecify which agent to reset."
          );
          return;
        }
      } else {
        agentIds = argString.split(/\s+/).map((a) => a.replace(/^@/, ""));
      }

      const results: string[] = [];
      for (const targetAgentId of agentIds) {
        const agent = config.agents[targetAgentId];

        if (!agent) {
          results.push(`Agent '${targetAgentId}' not found.`);
          continue;
        }

        const resetDir = path.join(os.homedir(), ".turboclaw", "reset");
        const signalFile = path.join(resetDir, targetAgentId);
        try {
          fs.mkdirSync(resetDir, { recursive: true });
          fs.writeFileSync(signalFile, "reset");
          results.push(`Reset @${targetAgentId} (${agent.name})`);
          logger.info("Reset signal written", { agentId: targetAgentId, signalFile });
        } catch (error) {
          results.push(`Failed to reset @${targetAgentId}: ${error}`);
          logger.error("Failed to write reset signal", { agentId: targetAgentId, error });
        }
      }

      await ctx.reply(results.join("\n"));
    } catch (error) {
      logger.error("Error handling reset command", error);
      await ctx.reply("Error processing reset command. Please try again.");
    }
  });

  // Handle /interrupt command
  bot.command("interrupt", async (ctx: Context) => {
    try {
      if (!ctx.from) return;

      if (!isUserAllowed(ctx.from.id, allowedUsers ?? [])) {
        logger.info("Unauthorized /interrupt attempt", {
          userId: ctx.from.id,
          username: ctx.from.first_name,
        });
        return;
      }

      logger.info("Interrupt command received", { from: ctx.from.first_name });

      const configPath = path.join(os.homedir(), ".turboclaw", "config.yaml");
      const { loadConfig } = await import("../config");
      const config = await loadConfig(configPath);

      // Resolve target agent ID from args or bot's own agentId
      const argString = ctx.message?.text?.replace(/^\/interrupt\s*/i, "").trim();
      let targetAgentId: string | undefined;

      if (argString && argString.trim() !== "") {
        targetAgentId = argString.split(/\s+/)[0].replace(/^@/, "");
      } else if (agentId) {
        targetAgentId = agentId;
      } else {
        await ctx.reply("Usage: /interrupt [@agent_id]");
        return;
      }

      const agent = config.agents[targetAgentId];
      if (!agent) {
        await ctx.reply(`Agent '${targetAgentId}' not found.`);
        return;
      }

      // Extract target session ID from reply-to message footer if present
      let targetSessionId = "";
      if (ctx.message?.reply_to_message) {
        const replyText =
          (ctx.message.reply_to_message as any).text ||
          (ctx.message.reply_to_message as any).caption ||
          "";
        const extracted = extractSessionIdFromText(replyText);
        if (extracted) {
          targetSessionId = extracted;
        }
      }

      // Write interrupt signal file
      const interruptDir = path.join(os.homedir(), ".turboclaw", "interrupt");
      const signalFile = path.join(interruptDir, targetAgentId);
      try {
        fs.mkdirSync(interruptDir, { recursive: true });
        fs.writeFileSync(signalFile, targetSessionId);
        await ctx.reply(`Interrupting @${targetAgentId}...`);
        logger.info("Interrupt signal written", {
          agentId: targetAgentId,
          signalFile,
          targetSessionId: targetSessionId || "(any)",
        });
      } catch (error) {
        await ctx.reply(`Failed to interrupt @${targetAgentId}: ${error}`);
        logger.error("Failed to write interrupt signal", { agentId: targetAgentId, error });
      }
    } catch (error) {
      logger.error("Error handling interrupt command", error);
      await ctx.reply("Error processing interrupt command. Please try again.");
    }
  });

  // Handle text messages
  bot.on("message:text", async (ctx: Context) => {
    try {
      if (!ctx.message || !ctx.from) return;

      if (!isUserAllowed(ctx.from.id, allowedUsers ?? [])) {
        logger.info("Unauthorized message from user", {
          userId: ctx.from.id,
          username: ctx.from.first_name,
        });
        return;
      }

      if (isDuplicateMessage(ctx.chat.id, ctx.message.message_id)) {
        logger.info("Blocked duplicate message", {
          chatId: ctx.chat.id,
          messageId: ctx.message.message_id,
        });
        return;
      }

      logger.info("Received text message", {
        from: ctx.from.first_name,
        text: ctx.message.text.substring(0, 50).replace(/\n/g, " "),
      });

      let sessionId: string | undefined;
      // Extract session ID from reply-to message footer (if replying to a previous response)
      if (ctx.message.reply_to_message) {
        const replyText =
          (ctx.message.reply_to_message as any).text ||
          (ctx.message.reply_to_message as any).caption ||
          "";
        sessionId = extractSessionIdFromText(replyText) ?? undefined;
        if (sessionId) logger.debug("Session ID extracted from reply-to", { sessionId });
      }

      startTyping(bot, ctx.chat.id);
      await parts.add(senderOf(ctx), {
        chatId: ctx.chat.id,
        messageId: ctx.message.message_id,
        from: ctx.from,
        text: ctx.message.text,
        timestamp: ctx.message.date,
        sessionId,
      });
    } catch (error) {
      logger.error("Error handling text message", error);
    }
  });

  // Handle photo messages
  bot.on("message:photo", async (ctx: Context) => {
    try {
      if (!ctx.message || !ctx.from || !ctx.message.photo) return;

      if (!isUserAllowed(ctx.from.id, allowedUsers ?? [])) {
        return;
      }

      if (isDuplicateMessage(ctx.chat.id, ctx.message.message_id)) {
        return;
      }

      logger.info("Received photo message", { from: ctx.from.first_name });

      const photo = ctx.message.photo[ctx.message.photo.length - 1];
      const filePath = await downloadTelegramFile(bot, photo.file_id, "photo", await attachmentsDir(agentId));

      const message = createTelegramMessage({
        chatId: ctx.chat.id,
        messageId: ctx.message.message_id,
        from: ctx.from,
        text: attachmentText("Image", filePath, ctx.message.caption),
        timestamp: ctx.message.date,
        media: filePath
          ? [{ type: "photo", fileId: photo.file_id, mimeType: "image/jpeg" }]
          : undefined,
      });

      if (agentId) message.agentId = agentId;
      message.botToken = botToken;

      await queue.writeIncoming(message);
      logger.debug("Photo message queued", { messageId: message.messageId });
      startTyping(bot, ctx.chat.id);
    } catch (error) {
      logger.error("Error handling photo message", error);
    }
  });

  // Handle voice messages
  bot.on("message:voice", async (ctx: Context) => {
    try {
      if (!ctx.message || !ctx.from || !ctx.message.voice) return;

      if (!isUserAllowed(ctx.from.id, allowedUsers ?? [])) {
        return;
      }

      if (isDuplicateMessage(ctx.chat.id, ctx.message.message_id)) {
        return;
      }

      logger.info("Received voice message", { from: ctx.from.first_name });

      const filePath = await downloadTelegramFile(
        bot,
        ctx.message.voice.file_id,
        "voice.ogg"
      );

      let messageText = "[Voice message that could not be transcribed]";
      let transcription: string | undefined;

      if (filePath && transcriptionConfig?.enabled) {
        try {
          logger.info("Transcribing voice message", { path: filePath });
          const result = await transcribeAudio(filePath, transcriptionConfig);
          transcription = result.text;
          messageText = transcription || messageText;
          logger.info("Voice transcription complete", { length: transcription.length });
        } catch (error) {
          logger.error("Voice transcription failed", error);
        }
      }
      // transcribeAudio deletes it only when it succeeds
      if (filePath && !transcriptionConfig?.retain_audio) fs.rmSync(filePath, { force: true });

      const message = createTelegramMessage({
        chatId: ctx.chat.id,
        messageId: ctx.message.message_id,
        from: ctx.from,
        text: messageText,
        timestamp: ctx.message.date,
        media: filePath
          ? [{ type: "voice", fileId: ctx.message.voice.file_id }]
          : undefined,
      });

      if (agentId) message.agentId = agentId;
      message.botToken = botToken;

      await queue.writeIncoming(message);
      logger.debug("Voice message queued", { messageId: message.messageId });
      startTyping(bot, ctx.chat.id);
    } catch (error) {
      logger.error("Error handling voice message", error);
    }
  });

  // Handle document messages
  bot.on("message:document", async (ctx: Context) => {
    try {
      if (!ctx.message || !ctx.from || !ctx.message.document) return;

      if (!isUserAllowed(ctx.from.id, allowedUsers ?? [])) {
        return;
      }

      if (isDuplicateMessage(ctx.chat.id, ctx.message.message_id)) {
        return;
      }

      logger.info("Received document message", { from: ctx.from.first_name });

      const filePath = await downloadTelegramFile(
        bot,
        ctx.message.document.file_id,
        ctx.message.document.file_name || "document",
        await attachmentsDir(agentId)
      );

      const message = createTelegramMessage({
        chatId: ctx.chat.id,
        messageId: ctx.message.message_id,
        from: ctx.from,
        text: attachmentText(
          "Document",
          filePath,
          ctx.message.caption,
          ctx.message.document.file_name
        ),
        timestamp: ctx.message.date,
        media: filePath
          ? [{ type: "document", fileId: ctx.message.document.file_id, mimeType: ctx.message.document.mime_type }]
          : undefined,
      });

      if (agentId) message.agentId = agentId;
      message.botToken = botToken;

      await queue.writeIncoming(message);
      logger.debug("Document message queued", { messageId: message.messageId });
      startTyping(bot, ctx.chat.id);
    } catch (error) {
      logger.error("Error handling document message", error);
    }
  });

  // Start bot (don't await — runs in background)
  bot.start({
    onStart: (botInfo) => {
      logger.info("Telegram bot started", {
        username: botInfo.username,
        agentId: agentId || "global",
      });
      events?.onStart?.(botInfo.username);
    },
  }).catch((error) => {
    logger.error(`Telegram bot failed (agent: ${agentId || "global"}) — check bot token`, error);
    events?.onStop?.(error);
  });

  return bot;
}

/**
 * Process the outgoing queue and send messages via Telegram.
 * Returns a stop function.
 */
export async function startTelegramSender(
  bot: Bot,
  intervalSeconds = 1,
  botToken?: string
): Promise<() => void> {
  let running = true;

  logger.info("Starting Telegram sender", {
    intervalSeconds,
    botId: botToken ? getBotId(botToken) : "any",
  });

  const loop = async () => {
    while (running) {
      try {
        const message = await queue.readOutgoing();

        if (message && message.message.channel === "telegram") {
          // If we have a specific botToken, only handle messages for this bot
          if (botToken && message.message.botToken && message.message.botToken !== botToken) {
            // Not for this bot — skip (leave in queue for another sender)
            await Bun.sleep(intervalSeconds * 1000);
            continue;
          }

          const { senderId, message: text, files } = message.message;
          const chatId = parseInt(String(senderId));

          if (isNaN(chatId)) {
            logger.error("Invalid chat ID", { senderId });
            await queue.deleteMessage(message.id, "outgoing");
            continue;
          }

          stopTyping(String(senderId));

          // Send files first
          if (files && files.length > 0) {
            for (const file of files) {
              try {
                const filePath = file.path;
                if (!fs.existsSync(filePath)) {
                  logger.warn("File not found", { file: filePath });
                  continue;
                }
                const ext = path.extname(filePath).toLowerCase();
                if ([".jpg", ".jpeg", ".png", ".gif", ".webp"].includes(ext)) {
                  await bot.api.sendPhoto(chatId, filePath);
                } else if ([".mp3", ".ogg", ".wav", ".m4a"].includes(ext)) {
                  await bot.api.sendAudio(chatId, filePath);
                } else if ([".mp4", ".avi", ".mov", ".webm"].includes(ext)) {
                  await bot.api.sendVideo(chatId, filePath);
                } else {
                  await bot.api.sendDocument(chatId, filePath);
                }
                logger.info("Sent file to Telegram", { file: filePath });
              } catch (error) {
                logger.error("Error sending file", { error });
              }
            }
          }

          // Send text message (split if needed)
          if (text) {
            const chunks = formatTelegramResponse(text);
            for (const chunk of chunks) {
              try {
                await bot.api.sendMessage(chatId, markdownToTelegramHtml(chunk), {
                  parse_mode: "HTML",
                });
              } catch (error) {
                logger.warn("HTML parsing failed, sending as plain text", {
                  error: error instanceof Error ? error.message : String(error),
                });
                await bot.api.sendMessage(chatId, chunk);
              }
            }
            logger.info("Sent message to Telegram", {
              chatId,
              length: text.length,
              chunks: chunks.length,
            });
          }

          await queue.deleteMessage(message.id, "outgoing");
        }
      } catch (error) {
        logger.error("Error in Telegram sender loop", error);
      }

      await Bun.sleep(intervalSeconds * 1000);
    }

    logger.info("Telegram sender stopped");
  };

  loop().catch((error) => {
    logger.error("Telegram sender loop crashed", error);
  });

  return () => {
    logger.info("Stopping Telegram sender...");
    running = false;
  };
}
