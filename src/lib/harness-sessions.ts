/**
 * Codex and OpenCode choose their own session IDs, so this remembers which one
 * belongs to each of TurboClaw's sessions.
 *
 * A session that only Claude Code has used has no entry: it uses our ID.
 */

import fs from "fs";
import os from "os";
import path from "path";
import { writeFileAtomic } from "./files";
import type { OtherHarness } from "../agents/harness";

interface Entry {
  /** Claude Code has this session too, from before or after a change of model. */
  claude?: boolean;
  codex?: string;
  opencode?: string;
  at: number;
}

const MAX_ENTRIES = 2000;

export function sessionsFile(): string {
  return path.join(os.homedir(), ".turboclaw", "state", "harness-sessions.json");
}

function load(file: string): Record<string, Entry> {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf-8"));
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

function save(file: string, sessionId: string, entry: Omit<Entry, "at">): void {
  const kept = Object.entries(load(file)).filter(([id]) => id !== sessionId).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_ENTRIES - 1);
  writeFileAtomic(file, JSON.stringify({ [sessionId]: { ...entry, at: Date.now() }, ...Object.fromEntries(kept) }));
}

/** The harness's own ID for this session, if it has had it before. */
export function nativeSession(harness: OtherHarness, sessionId: string, file = sessionsFile()): string | undefined {
  return load(file)[sessionId]?.[harness];
}

/** `isNew` is false when the session was there already, which without an entry means in Claude Code. */
export function saveNativeSession(harness: OtherHarness, sessionId: string, nativeId: string, isNew: boolean, file = sessionsFile()): void {
  const { at: _at, ...entry } = load(file)[sessionId] ?? { at: 0, ...(!isNew && { claude: true }) };
  save(file, sessionId, { ...entry, [harness]: nativeId });
}

/**
 * Whether Claude Code has to create this session, rather than resume it. It
 * must when the agent has only used another harness in it so far.
 */
export function isNewToClaude(sessionId: string, isNew: boolean, file = sessionsFile()): boolean {
  const entry = load(file)[sessionId];
  if (!entry || entry.claude) return isNew;
  const { at: _at, ...rest } = entry;
  save(file, sessionId, { ...rest, claude: true });
  return true;
}
