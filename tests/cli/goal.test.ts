import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import * as yaml from "yaml";

const CLI = path.join(import.meta.dir, "../../src/cli/index.ts");
let home: string;

/** In a process and home folder of its own. */
async function turboclaw(line: string[], as?: string) {
  const { TURBOCLAW_AGENT_ID: _id, ...env } = process.env;
  const proc = Bun.spawn([process.execPath, CLI, ...line], { env: { ...env, HOME: home, ...(as && { TURBOCLAW_AGENT_ID: as }) }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { out, err, code };
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "turboclaw-goal-cli-"));
  fs.mkdirSync(path.join(home, ".turboclaw"));
  fs.writeFileSync(path.join(home, ".turboclaw", "config.yaml"), yaml.stringify({
    workspace: { path: home }, allowed_users: [42], providers: { anthropic: {} },
    agents: Object.fromEntries(["roger", "sam"].map((id) => [id, { name: id, provider: "anthropic", model: "sonnet", working_directory: path.join(home, id), ...(id === "roger" && { telegram: { bot_token: "1:x" } }) }])),
  }));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

test("an agent sets up a goal, works on it and finishes it", async () => {
  fs.writeFileSync(path.join(home, "plan.md"), "One article a day");
  const added = await turboclaw(["goal", "add", "Grow", "traffic", "--due", "2099-01-31", "--review", "month", "--rules", "Publish freely", "--plan-file", path.join(home, "plan.md")], "roger");
  expect(added.out).toContain("Added G1 as a draft");
  await turboclaw(["task", "add", "G1", "Write an article", "--every", "day"], "roger");

  // What the job's check runs: 1 means there's nothing to do yet
  expect((await turboclaw(["goal", "due", "G1"])).code).toBe(1);
  await turboclaw(["goal", "start", "G1"], "roger");
  expect((await turboclaw(["goal", "due", "G1"])).code).toBe(0);
  expect((await turboclaw(["goal", "due", "G9"])).code).toBe(2);

  expect((await turboclaw(["goal", "wake", "G1", "0 9 * * 1-5"], "roger")).out).toContain("G1 will be worked on at those times");
  const job = path.join(home, ".turboclaw", "tasks", "goal-1.yaml");
  expect(yaml.parse(fs.readFileSync(job, "utf-8"))).toMatchObject({ schedule: "0 9 * * 1-5", action: { type: "command", command: "turboclaw goal work G1", condition: "turboclaw goal due G1" }, enabled: true });
  expect((await turboclaw(["goal", "wake", "G1", "every morning"], "roger")).err).toContain("isn't a schedule");

  await turboclaw(["task", "done", "T1", "Published", "it", "--link", "https://example.com/a"], "roger");
  await turboclaw(["goal", "log", "G1", "- Written as a bullet"], "roger");
  expect((await turboclaw(["goal", "show", "G1"])).out).toContain("[note] Written as a bullet");
  expect((await turboclaw(["goal", "due", "G1"])).code).toBe(1);
  expect((await turboclaw(["goal", "results", "G1"])).out).toContain("roger [done T1] Published it https://example.com/a");
  expect((await turboclaw(["task", "show", "T1"], "roger")).out).toContain("Write an article (every day, 1 done)");
  expect((await turboclaw(["goal", "brief"], "roger")).out).toContain("One article a day");
  expect((await turboclaw(["goal"], "sam")).out).toContain("G1 [active] Grow traffic — roger");

  await turboclaw(["goal", "edit", "G1", "--review", "10"], "roger");
  expect((await turboclaw(["goal", "show", "G1"])).out).toMatch(/Reviewed: every 10 days, next on[^]*Rules: Publish freely/);
  expect((await turboclaw(["goal", "review", "G1", "Going", "well"], "roger")).out).toContain("The next review is on");

  await turboclaw(["goal", "done", "G1", "It worked"], "roger");
  expect(fs.existsSync(job)).toBe(false);
  expect((await turboclaw(["goal", "show", "G1"])).out).toContain("[decision] It worked");
}, 90_000); // Each step starts a program, which is slow on a busy Raspberry Pi

test("a lead shares work out, and each agent is woken when it can start", async () => {
  const incoming = path.join(home, ".turboclaw", "queue", "incoming");
  const queued = () => fs.readdirSync(incoming).map((f) => JSON.parse(fs.readFileSync(path.join(incoming, f), "utf-8")));
  await turboclaw(["goal", "add", "Grow"], "roger");
  await turboclaw(["task", "add", "G1", "Research", "--for", "sam"], "roger");
  await turboclaw(["task", "add", "G1", "Write", "--after", "T1"], "roger");
  expect((await turboclaw(["goal", "work", "G1"], "roger")).err).toContain("isn't under way");
  await turboclaw(["goal", "start", "G1"], "roger");
  expect((await turboclaw(["goal", "work", "G1"])).out).toBe("Woke sam.\n");
  expect((await turboclaw(["goal", "work", "G1"])).out).toContain("Nobody"); // It's in the queue already
  expect(queued()).toEqual([expect.objectContaining({ agentId: "sam", channel: "internal", jobId: "goal-1", sessionMode: "isolated", message: expect.stringContaining("which roger leads") })]);

  const outgoing = path.join(home, ".turboclaw", "queue", "outgoing");
  expect((await turboclaw(["task", "wait", "T1", "Which century?"], "sam")).out).toContain("asked on Telegram");
  const [asked] = fs.readdirSync(outgoing);
  expect(JSON.parse(fs.readFileSync(path.join(outgoing, asked!), "utf-8"))).toMatchObject({ senderId: "42", botToken: "1:x", message: expect.stringMatching(/sam needs an answer for “Research”[^]*Which century\?/) });
  for (const f of fs.readdirSync(incoming)) fs.rmSync(path.join(incoming, f));
  expect((await turboclaw(["task", "answer", "T1", "The 19th"], "roger")).out).toContain("Woke sam");
  expect((await turboclaw(["task", "done", "T1", "Ten topics"], "sam")).out).toContain("Woke roger, who can go on now");
  expect(queued().find((m) => m.agentId === "roger")).toMatchObject({ channel: "telegram", senderId: "42", message: expect.stringContaining("Work on your goal G1") });
}, 90_000);

test("a single job goes to another agent, and its result comes back", async () => {
  const incoming = path.join(home, ".turboclaw", "queue", "incoming");
  /** Take what's in the queue, as TurboClaw would. */
  const take = () => fs.readdirSync(incoming).map((f) => {
    const m = JSON.parse(fs.readFileSync(path.join(incoming, f), "utf-8"));
    fs.rmSync(path.join(incoming, f));
    return m;
  });
  expect((await turboclaw(["task", "add", "Look into the refund", "--for", "sam", "--details", "Order 1042"], "roger")).out).toContain("T1 given to sam, who has been woken to do it. Don't wait");
  expect(take()).toEqual([expect.objectContaining({ agentId: "sam", channel: "internal", sessionMode: "isolated", jobName: "Task: Look into the refund", message: expect.stringContaining("which roger gave you") })]);
  expect((await turboclaw(["goal"], "roger")).out).toContain("No goals yet");
  expect((await turboclaw(["task", "list"], "roger")).out).toContain("T1 [todo] Look into the refund — sam, for roger");

  await turboclaw(["task", "done", "T1", "Charged twice"], "sam");
  expect(take()).toEqual([expect.objectContaining({ agentId: "roger", channel: "telegram", senderId: "42", sessionMode: "current", message: expect.stringMatching(/sam has finished T1[^]*Charged twice[^]*task again T1/) })]);
  expect((await turboclaw(["task", "again", "T1", "Which day?"], "roger")).out).toContain("sam has been woken to fix it");
  expect(take()).toHaveLength(1);
  await turboclaw(["task", "drop", "T1", "Not my job"], "sam");
  expect(take()).toEqual([expect.objectContaining({ agentId: "roger", message: expect.stringMatching(/won't be doing T1[^]*Not my job/) })]);

  // One from a person is reported on by whoever does it
  await turboclaw(["task", "add", "Write a post", "--for", "roger"]);
  expect(take()).toEqual([expect.objectContaining({ agentId: "roger", channel: "telegram", message: expect.stringContaining("reply with the result for your person") })]);
  await turboclaw(["task", "done", "T2", "Written"], "roger");
  expect(take()).toEqual([]);
  expect((await turboclaw(["task", "add", "Something"], "roger")).err).toContain("--for");
}, 90_000);

test("agents aren't woken for the same thing for ever", async () => {
  const incoming = path.join(home, ".turboclaw", "queue", "incoming");
  fs.appendFileSync(path.join(home, ".turboclaw", "config.yaml"), "limits:\n  goal_daily_wakes: 2\n");
  await turboclaw(["goal", "add", "Grow"], "roger");
  await turboclaw(["goal", "start", "G1"], "roger");
  const work = async () => {
    const { out } = await turboclaw(["goal", "work", "G1"]);
    for (const f of fs.readdirSync(incoming)) fs.rmSync(path.join(incoming, f));
    return out;
  };
  expect([await work(), await work(), await work()]).toEqual(["Woke roger.\n", "Woke roger.\n", expect.stringContaining("Nobody")]);
  expect((await turboclaw(["goal", "show", "G1"])).out).toContain("woken 2 times for this today, which is the limit");
  expect((await turboclaw(["goal", "wake", "G1", "*/10 * * * *"], "roger")).err).toContain("too often");
  const every = (cron: string, ...more: string[]) => turboclaw(["schedule", "add", "--name", "Poll", "--cron", cron, "--action", "agent-message", "--agent", "roger", "--message", "x", ...more], "roger");
  expect((await every("* * * * *")).err).toContain("more than twice an hour");
  expect((await every("* * * * *", "--condition", "false")).code).toBe(0);
}, 90_000);

test("agents can read each other's roles", async () => {
  fs.mkdirSync(path.join(home, "sam"));
  fs.writeFileSync(path.join(home, "sam", "ROLE.md"), "# Role\n<!-- An example -->\n");
  expect((await turboclaw(["agents", "show", "sam"], "roger")).out).toContain("no ROLE.md yet");
  fs.writeFileSync(path.join(home, "sam", "ROLE.md"), "# Role\nLooks after customers");
  expect((await turboclaw(["agents", "show", "sam"], "roger")).out).toContain("Looks after customers");
  expect((await turboclaw(["agents", "list"], "roger")).out).toContain(`Role: ${path.join(home, "sam", "ROLE.md")}`);
}, 90_000);

test("mistakes say what to do, and change nothing", async () => {
  for (const [line, said] of [
    [["goal", "add", "x"], "--agent"], [["goal", "add", "x", "--agent", "nobody"], "no agent called nobody"], [["goal", "add", "x", "--agent", "sam", "--target", "lots"], "isn't a number"],
    [["task", "done", "3"], "no task T3"], [["task", "done"], "such as T1"], [["goal", "show", "T1"], "such as G1"], [["goal", "fly"], "goal help"], [["goal", "add", "x", "--colour", "red"], "--colour"],
  ] as [string[], string][]) {
    const { err, code } = await turboclaw(line);
    expect(err).toContain(said);
    expect(code).toBe(2);
  }
  expect(fs.existsSync(path.join(home, ".turboclaw", "goals.db"))).toBe(true);
  expect((await turboclaw(["goal"])).out).toContain("No goals yet");
}, 90_000);

test("a single job can be put with the goal it helps", async () => {
  await turboclaw(["goal", "add", "Languages"], "roger");
  await turboclaw(["task", "add", "Which first?", "--for", "sam", "--part-of", "G1"], "roger");
  expect((await turboclaw(["goal", "show", "G1"])).out).toContain("Single jobs that help with it\n  T1 [todo] Which first? @sam");
  expect((await turboclaw(["task", "list"])).out).toContain("part of G1");
  expect((await turboclaw(["task", "edit", "T1", "--part-of", "none"], "roger")).code).toBe(0);
  expect((await turboclaw(["goal", "show", "G1"])).out).not.toContain("Which first?");
  expect((await turboclaw(["task", "add", "G1", "x", "--part-of", "G1"], "roger")).err).toContain("leave out --part-of");
}, 90_000);
