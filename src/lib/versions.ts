/**
 * Previous versions: every change made in the dashboard is recorded here first,
 * so it can be undone.
 *
 * Each change is a folder in ~/.turboclaw/versions holding what was there
 * before, plus a manifest describing it. Nothing else reads these files.
 */

import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { hashText, lstatOrNull } from "./files";

interface Item {
  path: string;
  kind: "missing" | "file" | "link" | "dir";
  /** Where a link pointed. */
  target?: string;
  /** What was at the path just after the change, to spot later edits. */
  after?: string;
}

interface Manifest {
  id: string;
  label: string;
  at: number;
  items: Item[];
}

export interface Change {
  id: string;
  label: string;
  at: number;
}

const MAX_CHANGES = 300;

/** A job file records when it last ran, which isn't an edit. */
function withoutRunTime(content: Buffer, filePath: string): string | Buffer {
  if (!/\.ya?ml$/.test(filePath)) return content;
  return content.toString("utf-8").replace(/^lastRun:.*\n?/m, "");
}

/** Describes what is at a path, so two moments can be compared. */
function fingerprint(p: string): string {
  const stat = lstatOrNull(p);
  if (!stat) return "missing";
  if (stat.isSymbolicLink()) return `link:${fs.readlinkSync(p)}`;
  if (stat.isDirectory()) {
    const parts = fs.readdirSync(p).sort().map((name) => `${name}=${fingerprint(path.join(p, name))}`);
    return `dir:${hashText(parts.join("\n"))}`;
  }
  return `file:${hashText(withoutRunTime(fs.readFileSync(p), p))}`;
}

function move(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    // Different disk: copy, then remove the original
    fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    fs.rmSync(from, { recursive: true });
  }
}

export class Versions {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private dir: string, private keepDays: () => number = () => 90) {}

  /**
   * Make a change that can be undone.
   *
   * `edits` are the paths the change will write to; they are copied first.
   * `removes` are paths to delete; they are moved aside, so even a large
   * folder is quick to delete and to bring back.
   *
   * Changes run one at a time. If one fails part way, everything is put back.
   */
  async change<T>(
    label: string,
    paths: { edits?: string[]; removes?: string[] },
    apply: () => T | Promise<T>
  ): Promise<{ result: T; undo: string }> {
    return this.alone(async () => {
      const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
      const folder = path.join(this.dir, id);
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });

      const items: Item[] = [];
      try {
        for (const p of new Set(paths.edits ?? [])) items.push(this.save(p, path.join(folder, String(items.length)), false));
        for (const p of new Set(paths.removes ?? [])) items.push(this.save(p, path.join(folder, String(items.length)), true));
        const result = await apply();
        for (const item of items) item.after = fingerprint(item.path);
        const manifest: Manifest = { id, label, at: Date.now(), items };
        fs.writeFileSync(path.join(folder, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
        this.trim();
        return { result, undo: id };
      } catch (error) {
        items.forEach((item, i) => this.restore(item, path.join(folder, String(i))));
        fs.rmSync(folder, { recursive: true, force: true });
        throw error;
      }
    });
  }

  /** Put everything back as it was before a change. */
  async undo(id: string): Promise<Change> {
    return this.alone(async () => {
      const manifest = this.read(id);
      if (!manifest) throw new Error("That change is too old to undo.");
      const moved = manifest.items.find((item) => fingerprint(item.path) !== item.after);
      if (moved) {
        throw new Error(`${path.basename(moved.path)} has changed again since, so this can’t be undone without losing the newer change.`);
      }
      const folder = path.join(this.dir, id);
      manifest.items.forEach((item, i) => this.restore(item, path.join(folder, String(i))));
      fs.rmSync(folder, { recursive: true, force: true });
      return { id, label: manifest.label, at: manifest.at };
    });
  }

  /** Changes that can be undone, newest first. */
  list(): (Change & { undoable: boolean })[] {
    return this.ids()
      .reverse()
      .slice(0, 50)
      .flatMap((id) => {
        const m = this.read(id);
        return m ? [{ id, label: m.label, at: m.at, undoable: m.items.every((i) => fingerprint(i.path) === i.after) }] : [];
      });
  }

  /** Drop every change that involved a file, along with the copies kept of it. Call it within alone(). */
  forget(p: string): void {
    for (const id of this.ids()) {
      if (this.read(id)?.items.some((item) => item.path === p)) fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
    }
  }

  /** Run something with no other change happening at the same time. */
  alone<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private save(p: string, store: string, remove: boolean): Item {
    const stat = lstatOrNull(p);
    if (!stat) return { path: p, kind: "missing" };
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(p);
      if (remove) fs.unlinkSync(p);
      return { path: p, kind: "link", target };
    }
    const kind = stat.isDirectory() ? "dir" : "file";
    if (remove) move(p, store);
    else fs.cpSync(p, store, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    return { path: p, kind };
  }

  private restore(item: Item, store: string): void {
    if (item.kind !== "missing" && item.kind !== "link" && !lstatOrNull(store)) return;
    if (lstatOrNull(item.path)) fs.rmSync(item.path, { recursive: true });
    if (item.kind === "missing") return;
    fs.mkdirSync(path.dirname(item.path), { recursive: true });
    if (item.kind === "link") fs.symlinkSync(item.target!, item.path);
    else move(store, item.path);
  }

  private ids(): string[] {
    try {
      return fs.readdirSync(this.dir).filter((n) => /^\d+-[0-9a-f]{8}$/.test(n)).sort();
    } catch {
      return [];
    }
  }

  private read(id: string): Manifest | null {
    if (!/^\d+-[0-9a-f]{8}$/.test(id)) return null;
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, id, "manifest.json"), "utf-8"));
    } catch {
      return null;
    }
  }

  private trim(): void {
    const ids = this.ids();
    const oldest = Date.now() - this.keepDays() * 86_400_000;
    ids.forEach((id, i) => {
      if (i < ids.length - MAX_CHANGES || Number(id.split("-")[0]) < oldest) {
        fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
      }
    });
  }
}
