import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { isSameAccount, parseUsage } from "../../src/agents/plan";
import { HeldMessages, PlanUsage, Told, windowName, estimateCost, isCharged, isFromPerson, isUsageLimit, limitsOf, reachedLimit, usedToday } from "../../src/lib/limits";

const now = Date.parse("2027-01-04T15:00:00Z");
const run = (agentId: string, cost: number | undefined, more: object = {}): any => ({ kind: "run", id: "x", agentId, source: "job", startedAt: now - 60_000, endedAt: now, status: "ok", title: "", tokens: 0, cost, ...more });
const config = (limits: object = {}, more: object = {}): any => ({ timezone: "UTC", limits, providers: { groq: { api_key: "k" }, anthropic: {} }, agents: { sam: { name: "Sam", provider: "groq" }, roger: { name: "Roger", provider: "groq" }, ann: { name: "Ann", provider: "anthropic" } }, ...more });
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "turboclaw-limits-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test("only today counts, in the person's time zone", () => {
  const entries = [run("sam", 2), run("sam", 3, { startedAt: now - 20 * 3_600_000 }), run("roger", 1), { kind: "check", id: "c", agentId: "sam", at: now }] as any[];
  const used = usedToday(entries, config(), now);
  expect(used.cost).toBe(3);
  expect(used.agents.get("sam")).toEqual({ cost: 2, woken: 1 });
  // It was already this day in Auckland
  expect(usedToday(entries, config({}, { timezone: "Pacific/Auckland" }), now).cost).toBe(3 + 0);
  expect(usedToday([run("sam", 1, { startedAt: now - 5 * 3_600_000 })], config({}, { timezone: "Pacific/Auckland" }), now).cost).toBe(0);
});

test("a cost that isn't known is worked out, on the high side", () => {
  const usage = { input: 1_000_000, output: 1_000_000, cacheWrite: 0, cacheRead: 1_000_000 };
  expect(estimateCost(usage)).toBe(30.5);
  expect(usedToday([run("sam", undefined, { usage })], config(), now).cost).toBe(30.5);
  expect(estimateCost(undefined)).toBe(0);
});

test("a subscription has no limits in dollars", () => {
  expect([isCharged(config(), "ann"), isCharged(config(), "sam"), isCharged(config({}, { env: { ANTHROPIC_API_KEY: "k" } }), "ann")]).toEqual([false, true, true]);
  expect(isCharged({ ...config(), providers: { anthropic: { api_key: "k" } } }, "ann")).toBe(true);
  expect(usedToday([run("ann", 500), run("sam", 1)], config(), now).cost).toBe(1);
  expect(reachedLimit([run("ann", 500)], config(), "ann", now)).toBeNull();
  // Nor is it stopped by what others are charged
  expect(reachedLimit([run("sam", 50)], config(), "ann", now)).toBeNull();
  expect(reachedLimit([run("ann", 0)], config({ agent_daily_sessions: 1 }), "ann", now)?.why).toContain("woken 1 times");
});

test("reads how much of a plan is used from what Claude Code says", () => {
  const at = Date.parse("2026-12-28T12:00:00Z");
  const said = (session: string, week = "6% used · day 2 of 7 · resets Jan 2, 2027, 4pm (Europe/London)") => `You are currently using your subscription to power your Claude Code usage\n\nCurrent session: ${session}\nCurrent week (all models): ${week}\nCurrent week (Fable): 99% used · resets Jan 2, 2027, 4pm (Europe/London)\n`;
  const read = (text: string) => parseUsage(text, at).map((w) => [w.name, w.percent, new Date(w.resetsAt).toISOString()]);
  expect(read(said("2% used · resets Dec 28, 4:40pm (Europe/London)"))).toEqual([["5-hour", 2, "2026-12-28T16:40:00.000Z"], ["weekly", 6, "2027-01-02T16:00:00.000Z"]]);
  expect(read(said("91.5% used · resets 9am (America/New_York)"))[0]).toEqual(["5-hour", 91.5, "2026-12-28T14:00:00.000Z"]);
  expect(read(said("5% used · resets 1am (Europe/London)"))[0]![2]).toBe("2026-12-29T01:00:00.000Z");
  expect(read(said("5% used · resets Jan 1, 2am (Europe/Paris)"))[0]![2]).toBe("2027-01-01T01:00:00.000Z");
  // In words we don't know, it still counts for a while
  expect(read(said("93% used · back shortly"))[0]).toEqual(["5-hour", 93, "2026-12-28T12:15:00.000Z"]);
  expect(read("You are currently using an API key")).toEqual([]);

  const weekly = (resetsAt: number) => [{ name: "5-hour", percent: 1, resetsAt: 1 }, { name: "weekly", percent: 1, resetsAt }];
  expect([isSameAccount(weekly(at), weekly(at + 60_000)), isSameAccount(weekly(at), weekly(at + 3_600_000)), isSameAccount(weekly(at), [])]).toEqual([true, false, false]);
});

