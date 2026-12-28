/**
 * What agents remember. Types only, shared with the dashboard's pages.
 */

export const MEMORY_TAGS = ["preference", "lesson", "decision", "context", "bug", "task", "note"] as const;
export type MemoryTag = (typeof MEMORY_TAGS)[number];

export interface Memory {
  id: number;
  /** Whose it is. */
  agent: string;
  /** 1 if every agent that uses the shared memory can find it. 0 if it's only for its own agent. */
  shared: number;
  /** 1 if every agent that uses the shared memory is given it, rather than having to look. */
  everyone: number;
  tag: MemoryTag;
  text: string;
  /** The day it's about, as YYYY-MM-DD. */
  day: string;
  /** The day it goes unless something is done about it. Null for one that lasts. */
  until: string | null;
  /** When it was removed, and why. Null while it's in use. */
  removed: string | null;
  why: string | null;
  /** The memory that took its place, when several were put together. */
  replaced_by: number | null;
}
