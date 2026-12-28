/**
 * Stop, Start and Restart, with the real daemon and a stand-in for Claude.
 */
import { expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";

const HOME = process.env.TURBOCLAW_TEST_HOME!;
if (!HOME || os.homedir() !== HOME) throw new Error("Run suites.test.ts instead: it gives these tests a home folder of their own");
const base = path.join(HOME, ".turboclaw");

const free = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
const port = free.port;
free.stop(true);

fs.mkdirSync(path.join(base, "tasks"), { recursive: true });
fs.mkdirSync(path.join(base, "sam"), { recursive: true });
fs.mkdirSync(path.join(HOME, "bin"));
// Takes "forever" when asked to, else answers at once
fs.writeFileSync(path.join(HOME, "bin", "claude"), `#!/bin/sh
case "$*" in *slow*) exec sleep 60;; esac
echo '{"type":"result","subtype":"success","result":"Done"}'
`, { mode: 0o755 });
fs.writeFileSync(path.join(base, "config.yaml"), `workspace: {path: ${base}}
providers: {anthropic: {}}
agents:
  sam: {name: Sam, provider: anthropic, model: haiku, working_directory: ${base}/sam, memory_mode: isolated}
dashboard: {enabled: true, port: ${port}}
`);
const job = (name: string, message: string, extra = "") =>
  fs.writeFileSync(path.join(base, "tasks", `${name}.yaml`), `name: ${name}\nschedule: "0 0 1 1 *"\naction: {type: agent-message, agent: sam, message: ${message}${extra}}\nenabled: true\n`);
job("slow", "slow");
job("quick", "quick");
job("unsendable", "quick", ', replyTo: "42"');

const { runDaemon } = await import("../../src/daemon/index");
const start = () => runDaemon({ configPath: path.join(base, "config.yaml"), queueDir: path.join(base, "queue"), tasksDir: path.join(base, "tasks"), pidFile: path.join(base, "daemon.pid"), baseDir: base });

async function call(method: string, url: string) {
  const res = await fetch(`http://127.0.0.1:${port}/agents/api/${url}`, { method, headers: { "x-turboclaw": "1" }, body: method === "GET" ? undefined : "{}" });
  if (!res.ok) throw new Error(await res.text());
  return (await res.json()) as any;
}
async function until(what: string, check: (state: any) => boolean) {
  for (let i = 0; i < 100; i++) {
    const state = await call("GET", "state").catch(() => null);
    if (state && check(state)) return state;
    await Bun.sleep(100);
  }
  throw new Error(`Never happened: ${what}`);
}
const last = (s: any, id: string) => s.jobs.find((j: any) => j.id === id).last?.result;

test("stop, start and restart", async () => {
  let daemon = start();
  await until("running", (s) => !s.power.paused);

  // Stop interrupts the agent, and leaves the dashboard answering
  await call("POST", "jobs/slow/run");
  await until("Sam working", (s) => s.agents[0].doing);
  await call("POST", "power/stop");
  const stopped = await until("stopped", (s) => s.power.paused && !s.agents[0].doing);
  expect(last(stopped, "slow")).toBe("stopped");
  expect(stopped.problems).toEqual([]);
  await expect(call("POST", "jobs/quick/run")).rejects.toThrow();

  // Restarting while stopped stays stopped
  await call("POST", "power/restart");
  expect(await daemon).toBe("restart");
  daemon = start();
  const again = await until("back", (s) => s.power.startedAt !== stopped.power.startedAt);
  expect(again.power.paused).toBe(true);

  // Start gets agents going again
  await call("POST", "power/start");
  await call("POST", "jobs/quick/run");
  await until("quick done", (s) => last(s, "quick") === "ok");

  // An answer that can't be sent, as Sam has no bot, is reported and stops nothing else
  await call("POST", "jobs/unsendable/run");
  const unsent = await until("unsendable done", (s) => last(s, "unsendable") === "failed");
  expect(unsent.problems[0].why).toContain("couldn’t be sent");
  expect((await call("GET", `activity/${unsent.jobs.find((j: any) => j.id === "unsendable").last.run}`)).reply).toBe("Done");
  await call("POST", "jobs/quick/run");
  await until("quick done again", (s) => !s.agents[0].doing && s.agents[0].last.jobId === "quick");

  // Restarting interrupts the agent too, and doesn't count as a crash
  await call("POST", "jobs/slow/run");
  await until("Sam working", (s) => s.agents[0].doing);
  await call("POST", "power/restart");
  expect(await daemon).toBe("restart");
  expect(fs.existsSync(path.join(base, "daemon.pid"))).toBe(false);
  expect(fs.existsSync(path.join(base, "crash.log"))).toBe(false);
}, 45_000);
