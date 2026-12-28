/**
 * What agents remember between sessions: preferences, lessons, decisions and
 * notes. What changes, such as the progress of long work, belongs in a goal.
 *
 * A memory is short-term unless it's marked to last. Short-term ones go after a
 * month, and each week an agent is asked to look through its new ones, keep what
 * matters and put together what belongs together. Whatever goes can be brought
 * back for three months.
 */

import type { Database } from "bun:sqlite";
import os from "os";
import path from "path";
import { MEMORY_TAGS, type Memory, type MemoryTag } from "./memory-types";
import { Store, StoreError, addDays, shortDay } from "./store";

export * from "./memory-types";

/** How many days a short-term memory is kept, and how many a removed one can still be brought back. */
export const SHORT_TERM_DAYS = 30;
export const RESTORE_DAYS = 90;
/** How much an agent is given when a session starts, in characters. It can search the rest. */
const LASTING_LIMIT = 12_000;
const RECENT_LIMIT = 4_000;
const RECENT_DAYS = 7;

const VERSIONS = [`
  CREATE TABLE memories (
    id INTEGER PRIMARY KEY, agent TEXT NOT NULL, shared INTEGER NOT NULL DEFAULT 0, everyone INTEGER NOT NULL DEFAULT 0,
    tag TEXT NOT NULL, text TEXT NOT NULL, day TEXT NOT NULL, until TEXT,
    removed TEXT, why TEXT, replaced_by INTEGER REFERENCES memories(id) ON DELETE SET NULL,
    checked INTEGER NOT NULL DEFAULT 0 -- the agent has looked at it when tidying
  );
  CREATE TABLE imported (source TEXT PRIMARY KEY); -- so that a file's entries are only taken once, even if removed since
  CREATE TABLE given (session TEXT PRIMARY KEY, day TEXT NOT NULL);
  CREATE INDEX memories_by_agent ON memories(agent, removed);
  -- For searching: finds other forms of a word, and accented letters without the accent
  CREATE VIRTUAL TABLE words USING fts5(text, tag, agent, content='memories', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2');
  CREATE TRIGGER words_added AFTER INSERT ON memories BEGIN
    INSERT INTO words(rowid, text, tag, agent) VALUES (new.id, new.text, new.tag, new.agent);
  END;
  CREATE TRIGGER words_gone AFTER DELETE ON memories BEGIN
    INSERT INTO words(words, rowid, text, tag, agent) VALUES ('delete', old.id, old.text, old.tag, old.agent);
  END;
  CREATE TRIGGER words_changed AFTER UPDATE OF text, tag ON memories BEGIN
    INSERT INTO words(words, rowid, text, tag, agent) VALUES ('delete', old.id, old.text, old.tag, old.agent);
    INSERT INTO words(rowid, text, tag, agent) VALUES (new.id, new.text, new.tag, new.agent);
  END;
`];

const COLUMNS = "id, agent, shared, everyone, tag, text, day, until, removed, why, replaced_by";

export class MemoryError extends StoreError {}

/** Who is asking, and whether they use the shared memory. Null for a person, who sees everything. */
export type Reader = { agent: string; shared: boolean } | null;

export function memoryFile(baseDir = path.join(os.homedir(), ".turboclaw")): string {
  return path.join(baseDir, "memory.db");
}

export interface NewMemory {
  text: string;
  tag?: string;
  lasting?: boolean;
  shared?: boolean;
  everyone?: boolean;
  day?: string;
}

