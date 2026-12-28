import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import * as yaml from "yaml";

const CLI = path.join(import.meta.dir, "../../src/cli/index.ts");
let home: string;

/** In a process and home folder of its own. */
async function memory(line: string[], as?: string) {
  const { TURBOCLAW_AGENT_ID: _id, ...env } = process.env;
  const proc = Bun.spawn([process.execPath, CLI, "memory", ...line], { env: { ...env, HOME: home, ...(as && { TURBOCLAW_AGENT_ID: as }) }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { out, err, code };
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "turboclaw-memory-cli-"));
  fs.mkdirSync(path.join(home, ".turboclaw"));
  const agent = (id: string, memory_mode: string) => [id, { name: id, provider: "anthropic", model: "sonnet", working_directory: path.join(home, id), memory_mode }];
  fs.writeFileSync(path.join(home, ".turboclaw", "config.yaml"), yaml.stringify({ workspace: { path: home }, providers: { anthropic: {} }, agents: Object.fromEntries([agent("roger", "isolated"), agent("sam", "shared")]) }));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

test("an agent remembers, finds, corrects and tidies", async () => {
  expect((await memory(["add", "Prefers short replies", "--type", "preference", "--lasting"], "roger")).out).toBe("Remembered as M1, for good.\n");
  await memory(["add", "Rang the printer"], "roger");
  await memory(["add", "The printer rang back"], "roger");
  expect((await memory(["search", "printers"], "roger")).out.trim().split("\n")).toHaveLength(2);
  expect((await memory(["search", "printer"], "sam")).out).toContain("Nothing found");

  await memory(["add", "Asked for a quote"], "roger");
  expect((await memory(["tidy"])).out).toContain("Asked roger to tidy up");
  const [queued] = fs.readdirSync(path.join(home, ".turboclaw", "queue", "incoming"));
  expect(JSON.parse(fs.readFileSync(path.join(home, ".turboclaw", "queue", "incoming", queued!), "utf-8"))).toMatchObject({ agentId: "roger", sessionMode: "isolated", message: expect.stringContaining("turboclaw-memory") });

  expect((await memory(["merge", "M2", "M3", "--text", "The printer was rung, and rang back"], "roger")).out).toContain("M5 ");
  expect((await memory(["keep", "M4"], "roger")).code).toBe(0);
  expect((await memory(["tidied", "M5"], "roger")).code).toBe(0);
  expect((await memory(["tidy"])).out).toContain("Nobody");
  await memory(["edit", "M1", "Prefers", "long", "replies"], "roger");
  await memory(["remove", "M4", "--why", "Done"], "roger");
  expect((await memory(["list", "--lasting"], "roger")).out).toMatch(/^M5 .*\nM1 .*Prefers long replies\n$/);
  expect((await memory(["list", "--removed"], "roger")).out).toContain("Done");
}, 30_000);

test("the ways it was done with files still work", async () => {
  await memory(["write", "roger", "decision", "Use", "Bun"], "roger");
  await memory(["write", "roger", "--consolidated", "- 2026-02-16 18:45 @roger - [bug] Drafts lose their thread"], "roger");
  expect((await memory(["read", "roger", "--days", "7"], "roger")).out).toMatch(/\[decision\] Use Bun \(until /);
  expect((await memory(["read", "roger", "--consolidated"], "roger")).out).toBe("M2 2026-02-16 @roger [bug] Drafts lose their thread\n");
  expect((await memory(["search", "roger", "thread"])).out).toContain("M2");
}, 30_000);

test("mistakes say what to do", async () => {
  await memory(["add", "Private"], "roger");
  for (const [line, as, said] of [
    [["edit", "M1", "x"], "sam", "no memory M1"], [["list", "--agent", "roger"], "sam", "roger's memory"], [["add", "x", "--type", "secret"], "sam", "one of these types"],
    [["add"], "sam", "Write what to remember"], [["search", "x"], undefined, "Say whose memory"], [["keep"], "sam", "such as M1"], [["fly"], "sam", "memory help"],
  ] as [string[], string | undefined, string][]) {
    const { err, code } = await memory(line, as);
    expect(err).toContain(said);
    expect(code).toBe(2);
  }
}, 30_000);
