/**
 * Starting and stopping bots, against a stand-in Telegram that is slow or stuck.
 */
import { afterAll, expect, test } from "bun:test";
import os from "os";

const HOME = process.env.TURBOCLAW_TEST_HOME!;
if (!HOME || os.homedir() !== HOME) throw new Error("Run suites.test.ts instead: it gives these tests a home folder of their own");

let stuck = false;
let starts = 0;
const telegram = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(req) {
    const method = new URL(req.url).pathname.split("/").pop();
    const ok = (result: unknown) => Response.json({ ok: true, result });
    if (method === "getMe") return ok({ id: 1, is_bot: true, first_name: "Sam", username: "sam_bot" });
    if (method === "setMyCommands") {
      starts++;
      await Bun.sleep(stuck ? 60_000 : 200);
      return ok(true);
    }
    if (method === "getUpdates") {
      await Bun.sleep(300);
      return ok([]);
    }
    return ok(true);
  },
});
process.env.TELEGRAM_API_ROOT = `http://127.0.0.1:${telegram.port}`;
afterAll(() => { void telegram.stop(true); }); // Not waited for: a stuck request never ends

const { Bots } = await import("../../src/channels/bots");
const config = (token = "111:AAAAAAAAAAAAAAAAAAAAAAAAAA") =>
  ({ agents: { sam: { name: "Sam", telegram: { bot_token: token } } }, providers: {}, allowed_users: [42] }) as any;

test("overlapping updates start a bot once, and the last change wins", async () => {
  starts = 0;
  const bots = new Bots();
  await Promise.all([bots.sync(() => config()), bots.sync(() => config()), bots.sync(() => config())]);
  expect(starts).toBe(1);
  expect(bots.size).toBe(1);

  // Stopped while a new token is still being connected
  let settings: any = config("222:BBBBBBBBBBBBBBBBBBBBBBBBBB");
  const change = bots.sync(() => settings);
  await Bun.sleep(50);
  settings = null;
  await Promise.all([change, bots.sync(() => settings)]);
  expect(bots.size).toBe(0);
}, 20_000);

test("gives up on a Telegram that never answers, and says so", async () => {
  stuck = true;
  const bots = new Bots();
  await bots.sync(() => config());
  expect(bots.size).toBe(0);
  expect(bots.status.get("sam")?.error).toBe("Can’t reach Telegram");
}, 20_000);
