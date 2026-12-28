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
case "$*" in
  *slow*) exec sleep 60;;
  *stubborn*) trap "" TERM; while :; do sleep 1; done;;
  *leaves*) sleep 300 & echo $! > "$HOME/left.pid";;
  *killed*) kill -9 $$;;
esac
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
job("leaves", "leaves");
job("killed", "killed");
job("stubborn", "stubborn");
const command = (name: string, action: string) =>
  fs.writeFileSync(path.join(base, "tasks", `${name}.yaml`), `name: ${name}\nschedule: "0 0 1 1 *"\naction: {type: command, ${action}}\nenabled: true\n`);
command("backup", `command: "sleep 61; touch ${HOME}/carried-on"`);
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

  // A program Claude leaves running doesn't keep the agent busy
  await call("POST", "jobs/leaves/run");
  await until("leaves done", (s) => !s.agents[0].doing && last(s, "leaves") === "ok");
  process.kill(Number(fs.readFileSync(path.join(HOME, "left.pid"), "utf-8")));

  // Claude being killed is a failure, not an empty answer
  await call("POST", "jobs/killed/run");
  await until("killed done", (s) => last(s, "killed") === "failed");

  // Stop ends jobs' commands, and a Claude that ignores being asked
  await call("POST", "jobs/backup/run");
  await call("POST", "jobs/stubborn/run");
  await until("both working", (s) => s.agents[0].doing);
  await Bun.sleep(500);
  await call("POST", "power/stop");
  const both = await until("both stopped", (s) => !s.agents[0].doing && last(s, "backup") === "stopped");
  expect(last(both, "stubborn")).toBe("stopped");
  expect(fs.existsSync(path.join(HOME, "carried-on"))).toBe(false);
  expect(Bun.spawnSync(["pgrep", "-f", "^sleep 61$"]).stdout.toString()).toBe("");
  await call("POST", "power/start");

  // Restarting interrupts the agent too, and doesn't count as a crash
  await call("POST", "jobs/slow/run");
  await until("Sam working", (s) => s.agents[0].doing);
  await call("POST", "power/restart");
  expect(await daemon).toBe("restart");
  expect(fs.existsSync(path.join(base, "daemon.pid"))).toBe(false);
  expect(fs.existsSync(path.join(base, "crash.log"))).toBe(false);
}, 45_000);

test("Stop reaches heartbeats, and a stopped check doesn't go on to its command", async () => {
  const { handleMessage } = await import("../../src/daemon/index");
  const { loadConfig } = await import("../../src/config/index");
  const { History } = await import("../../src/lib/history");
  const { executeTask } = await import("../../src/scheduler/index");
  const { stopCommands } = await import("../../src/lib/processes");

  const activeExecutions = new Map<string, any>();
  const interruptedAgents = new Set<string>();
  const history = new History(path.join(HOME, "heartbeat-history"));
  const beat = handleMessage(
    { channel: "telegram", sender: "heartbeat", senderId: "42", agentId: "sam", message: "slow", timestamp: Date.now(), messageId: "hb" } as any,
    await loadConfig(path.join(base, "config.yaml")),
    { queueDir: path.join(base, "queue"), resetDir: path.join(base, "reset"), activeExecutions, interruptedAgents, history } as any,
  );
  for (let i = 0; i < 50 && !activeExecutions.size; i++) await Bun.sleep(50);
  interruptedAgents.add("sam");
  activeExecutions.get("sam").handle.cancel();
  await beat;
  expect((history.all()[0] as any).status).toBe("stopped");
  expect(activeExecutions.size).toBe(0);

  const marker = path.join(HOME, "after-check");
  const checked = executeTask({ name: "x", schedule: "* * * * *", enabled: true, action: { type: "command", condition: "sleep 62; true", command: `touch ${marker}` } } as any);
  await Bun.sleep(300);
  stopCommands();
  expect((await checked).skipped).toBe(true);
  expect(fs.existsSync(marker)).toBe(false);
}, 20_000);

test("while stopped, a dashboard that can't open its address runs no jobs and keeps trying", async () => {
  fs.mkdirSync(path.join(base, "state"), { recursive: true });
  fs.writeFileSync(path.join(base, "state", "stopped"), "");
  const marker = path.join(HOME, "ran-while-stopped");
  fs.writeFileSync(path.join(base, "tasks", "due.yaml"), `name: due\nschedule: "* * * * *"\naction: {type: command, command: "touch ${marker}"}\nenabled: true\n`);
  const taken = Bun.serve({ port, hostname: "127.0.0.1", fetch: () => new Response("taken") });
  let ended = false;
  const daemon = start().then((r) => { ended = true; return r; });
  await Bun.sleep(1500);
  expect(ended).toBe(false);
  expect(fs.existsSync(marker)).toBe(false);
  taken.stop(true);
  process.emit("SIGTERM");
  await daemon;
}, 20_000);