test("each limit holds, and says which", () => {
  expect(reachedLimit([run("sam", 14)], config(), "sam", now)).toBeNull();
  expect(reachedLimit([run("sam", 15)], config(), "sam", now)).toEqual({ who: "sam", why: "Sam has used about $15 today, and the limit for one agent is $15" });
  expect(reachedLimit([run("sam", 15)], config(), "roger", now)).toBeNull();
  expect(reachedLimit([run("sam", 39), run("roger", 1.5)], config(), "roger", now)).toMatchObject({ who: "all", why: expect.stringContaining("$40.50") });
  const cheap = Array.from({ length: 3 }, () => run("sam", 0));
  expect(reachedLimit(cheap, config({ agent_daily_sessions: 3 }), "sam", now)?.why).toContain("woken 3 times");
  // Someone's own messages don't use up how often it may be woken
  expect(reachedLimit(cheap.map((r) => ({ ...r, source: "message" })), config({ agent_daily_sessions: 3 }), "sam", now)).toBeNull();
  expect(limitsOf(config({ daily_cost: 1 }))).toMatchObject({ daily_cost: 1, session_cost: 5 });
});

test("an important agent isn't stopped by what the others used, only by its own limit", () => {
  const important = config();
  important.agents.sam.important = true;
  expect(reachedLimit([run("roger", 41)], important, "sam", now)).toBeNull();
  expect(reachedLimit([run("roger", 41)], important, "roger", now)?.who).toBe("all");
  expect(reachedLimit([run("sam", 16)], important, "sam", now)?.who).toBe("sam");
});

test("remembers how much of a plan is used, until it starts again", () => {
  const file = path.join(dir, "plan.json");
  const hour = 3_600_000;
  const plans = new PlanUsage(file);
  expect(plans.all(now)).toEqual([]);
  plans.heard("anthropic", [{ name: "5-hour", percent: 92, resetsAt: Date.now() + hour }, { name: "weekly", percent: 95, resetsAt: Date.now() + 50 * hour }]);
  plans.heard("anthropic", [{ name: "5-hour", percent: 93, resetsAt: Date.now() + hour }]);
  const again = new PlanUsage(file);
  expect(again.windows("anthropic").map((w) => [w.name, w.percent])).toEqual([["5-hour", 93], ["weekly", 95]]);
  expect(again.nearlyUsed("anthropic", 90)?.name).toBe("weekly");
  expect(again.nearlyUsed("anthropic", 94, Date.now() + 2 * hour)?.name).toBe("weekly");
  expect(again.nearlyUsed("anthropic", 90, Date.now() + 51 * hour)).toBeUndefined();
  expect(again.nearlyUsed("anthropic", 96)).toBeUndefined();
  expect(again.nearlyUsed("openai", 1)).toBeUndefined();
  expect([300, 10_080, 1440, 15].map(windowName)).toEqual(["5-hour", "weekly", "daily", "15-minute"]);
});

test("a person's messages are told apart from work that starts by itself", () => {
  const message = (channel: string, sender: string) => isFromPerson({ channel, sender } as any);
  expect([message("telegram", "Someone"), message("telegram", "scheduler"), message("telegram", "heartbeat"), message("internal", "scheduler")]).toEqual([true, false, false, false]);
});

test("knows the provider's own limit from other failures", () => {
  for (const said of ["You've hit your session limit · resets 3pm", "You've hit your limit", "You've reached your Fable limit for this week.", "Claude usage limit reached", "usageLimitExceeded", "Your credit balance is too low"]) expect(isUsageLimit(said)).toBe(true);
  for (const said of ["It reached the limit for one session", "401 Unauthorized", "The limit is in the dashboard's settings", "", undefined]) expect(isUsageLimit(said)).toBe(false);
});

test("what is held back goes on once, when there's room", () => {
  fs.mkdirSync(path.join(dir, "incoming"));
  const held = new HeldMessages(dir);
  held.release(() => true);
  const message = (agentId: string, text: string, sender = "scheduler"): any => ({ channel: "internal", sender, senderId: "x", agentId, message: text, timestamp: Math.random(), messageId: `${Math.random()}` });
  for (let i = 0; i < 3; i++) held.hold(message("sam", "Check the inbox"));
  held.hold(message("roger", "Write"));
  held.hold(message("roger", "beat", "heartbeat"));
  held.release((id) => id === "sam");
  const waiting = () => fs.readdirSync(path.join(dir, "incoming")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, "incoming", f), "utf-8")).message);
  expect(waiting()).toEqual(["Check the inbox"]);
  held.release(() => true);
  held.release(() => true);
  expect(waiting().sort()).toEqual(["Check the inbox", "Write"]);
});

test("the person is told once a day", () => {
  const told = () => new Told(path.join(dir, "told.json"));
  expect([told().isNew("all", "2027-01-04"), told().isNew("all", "2027-01-04"), told().isNew("sam", "2027-01-04"), told().isNew("all", "2027-01-05")]).toEqual([true, false, true, true]);
});
