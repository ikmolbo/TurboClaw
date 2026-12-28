/**
 * Telegram cuts a long message into several, of at most 4,096 characters each.
 * This puts them back together, so an agent never acts on half of what was said.
 */

/** Telegram cuts at a space or a new line when it can, so a part may be a good deal shorter than the most it allows. */
const LONG = 3000;
const WAIT_MS = 3000;

export class PartJoiner<T extends { text: string }> {
  private held = new Map<string, { message: T; timer: ReturnType<typeof setTimeout> }>();

  constructor(private send: (message: T) => Promise<void>, private waitMs = WAIT_MS) {}

  /** Send this on, along with the parts before it, unless it's long enough that more may follow. */
  async add(from: string, message: T): Promise<void> {
    const before = this.held.get(from);
    if (before) clearTimeout(before.timer);
    // It keeps the first part's details, such as which message it replies to
    const joined = before ? { ...before.message, text: `${before.message.text}\n${message.text}` } : message;
    const timer = setTimeout(() => void this.flush(from), this.waitMs);
    this.held.set(from, { message: joined, timer });
    if (message.text.length < LONG) await this.flush(from);
  }

  /** Stop waiting, because something else came or the bot is stopping. */
  async flush(from: string): Promise<void> {
    const held = this.held.get(from);
    if (!held) return;
    clearTimeout(held.timer);
    this.held.delete(from);
    await this.send(held.message);
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.held.keys()].map((from) => this.flush(from)));
  }
}
