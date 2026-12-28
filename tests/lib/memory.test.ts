import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import * as yaml from "yaml";
import { Memories } from "../../src/lib/memory";
import { importMemoryFiles, parseMemories } from "../../src/lib/memory-import";
import { ensureTidyJob } from "../../src/lib/memory-tidy";

let dir: string;
let memories: Memories;
let now: Date;
const on = (day: string) => { now = new Date(`${day}T12:00:00Z`); };
const roger = { agent: "roger", shared: false };
const sam = { agent: "sam", shared: true };
const ann = { agent: "ann", shared: true };
const texts = (list: { text: string }[]) => list.map((m) => m.text);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "turboclaw-memory-"));
  on("2027-01-04");
  memories = new Memories(path.join(dir, "memory.db"), () => "UTC", () => now);
});
afterEach(() => {
  memories.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("who can see what", () => {
  beforeEach(() => {
    memories.add("roger", { text: "Private to Roger", lasting: true });
    memories.add("sam", { text: "Sam found this out", lasting: true, shared: true });
    memories.add("sam", { text: "All of you should know", lasting: true, shared: true, everyone: true });
  });

  test("an agent's own memory is only for it", () => {
    expect(texts(memories.list(roger))).toEqual(["Private to Roger"]);
    expect(memories.search(ann, "Roger")).toEqual([]);
    expect(memories.search(roger, "Sam")).toEqual([]);
    for (const act of [() => memories.edit(ann, 1, { text: "x" }), () => memories.remove(ann, [1], ""), () => memories.restore(ann, 1), () => memories.merge(ann, [1, 2], "x")]) {
      expect(act).toThrow("no memory M1 that you can use");
    }
  });

  test("shared ones can be searched by all, but only what's for everyone is given to all", () => {
    expect(texts(memories.search(ann, "found"))).toEqual(["Sam found this out"]);
    expect(memories.start(ann)).toContain("(sam) All of you should know");
    expect(memories.start(ann)).not.toContain("Sam found this out");
    expect(memories.start(sam)).toContain("Sam found this out");
    expect(memories.start(roger)).not.toContain("All of you");
    expect(() => memories.edit(null, 1, { everyone: true })).toThrow("Only a shared memory");
  });

  test("a person sees everything", () => expect(memories.list(null)).toHaveLength(3));
});

describe("search", () => {
  test("finds other forms of a word, with the best matches first", () => {
    memories.add("roger", { text: "The invoices for the Zürich office are sent monthly by post, along with many other papers that the accountant wants" });
    memories.add("roger", { text: "Invoice Zurich weekly" });
    memories.add("roger", { text: "Likes tea" });
    expect(texts(memories.search(roger, "invoicing zurich"))[0]).toBe("Invoice Zurich weekly");
    expect(memories.search(roger, "invoice")).toHaveLength(2);
    expect(memories.search(roger, "invoice coffee")).toHaveLength(2); // Nothing has both
    expect(memories.search(roger, "coffee")).toEqual([]);
  });

  test("copes with anything typed, and follows changes", () => {
    const { id } = memories.add("roger", { text: "Uses C++ and \"quotes\" (50% off)" });
    for (const odd of ["\"", "AND OR NOT", "a* (b", "text:x", "50%", "'; DROP TABLE memories", ""]) expect(() => memories.search(roger, odd)).not.toThrow();
    memories.edit(roger, id, { text: "Uses Rust" });
    expect(memories.search(roger, "quotes")).toEqual([]);
    expect(memories.search(roger, "rust")).toHaveLength(1);
    memories.remove(roger, [id], "");
    expect(memories.search(roger, "rust")).toEqual([]);
    expect(memories.search(roger, "rust", { removed: true })).toHaveLength(1);
  });
});

describe("short-term and lasting", () => {
  test("short-term ones go after a month, and can be brought back for three", () => {
    const short = memories.add("roger", { text: "A note" });
    memories.add("roger", { text: "A fact", lasting: true });
    on("2027-02-02");
    memories.expire();
    expect(memories.list(roger)).toHaveLength(2);
    on("2027-02-03");
    memories.expire();
    expect(texts(memories.list(roger))).toEqual(["A fact"]);
    expect(memories.restore(roger, short.id)).toMatchObject({ removed: null, until: "2027-03-05" });
    memories.expire();
    expect(memories.list(roger)).toHaveLength(2);

    memories.remove(roger, [short.id], "Wrong");
    on("2027-05-04");
    memories.expire();
    expect(memories.get(null, short.id).why).toBe("Wrong");
    on("2027-05-05");
    memories.expire();
    expect(() => memories.get(null, short.id)).toThrow("no memory");
  });

  test("the same thing isn't kept twice", () => {
    const first = memories.add("roger", { text: "Likes tea" });
    expect(memories.add("roger", { text: " Likes tea ", lasting: true })).toMatchObject({ id: first.id, until: null });
    expect(memories.list(null)).toHaveLength(1);
  });

  test("merging keeps one that lasts, and the rest can be brought back", () => {
    const a = memories.add("roger", { text: "Likes tea", tag: "preference", day: "2027-01-01" });
    const b = memories.add("roger", { text: "Hates coffee" });
    expect(() => memories.merge(roger, [a.id, a.id], "x")).toThrow("which memories");
    const merged = memories.merge(roger, [a.id, b.id], "Likes tea, not coffee");
    expect(merged).toMatchObject({ tag: "preference", until: null, day: "2027-01-04" });
    expect(texts(memories.list(roger))).toEqual(["Likes tea, not coffee"]);
    expect(memories.get(null, a.id)).toMatchObject({ replaced_by: merged.id, why: `Put together as M${merged.id}` });
    memories.add("sam", { text: "Sam's", shared: true });
    expect(() => memories.merge(null, [merged.id, 4], "x")).toThrow("different agents");
  });

  test("an agent is only asked to tidy when there's something new", () => {
    for (const text of ["one", "two"]) memories.add("roger", { text });
    expect(memories.needsTidying("roger")).toBe(false);
    const { id } = memories.add("roger", { text: "three" });
    expect(memories.needsTidying("roger")).toBe(true);
    memories.tidied("roger", id);
    expect(memories.needsTidying("roger")).toBe(false);
    expect(memories.list(roger)).toHaveLength(3); // They still have their time
  });
});

describe("what a session starts with", () => {
  test("is given once, with preferences and lessons first, and never too much", () => {
    expect(memories.startFor(roger, "s1")).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]); // Asking doesn't make the file
    for (let i = 0; i < 100; i++) memories.add("roger", { text: `Fact ${i} ${"word ".repeat(60)}`, tag: "context", lasting: true });
    memories.add("roger", { text: "Wants short replies", tag: "preference", lasting: true, day: "2026-01-01" });
    memories.add("roger", { text: "Old note", day: "2026-12-01" });
    memories.add("roger", { text: "New\nnote" });
    const start = memories.startFor(roger, "s1")!;
    expect(start.length).toBeLessThan(18_000);
    expect(start.indexOf("Wants short replies")).toBeLessThan(start.indexOf("Fact"));
    expect(start).toContain("New note");
    expect(start).not.toContain("Old note");
    expect(start).toMatch(/There are \d+ more/);
    expect(memories.startFor(roger, "s1")).toBeNull();
    expect(memories.startFor(roger, "s2")).toBe(start);
  });
});