export class Memories extends Store {
  constructor(file: string, timezone: () => string = () => "UTC", now: () => Date = () => new Date()) {
    super(file, VERSIONS, timezone, now);
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  /** An agent with a memory of its own never sees anyone else's, and nobody sees its. */
  private visible(reader: Reader): { sql: string; values: string[] } {
    if (!reader) return { sql: "1", values: [] };
    return reader.shared ? { sql: "(agent = ? OR shared = 1)", values: [reader.agent] } : { sql: "(agent = ? AND shared = 0)", values: [reader.agent] };
  }

  /** The best matches first: those with all the words, or if there are none, with any of them. */
  search(reader: Reader, words: string, filter: Omit<NonNullable<Parameters<Memories["list"]>[1]>, "match"> = {}): Memory[] {
    // In quotes, nothing is taken for part of the search language. The star finds longer words too
    const parts = (words.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => `"${w}"*`);
    if (!parts.length) return [];
    const all = this.list(reader, { ...filter, match: parts.join(" AND ") });
    return all.length || filter.offset ? all : this.list(reader, { ...filter, match: parts.join(" OR ") });
  }

  /** Newest first. */
  list(reader: Reader, filter: { agent?: string; match?: string; tag?: string; kind?: "lasting" | "short"; removed?: boolean; since?: string; limit?: number; offset?: number } = {}): Memory[] {
    const { sql, values } = this.visible(reader);
    const where = [sql, filter.removed ? "removed IS NOT NULL" : "removed IS NULL"];
    const add = (condition: string, value: string) => {
      where.push(condition);
      values.push(value);
    };
    if (filter.agent) add("agent = ?", filter.agent);
    if (filter.tag) add("tag = ?", filter.tag);
    if (filter.since) add("day >= ?", filter.since);
    if (filter.kind) where.push(filter.kind === "lasting" ? "until IS NULL" : "until IS NOT NULL");
    const order = filter.match ? "found.score, day DESC" : filter.removed ? "removed DESC, id DESC" : "day DESC, id DESC";
    const from = filter.match ? "memories JOIN (SELECT rowid, bm25(words) AS score FROM words WHERE words MATCH ?) AS found ON found.rowid = id" : "memories";
    return this.all<Memory>(`SELECT ${COLUMNS} FROM ${from} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ? OFFSET ?`, ...(filter.match ? [filter.match] : []), ...values, filter.limit ?? 1000, filter.offset ?? 0);
  }

  get(reader: Reader, id: number): Memory {
    const { sql, values } = this.visible(reader);
    const [found] = this.all<Memory>(`SELECT ${COLUMNS} FROM memories WHERE id = ? AND ${sql}`, id, ...values);
    if (!found) throw new MemoryError(`There is no memory M${id}${reader ? " that you can use" : ""}.`);
    return found;
  }

  // ── Changing ──────────────────────────────────────────────────────────────

  private tag(tag: string | undefined): MemoryTag {
    if (!tag) return "note";
    if (!(MEMORY_TAGS as readonly string[]).includes(tag)) throw new MemoryError(`Use one of these types: ${MEMORY_TAGS.join(", ")}.`);
    return tag as MemoryTag;
  }

  private insert(db: Database, agent: string, input: NewMemory): number {
    const text = input.text.trim();
    if (!text) throw new MemoryError("Write what to remember.");
    const { id } = db.query("INSERT INTO memories (agent, shared, everyone, tag, text, day, until) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id")
      .get(agent, input.shared ? 1 : 0, input.shared && input.everyone ? 1 : 0, this.tag(input.tag), text, input.day ?? this.today(), input.lasting ? null : addDays(this.today(), SHORT_TERM_DAYS)) as { id: number };
    return id;
  }

  add(agent: string, input: NewMemory): Memory {
    // Word for word what it already knows: agents often note the same thing twice
    const [same] = this.all<Memory>(`SELECT ${COLUMNS} FROM memories WHERE agent = ? AND shared = ? AND removed IS NULL AND text = ?`, agent, input.shared ? 1 : 0, input.text.trim());
    if (same) return input.lasting && same.until ? this.edit(null, same.id, { lasting: true }) : same;
    return this.get(null, this.change((db) => this.insert(db, agent, input)));
  }

  edit(reader: Reader, id: number, input: { text?: string; tag?: string; lasting?: boolean; everyone?: boolean }): Memory {
    const memory = this.get(reader, id);
    if (memory.removed) throw new MemoryError(`M${id} has been removed. Bring it back first.`);
    const text = input.text === undefined ? memory.text : input.text.trim();
    if (!text) throw new MemoryError("Write what to remember, or remove it.");
    const until = input.lasting === undefined ? memory.until : input.lasting ? null : memory.until ?? addDays(this.today(), SHORT_TERM_DAYS);
    const everyone = input.everyone === undefined ? memory.everyone : input.everyone ? 1 : 0;
    if (everyone && !memory.shared) throw new MemoryError("Only a shared memory can be for everyone.");
    this.change((db) => db.query("UPDATE memories SET text = ?, tag = ?, until = ?, everyone = ? WHERE id = ?").run(text, input.tag === undefined ? memory.tag : this.tag(input.tag), until, everyone, id));
    return this.get(null, id);
  }

  remove(reader: Reader, ids: number[], why: string): void {
    for (const id of ids) this.get(reader, id);
    this.change((db) => {
      for (const id of ids) db.query("UPDATE memories SET removed = ?, why = ? WHERE id = ? AND removed IS NULL").run(this.today(), why.trim() || "No longer needed", id);
    });
  }

  restore(reader: Reader, id: number): Memory {
    const memory = this.get(reader, id);
    // One that ran out would only go again tomorrow
    const until = memory.until && memory.until <= addDays(this.today(), 1) ? addDays(this.today(), SHORT_TERM_DAYS) : memory.until;
    this.change((db) => db.query("UPDATE memories SET removed = NULL, why = NULL, replaced_by = NULL, until = ? WHERE id = ?").run(until, id));
    return this.get(null, id);
  }

  /** One lasting memory in place of several. */
  merge(reader: Reader, ids: number[], text: string, tag?: string): Memory {
    const from = [...new Set(ids)].map((id) => this.get(reader, id));
    if (from.length < 2) throw new MemoryError("Say which memories to put together, such as M1 M2.");
    if (from.some((m) => m.removed)) throw new MemoryError("One of those has been removed already.");
    if (new Set(from.map((m) => `${m.agent} ${m.shared}`)).size > 1) throw new MemoryError("Those belong to different agents, or not all of them are shared.");
    const id = this.change((db) => {
      const made = this.insert(db, from[0]!.agent, { text, tag: tag ?? from[0]!.tag, lasting: true, shared: from[0]!.shared === 1, everyone: from.some((m) => m.everyone), day: from.map((m) => m.day).sort().at(-1) });
      db.query("UPDATE memories SET checked = 1 WHERE id = ?").run(made);
      for (const m of from) db.query("UPDATE memories SET removed = ?, why = ?, replaced_by = ? WHERE id = ?").run(this.today(), `Put together as M${made}`, made, m.id);
      return made;
    });
    return this.get(null, id);
  }

  // ── What agents are given ─────────────────────────────────────────────────

  /** For the start of a session. Null if it has been given already, or there is nothing. */
  startFor(reader: NonNullable<Reader>, session: string): string | null {
    if (!this.db || this.all("SELECT 1 FROM given WHERE session = ?", session).length) return null;
    const start = this.start(reader);
    if (!start) return null;
    this.change((db) => {
      db.query("INSERT OR IGNORE INTO given VALUES (?, ?)").run(session, this.today());
      db.query("DELETE FROM given WHERE day < ?").run(addDays(this.today(), -365));
    });
    return start;
  }

  start(reader: NonNullable<Reader>): string | null {
    // Its own, and those for everyone. What other agents noted has to be looked for
    const mine = (m: Memory) => m.agent === reader.agent || m.everyone === 1;
    const lasting = this.list(reader, { kind: "lasting", limit: 100_000 }).filter(mine);
    const recent = this.list(reader, { kind: "short", since: addDays(this.today(), -RECENT_DAYS), limit: 10_000 }).filter(mine);
    if (!lasting.length && !recent.length) return null;

    const line = (m: Memory) => `- M${m.id} ${shortDay(m.day)} ${m.day.slice(0, 4)} [${m.tag}]${m.agent === reader.agent ? "" : ` (${m.agent})`} ${m.text.replace(/\s*\n\s*/g, " ")}`;
    const fit = (memories: Memory[], limit: number) => {
      const lines: string[] = [];
      let size = 0;
      for (const m of memories) {
        const text = line(m);
        if (size + text.length > limit) continue; // A shorter one may still fit
        size += text.length;
        lines.push(text);
      }
      return { lines, left: memories.length - lines.length };
    };
    // How someone wants things done matters every time, and the newest of the rest is likeliest to
    const rank = (m: Memory) => (m.everyone ? 0 : m.tag === "preference" || m.tag === "lesson" ? 1 : 2);
    const kept = fit([...lasting].sort((a, b) => rank(a) - rank(b)), LASTING_LIMIT);
    const lately = fit(recent, RECENT_LIMIT);

    const parts = ["What you remember, from TurboClaw's records. It was true when it was written, so check anything that may have changed. Some of it may be private: don't bring it up in front of other people."];
    if (kept.lines.length) parts.push(`Lasting:\n${kept.lines.join("\n")}`);
    if (lately.lines.length) parts.push(`The last ${RECENT_DAYS} days:\n${lately.lines.join("\n")}`);
    const more = kept.left + lately.left;
    parts.push(`${more ? `There are ${more} more, and older notes. ` : ""}To look for something: turboclaw memory search <words>. To remember something: turboclaw memory add "…" --type <${MEMORY_TAGS.join("|")}>, with --lasting if it will still matter in a month.`);
    return `<memory>\n${parts.join("\n\n")}\n</memory>`;
  }

  // ── Tidying ───────────────────────────────────────────────────────────────

  /** What an agent hasn't looked through yet. */
  toTidy(agent: string): Memory[] {
    return this.all<Memory>(`SELECT ${COLUMNS} FROM memories WHERE agent = ? AND removed IS NULL AND until IS NOT NULL AND checked = 0 ORDER BY day, id`, agent);
  }

  /** Whether it's worth asking an agent to tidy: a note or two can wait. */
  needsTidying(agent: string): boolean {
    const [size] = this.all<{ n: number }>("SELECT coalesce(sum(length(text)), 0) AS n FROM memories WHERE agent = ? AND removed IS NULL AND until IS NULL", agent);
    return this.toTidy(agent).length >= 3 || (this.toTidy(agent).length > 0 && (size?.n ?? 0) > LASTING_LIMIT);
  }

  /** It has looked through everything up to here. What it left alone goes when its time is up. */
  tidied(agent: string, upTo: number): void {
    this.change((db) => db.query("UPDATE memories SET checked = 1 WHERE agent = ? AND id <= ?").run(agent, upTo));
  }

  /** Remove what has run out, and forget what was removed long ago. */
  expire(): void {
    if (!this.db) return;
    const today = this.today();
    if (!this.all("SELECT 1 FROM memories WHERE (removed IS NULL AND until <= ?) OR removed < ? LIMIT 1", today, addDays(today, -RESTORE_DAYS)).length) return;
    this.change((db) => {
      db.query("UPDATE memories SET removed = ?, why = 'Short-term, and its time was up' WHERE removed IS NULL AND until <= ?").run(today, today);
      db.query("DELETE FROM memories WHERE removed < ?").run(addDays(today, -RESTORE_DAYS));
    });
  }

  // ── From files ────────────────────────────────────────────────────────────

  /** Add what isn't here yet. Each comes with a name for where it's from, which is only ever taken once. */
  importAll(agent: string, entries: (NewMemory & { source: string })[]): number {
    const known = new Set(this.all<{ source: string }>("SELECT source FROM imported").map((r) => r.source));
    const fresh = entries.filter((e) => !known.has(e.source) && e.text.trim());
    if (!fresh.length) return 0;
    return this.change((db) => {
      let added = 0;
      for (const { source, ...entry } of fresh) {
        if (!db.query("INSERT OR IGNORE INTO imported VALUES (?)").run(source).changes) continue;
        this.insert(db, agent, entry);
        added++;
      }
      return added;
    });
  }
}
