import { afterAll, beforeAll, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { PartJoiner } from "../../src/channels/join-parts";

const long = (letter: string) => letter.repeat(4000);
function joiner(waitMs = 60) {
  const sent: { text: string; reply?: string }[] = [];
  return { sent, parts: new PartJoiner<{ text: string; reply?: string }>(async (m) => { sent.push(m); }, waitMs) };
}

test("a short message goes straight on", async () => {
  const { sent, parts } = joiner();
  await parts.add("matt", { text: "Hello" });
  await parts.add("matt", { text: "Again" });
  expect(sent.map((m) => m.text)).toEqual(["Hello", "Again"]);
});

test("the parts of a long one are put together, with the first one's details", async () => {
  const { sent, parts } = joiner();
  await parts.add("matt", { text: long("a"), reply: "s1" });
  await parts.add("ann", { text: "Mine" });
  await parts.add("matt", { text: long("b") });
  expect(sent).toEqual([{ text: "Mine" }]);
  await parts.add("matt", { text: "the end" });
  expect(sent[1]).toEqual({ text: `${long("a")}\n${long("b")}\nthe end`, reply: "s1" });
  await Bun.sleep(100);
  expect(sent).toHaveLength(2);
});

test("one that turns out to be whole is sent after a moment, or when the bot stops", async () => {
  const { sent, parts } = joiner();
  await parts.add("matt", { text: long("a") });
  await Bun.sleep(100);
  expect(sent).toHaveLength(1);
  await parts.add("matt", { text: long("b") });
  await parts.flushAll();
  expect(sent).toHaveLength(2);
});

// ── A real bot, against a stand-in Telegram, in a process with its own home folder ──

let home: string;
let telegram: ReturnType<typeof Bun.serve>;
let updates: object[] = [];
beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "turboclaw-parts-"));
  telegram = Bun.serve({
    port: 0, hostname: "127.0.0.1", idleTimeout: 0,
    async fetch(req) {
      const method = new URL(req.url).pathname.split("/").pop();
      if (method === "getMe") return Response.json({ ok: true, result: { id: 1, is_bot: true, first_name: "Sam", username: "sam_bot" } });
      if (method !== "getUpdates") return Response.json({ ok: true, result: true });
      const result = updates.splice(0, 1); // One at a time, as a slow connection would
      if (!result.length) await Bun.sleep(100);
      return Response.json({ ok: true, result });
    },
  });
});
afterAll(() => {
  void telegram.stop(true);
  fs.rmSync(home, { recursive: true, force: true });
});

test("an agent gets a long message once, whole, and before what was sent after it", async () => {
  const message = (id: number, more: object) => ({ update_id: id, message: { message_id: id, date: 1, chat: { id: 42, type: "private" }, from: { id: 42, is_bot: false, first_name: "Matt" }, ...more } });
  updates = [message(1, { text: long("a") }), message(2, { text: long("b") }), message(3, { text: "the end" }), message(4, { text: long("c") }), message(5, { text: "/reset", entities: [{ type: "bot_command", offset: 0, length: 6 }] })];
  const script = `const { startTelegramBot } = await import(${JSON.stringify(path.join(import.meta.dir, "../../src/channels/telegram.ts"))});
    const bot = await startTelegramBot("111:AAAAAAAAAAAAAAAAAAAAAAAAAA", "sam", undefined, [42]);
    await Bun.sleep(1500); await bot.stop(); process.exit(0);`;
  const proc = Bun.spawn([process.execPath, "-e", script], { env: { ...process.env, HOME: home, TELEGRAM_API_ROOT: `http://127.0.0.1:${telegram.port}` }, stdout: "ignore", stderr: "ignore" });
  await proc.exited;
  const dir = path.join(home, ".turboclaw", "queue", "incoming");
  const queued = fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf-8")).message as string);
  expect(queued.sort()).toEqual([`${long("a")}\n${long("b")}\nthe end`, long("c")]);
}, 30_000);
