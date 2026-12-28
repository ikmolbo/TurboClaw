/**
 * What TurboClaw's SQLite files (goals.db and memory.db) have in common: opening
 * and upgrading them, sharing them between programs, and copying them safely.
 */

import { Database } from "bun:sqlite";
import fs from "fs";
import path from "path";

type Value = string | number | null;

/** Something the agent or person can put right. Its message is shown to them. */
export class StoreError extends Error {}

export const asDate = (day: string) => new Date(`${day}T12:00:00Z`);
export const addDays = (day: string, n: number) => new Date(asDate(day).getTime() + n * 86_400_000).toISOString().slice(0, 10);
/** "Mon 28 Dec" */
export const shortDay = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(asDate(day)).replace(",", "");

export abstract class Store {
  private open?: Database;

  /**
   * The file is only made when something is first saved. `versions` is what each
   * version of it added, in order: never change one, add another.
   */
  constructor(protected file: string, private versions: string[], private timezone: () => string, protected now: () => Date) {}

  /** Null until something has been saved, so that asking doesn't create the file. */
  protected get db(): Database | null {
    if (!this.open && fs.existsSync(this.file)) this.open = this.connect();
    return this.open ?? null;
  }

  private connect(): Database {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const db = new Database(this.file, { create: true, strict: true });
    // Several agents and the daemon use it at once: wait for each other, and never block reading
    db.run("PRAGMA busy_timeout = 5000");
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA foreign_keys = ON");
    fs.chmodSync(this.file, 0o600);
    db.transaction(() => {
      const { user_version } = db.query("PRAGMA user_version").get() as { user_version: number };
      if (user_version > this.versions.length) throw new StoreError(`${path.basename(this.file)} was saved by a newer version of TurboClaw. Update it first.`);
      for (const sql of this.versions.slice(user_version)) db.run(sql);
      if (user_version < this.versions.length) db.run(`PRAGMA user_version = ${this.versions.length}`);
    }).immediate();
    return db;
  }

  close(): void {
    this.open?.close();
    this.open = undefined;
  }

  today(): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: this.timezone(), dateStyle: "short" }).format(this.now());
  }

  protected all<T>(sql: string, ...values: Value[]): T[] {
    return (this.db?.query(sql).all(...values) ?? []) as T[];
  }

  /** Everything in one change is saved, or none of it. */
  protected change<T>(work: (db: Database) => T): T {
    this.open ??= this.connect();
    const db = this.open;
    return db.transaction(() => work(db)).immediate();
  }

  /** A copy for each of the last few days, which is also safe to back up: copying the live file might not be. */
  backUp(keep = 7): void {
    if (!this.db) return;
    const dir = path.join(path.dirname(this.file), "state", `${path.basename(this.file, ".db")}-backup`);
    const copy = path.join(dir, `${this.today()}.db`);
    if (fs.existsSync(copy)) return;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.rmSync(`${copy}.tmp`, { force: true });
    this.db.query("VACUUM INTO ?").run(`${copy}.tmp`);
    fs.chmodSync(`${copy}.tmp`, 0o600);
    fs.renameSync(`${copy}.tmp`, copy);
    const copies = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const old of copies.slice(0, -keep)) fs.rmSync(path.join(dir, old));
  }
}
