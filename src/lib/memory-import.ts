/**
 * Takes in what agents remembered in files, before memories were in a database:
 * memory/MEMORY.md, the daily logs next to it, and LEARNINGS.md. The files are
 * only read. It can be run again: anything added to them since is taken in too.
 */

import fs from "fs";
import path from "path";
import type { Config } from "../config";
import { hashText, lstatOrNull } from "./files";
import { MEMORY_TAGS, type Memories, type NewMemory } from "./memory";

type Entry = NewMemory & { source: string; by?: string };

/** The tags that agents made up, as the ones there are. */
const TAGS: Record<string, string> = { feature: "context", feedback: "preference", learning: "lesson" };

const START = /^(?:[-*]\s+)?(?:\[(\d{4}-\d\d-\d\d)\]|(\d{4}-\d\d-\d\d))?\s*(?:\d\d:\d\d\s+)?(?:@([\w-]+)\s*-?\s*)?(?:-\s*)?((?:\[[a-z]+\]\s*)*)(.*)$/;

/** Entries are bullets or dated paragraphs, and what follows one belongs to it. */
export function parseMemories(content: string, options: { day: string; tag: string; lasting: boolean; name: string }): Entry[] {
  const entries: Entry[] = [];
  let heading = "";
  let isOpen = false; // whether the next plain line carries on the last entry
  const lines = content.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  for (const line of lines) {
    if (/^#{1,6}\s/.test(line)) {
      // A title says nothing, but a section says what its entries are about
      heading = /^#\s/.test(line) ? "" : line.replace(/^#+\s*/, "").trim();
      isOpen = false;
      continue;
    }
    if (!line.trim() || /^[-*_]{3,}\s*$/.test(line)) continue;
    const isNew = /^[-*]\s/.test(line) || /^\[?\d{4}-\d\d-\d\d\]?\s/.test(line);
    if (!isNew && isOpen) {
      entries.at(-1)!.text += `\n${line.trim()}`;
      continue;
    }
    const [, bracketed, plain, by, tags = "", text = ""] = line.trim().match(START)!;
    // What the files say about themselves
    if (!text.trim() || /^Notes consolidated from daily logs\./.test(text) || (!isNew && /^_.*_$/.test(line.trim()))) continue;
    const found = [...tags.matchAll(/\[([a-z]+)\]/g)].map((m) => TAGS[m[1]!] ?? m[1]!);
    // "[note] [task] …" came from writing a tag twice: the second one was meant
    const tag = [...found].reverse().find((t) => (MEMORY_TAGS as readonly string[]).includes(t)) ?? options.tag;
    entries.push({ text: heading ? `${heading}: ${text.trim()}` : text.trim(), tag, lasting: options.lasting, day: bracketed ?? plain ?? options.day, by, source: "" });
    isOpen = true;
  }
  const seen = new Map<string, number>();
  for (const e of entries) {
    const key = hashText(`${e.day}\n${e.text}`);
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    e.source = `${options.name}:${key}:${n}`;
  }
  return entries;
}

function readFolder(dir: string, name: string): Entry[] {
  const read = (file: string, tag: string, lasting: boolean, day?: string) => {
    try {
      const p = path.join(dir, file);
      return parseMemories(fs.readFileSync(p, "utf-8"), { day: day ?? fs.statSync(p).mtime.toISOString().slice(0, 10), tag, lasting, name: `${name}/${path.basename(file)}` });
    } catch {
      return [];
    }
  };
  const logs = (sub: string) => {
    try {
      return fs.readdirSync(path.join(dir, sub)).filter((f) => /^\d{4}-\d\d-\d\d\.md$/.test(f)).sort();
    } catch {
      return [];
    }
  };
  return [...read("MEMORY.md", "note", true), ...["archive", "daily"].flatMap((sub) => logs(sub).flatMap((f) => read(path.join(sub, f), "note", false, f.slice(0, 10))))];
}

/** Returns how many were taken in for each agent. */
export function importMemoryFiles(memories: Memories, config: Config): Record<string, number> {
  const counts: Record<string, number> = {};
  const take = (agent: string, entries: Entry[], shared: boolean) => {
    const added = memories.importAll(agent, entries.map(({ by: _by, ...e }) => ({ ...e, shared })));
    if (added) counts[agent] = (counts[agent] ?? 0) + added;
  };
  for (const [id, agent] of Object.entries(config.agents)) {
    const isShared = agent.memory_mode !== "isolated";
    // A link leads to the shared memory, which is everyone's. Its own was kept in memory.own meanwhile
    for (const name of ["memory", "memory.own"]) {
      const dir = path.join(agent.working_directory, name);
      if (lstatOrNull(dir)?.isDirectory()) take(id, readFolder(dir, id), false);
    }
    const learnings = path.join(agent.working_directory, "LEARNINGS.md");
    if (fs.existsSync(learnings)) {
      take(id, parseMemories(fs.readFileSync(learnings, "utf-8"), { day: fs.statSync(learnings).mtime.toISOString().slice(0, 10), tag: "lesson", lasting: true, name: `${id}/LEARNINGS.md` }), isShared);
    }
  }
  // Only once somebody uses it
  const shared = path.join(config.workspace.path, "shared");
  if (Object.values(config.agents).some((a) => a.memory_mode !== "isolated") && fs.existsSync(shared)) {
    const byAgent = Map.groupBy(readFolder(shared, "shared"), (e) => e.by ?? "shared");
    for (const [agent, entries] of byAgent) take(agent, entries, true);
  }
  return counts;
}