describe("taking in files", () => {
  test("reads every way entries were written", () => {
    const content = [
      "# Memory", "", "Notes consolidated from daily logs. Maintained automatically by the memory skill.",
      "- 2026-02-16 18:45 @coder - [decision] Use Bun", "-  2026-02-23 [preference] Short replies", "- 18:46 @support - [note] [task] Follow up", "  with the details",
      "- A plain bullet", "[2026-02-25] **Check the date** — it was wrong", "", "Carried on in a second paragraph", "## Clients", "- Acme pays late", "<!-- - an example -->", "---",
    ].join("\n");
    const found = parseMemories(content, { day: "2026-03-01", tag: "note", lasting: true, name: "x" }).map(({ day, tag, text, by }) => [day, tag, text, by]);
    expect(found).toEqual([
      ["2026-02-16", "decision", "Use Bun", "coder"],
      ["2026-02-23", "preference", "Short replies", undefined],
      ["2026-03-01", "task", "Follow up\nwith the details", "support"],
      ["2026-03-01", "note", "A plain bullet", undefined],
      ["2026-02-25", "note", "**Check the date** — it was wrong\nCarried on in a second paragraph", undefined],
      ["2026-03-01", "note", "Clients: Acme pays late", undefined],
    ]);
  });

  test("takes each entry once, leaves the files alone, and keeps private ones private", () => {
    const write = (file: string, content: string) => {
      const p = path.join(dir, file);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
      return p;
    };
    const long = write("roger/memory/MEMORY.md", "# Memory\n- 2026-02-16 18:45 @roger - [decision] Use Bun\n");
    write("roger/memory/daily/2026-12-30.md", "- 09:00 @roger - [note] Rang the printer\n- 09:00 @roger - [note] Rang the printer\n");
    write("roger/LEARNINGS.md", "# Learnings\n\n[2026-02-18] Check the time zone\n");
    write("shared/MEMORY.md", "- 2026-02-18 09:12 @sam - [bug] Drafts lose their thread\n");
    const config = { workspace: { path: dir }, agents: { roger: { working_directory: path.join(dir, "roger"), memory_mode: "isolated" } } } as any;

    expect(importMemoryFiles(memories, config)).toEqual({ roger: 4 });
    expect(importMemoryFiles(memories, config)).toEqual({});
    expect(memories.list(null).map((m) => [m.day, m.tag, m.until, m.shared])).toEqual([
      ["2026-12-30", "note", "2027-02-03", 0], ["2026-12-30", "note", "2027-02-03", 0], ["2026-02-18", "lesson", null, 0], ["2026-02-16", "decision", null, 0],
    ]);

    // Removed ones don't come back, and new ones are taken in
    memories.remove(null, [1], "");
    fs.appendFileSync(long, "- 2026-12-31 10:00 @roger - [note] Added since\n");
    expect(importMemoryFiles(memories, config)).toEqual({ roger: 1 });
    expect(texts(memories.search(roger, "bun"))).toEqual([]);

    // The shared ones, once somebody uses them
    config.agents.ann = { working_directory: path.join(dir, "ann"), memory_mode: "shared" };
    fs.mkdirSync(path.join(dir, "ann"));
    fs.symlinkSync(path.join(dir, "shared"), path.join(dir, "ann", "memory"));
    expect(importMemoryFiles(memories, config)).toEqual({ sam: 1 });
    expect(memories.search(ann, "drafts")[0]).toMatchObject({ agent: "sam", shared: 1 });
    expect(fs.readFileSync(long, "utf-8")).toContain("Use Bun");
  });
});

test("the weekly job is made once, and stays deleted", () => {
  const job = path.join(dir, "tasks", "tidy-memories.yaml");
  ensureTidyJob(path.join(dir, "tasks"), path.join(dir, "made"));
  expect(yaml.parse(fs.readFileSync(job, "utf-8")).action).toEqual({ type: "command", command: "turboclaw memory tidy" });
  fs.rmSync(job);
  ensureTidyJob(path.join(dir, "tasks"), path.join(dir, "made"));
  expect(fs.existsSync(job)).toBe(false);
});
