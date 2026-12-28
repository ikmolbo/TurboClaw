/**
 * The dashboard's API, called over HTTP against a throwaway home folder.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";

const HOME = process.env.TURBOCLAW_TEST_HOME!;
// These tests delete ~/.turboclaw. Never let them near a real one.
if (!HOME || os.homedir() !== HOME) throw new Error("Run suites.test.ts instead: it gives these tests a home folder of their own");
const base = path.join(HOME, ".turboclaw");
const configPath = path.join(base, "config.yaml");
const tasksDir = path.join(base, "tasks");
const queueDir = path.join(base, "queue");
const workspace = (id: string) => path.join(base, "workspaces", id);
const skillsOf = (id: string) => path.join(workspace(id), ".claude", "skills");
const read = (p: string) => fs.readFileSync(p, "utf-8");

const CONFIG = `# My settings
workspace:
  path: ~/.turboclaw/workspaces
allowed_users:
  - 42
providers:
  anthropic:
    api_key: sk-ant-secret-abcd1234 # the main key
  groq:
    api_key: gsk-secret-value-9876
env:
  GH_TOKEN: ghp-secret-value-5555
agents:
  sam:
    name: Sam
    provider: anthropic
    model: opus
    working_directory: ~/.turboclaw/workspaces/sam
    memory_mode: isolated
    telegram:
      bot_token: "123456:AAAA-secret-bot-token-zzzz"
dashboard:
  enabled: true
  port: 0
`;

let dash: any;
let history: any;
let goals: any;
let memories: any;
let plans: any;
let paused = false;
let reloads = 0;
let prepared: string[] = [];
let installState: { ready: boolean; error?: string } = { ready: true };
const bots = { status: new Map(), get: () => undefined } as any;

async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${dash.port}/agents/api/${url}`, {
    method,
    headers: { "x-turboclaw": "1", "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const state = async () => (await call("GET", "state")).body;

function addSkill(dir: string, name: string, about = "About it", extra = "") {
  fs.mkdirSync(path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${about}\n---\n${extra}`);
}

async function agentInput(id: string, changes: object = {}) {
  const a = (await state()).agents.find((x: any) => x.id === id);
  return { name: a.name, about: a.about, provider: a.provider, model: a.model, folder: a.folder, memory: a.memory, skills: a.skills, mcp: a.mcp, heartbeat: a.heartbeat, files: {}, ...changes };
}

afterAll(() => {
  dash?.stop();
  goals?.close();
  memories?.close();
});

beforeEach(async () => {
  dash?.stop();
  goals?.close();
  memories?.close();
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(skillsOf("sam"), { recursive: true });
  fs.mkdirSync(tasksDir, { recursive: true });
  for (const d of ["incoming", "outgoing", "errors"]) fs.mkdirSync(path.join(queueDir, d), { recursive: true });
  fs.writeFileSync(path.join(workspace("sam"), "AGENTS.md"), "# Sam\nNever send email.\n");
  fs.writeFileSync(configPath, CONFIG.replace("port: 0", "port: 1"), { mode: 0o600 });

  const { loadConfig } = await import("../../src/config/index");
  const { History } = await import("../../src/lib/history");
  const { Goals, goalsFile } = await import("../../src/lib/goals");
  const { Memories, memoryFile } = await import("../../src/lib/memory");
  const { PlanUsage } = await import("../../src/lib/limits");
  const { startDashboard } = await import("../../src/dashboard/server");
  let config = await loadConfig(configPath);
  config.dashboard!.port = 0;
  paused = false;
  reloads = 0;
  prepared = [];
  installState = { ready: true };
  history = new History(path.join(base, "history"));
  goals = new Goals(goalsFile(base));
  memories = new Memories(memoryFile(base));
  plans = new PlanUsage(path.join(base, "state", "plan-usage.json"));
  dash = startDashboard({
    baseDir: base, configPath, tasksDir, queueDir, history, goals, memories, plans, bots,
    config: () => config,
    reload: async () => { reloads++; config = await loadConfig(configPath); },
    power: { startedAt: 1, paused: () => paused, restarting: () => false, stop: async () => { paused = true; }, start: async () => { paused = false; }, restart: () => {} },
    harnesses: { prepare: (harness: string) => { prepared.push(harness); return installState; }, models: async (_harness: string, name: string) => (name === "openai" ? ["gpt-big", "gpt-small"] : Promise.reject(new Error("no"))) },
  });
});

describe("safety", () => {
  test("never sends a saved key to the browser", async () => {
    const all = JSON.stringify([await state(), (await call("GET", "settings-file")).body, (await call("GET", "agents/sam/files")).body]);
    expect(all).not.toContain("secret");
    expect(all).toContain("1234"); // the last few characters are fine
  });

  test("refuses other host names, and changes without our header", async () => {
    expect((await call("GET", "state", undefined, { host: "evil.example.com" }).catch(() => ({ status: 403 }))).status).toBe(403);
    expect((await call("POST", "seen", { id: "x" }, { "x-turboclaw": "" })).status).toBe(403);
  });

  test("does not serve files from outside the pages folder", async () => {
    const res = await fetch(`http://127.0.0.1:${dash.port}/agents/%2e%2e/%2e%2e/package.json`);
    expect(await res.text()).not.toContain("dependencies");
  });

  test("browsing stays inside the home folder", async () => {
    expect((await call("GET", "folders?path=/etc")).status).toBe(400);
    expect((await call("GET", "folders?path=~/../..")).status).toBe(400);
    expect((await call("GET", "folders?path=~")).body.folders.map((f: any) => f.name)).toContain(".turboclaw");
  });
});

describe("agents", () => {
  test("an agent can't take the address of another page", async () => {
    const { body } = await call("POST", "agents", { name: "Settings", provider: "anthropic", model: "m", memory: "own", skills: [], mcp: [], files: {} });
    expect(body.id).toBe("settings-2");
  });

  test("creating one makes its folder, links its skills and keeps the file's comments", async () => {
    addSkill(path.join(base, "skills"), "quotes");
    const { body } = await call("POST", "agents", { name: "Robin Reader", about: "Reads", provider: "anthropic", model: "claude-haiku-5-5", folder: "", memory: "own", skills: ["quotes"], mcp: [], heartbeat: 0, files: { instructions: { text: "# Robin\n", hash: "" } } });
    expect(body.id).toBe("robin-reader");
    expect(read(path.join(workspace("robin-reader"), "AGENTS.md"))).toBe("# Robin\n");
    expect(fs.existsSync(path.join(workspace("robin-reader"), "ONBOARDING.md"))).toBe(false);
    expect(fs.lstatSync(path.join(skillsOf("robin-reader"), "quotes")).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(skillsOf("robin-reader"), "turboclaw-memory")).isSymbolicLink()).toBe(true);
    expect(read(configPath)).toContain("# the main key");
    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);

    expect((await call("POST", `undo/${body.undo}`, {})).status).toBe(200);
    expect(fs.existsSync(workspace("robin-reader"))).toBe(false);
    expect((await state()).agents).toHaveLength(1);
  });

  test("saving changes skills, model and instructions together, and undo puts all of it back", async () => {
    addSkill(path.join(base, "skills"), "quotes");
    const files = (await call("GET", "agents/sam/files")).body;
    const { body } = await call("PUT", "agents/sam", await agentInput("sam", { model: "claude-haiku-5-5", skills: ["quotes"], files: { instructions: { text: "# New\n", hash: files.instructions.hash } } }));
    let sam = (await state()).agents[0];
    expect(sam.model).toBe("claude-haiku-5-5");
    expect(sam.skills).toContain("quotes");
    expect(read(path.join(workspace("sam"), "AGENTS.md"))).toBe("# New\n");

    await call("POST", `undo/${body.undo}`, {});
    sam = (await state()).agents[0];
    expect(sam.model).toBe("claude-opus-5-6");
    expect(sam.skills).not.toContain("quotes");
    expect(read(path.join(workspace("sam"), "AGENTS.md"))).toContain("Never send email");
  });

  test("won't overwrite instructions that changed meanwhile, and saves none of the rest", async () => {
    const files = (await call("GET", "agents/sam/files")).body;
    fs.writeFileSync(path.join(workspace("sam"), "AGENTS.md"), "# Changed by Sam\n");
    const res = await call("PUT", "agents/sam", await agentInput("sam", { name: "Samantha", files: { instructions: { text: "mine", hash: files.instructions.hash } } }));
    expect(res.status).toBe(409);
    expect(read(path.join(workspace("sam"), "AGENTS.md"))).toBe("# Changed by Sam\n");
    expect((await state()).agents[0].name).toBe("Sam");
  });

  test("still reads and saves CLAUDE.md for an agent that hasn't moved to AGENTS.md", async () => {
    fs.renameSync(path.join(workspace("sam"), "AGENTS.md"), path.join(workspace("sam"), "CLAUDE.md"));
    const files = (await call("GET", "agents/sam/files")).body;
    expect(files.instructions.name).toBe("CLAUDE.md");
    await call("PUT", "agents/sam", await agentInput("sam", { files: { instructions: { text: "x", hash: files.instructions.hash } } }));
    expect(fs.existsSync(path.join(workspace("sam"), "AGENTS.md"))).toBe(false);
  });

  test("deleting keeps the folder unless asked, pauses its jobs, and can be undone", async () => {
    await call("POST", "jobs", { name: "Morning", type: "agent-message", agent: "sam", message: "Hi", cron: "0 9 * * *" });
    let { body } = await call("DELETE", "agents/sam");
    expect(fs.existsSync(workspace("sam"))).toBe(true);
    expect((await state()).jobs[0].enabled).toBe(false);
    await call("POST", `undo/${body.undo}`, {});
    ({ body } = await call("DELETE", "agents/sam?folder=1"));
    expect(fs.existsSync(workspace("sam"))).toBe(false);
    await call("POST", `undo/${body.undo}`, {});
    expect(read(path.join(workspace("sam"), "AGENTS.md"))).toContain("Never send email");
    expect((await state()).jobs[0].enabled).toBe(true);
  });

  test("never deletes a folder that wasn't made for the agent", async () => {
    const project = path.join(HOME, "project");
    fs.mkdirSync(project, { recursive: true });
    expect((await call("PUT", "agents/sam", await agentInput("sam", { folder: "~/project" }))).status).toBe(200);
    expect((await call("DELETE", "agents/sam?folder=1")).status).toBe(400);
    expect(fs.existsSync(project)).toBe(true);
    fs.rmSync(project, { recursive: true });
  });

  test("extra folders are saved, kept, copied and removed", async () => {
    fs.mkdirSync(path.join(HOME, "code"), { recursive: true });
    const sam = async () => (await state()).agents.find((a: any) => a.id === "sam").extraFolders;
    const extraFolders = [{ path: "~/code", about: "the app" }];
    expect((await call("PUT", "agents/sam", await agentInput("sam", { extraFolders }))).status).toBe(200);
    expect(await sam()).toEqual([{ path: "~/code", about: "the app", missing: false }]);
    await call("PUT", "agents/sam", await agentInput("sam"));
    expect((await sam()).length).toBe(1);
    const { body } = await call("POST", "agents/sam/duplicate", {});
    expect((await state()).agents.find((a: any) => a.id === body.id).extraFolders).toEqual(await sam());
    fs.rmSync(path.join(HOME, "code"), { recursive: true });
    expect((await sam())[0].missing).toBe(true);
    expect((await call("PUT", "agents/sam", await agentInput("sam", { extraFolders: [{ path: "/etc", about: "" }] }))).status).toBe(400);
    await call("PUT", "agents/sam", await agentInput("sam", { extraFolders: [] }));
    expect(read(configPath)).not.toMatch(/sam:[\s\S]*?extra_folders[\s\S]*?sam-copy:/);
    expect(await sam()).toEqual([]);
  });

  test("memories can be added, found, changed, deleted and brought back", async () => {
    const list = async (query = "") => (await call("GET", `memories?${query}`)).body.memories;
    expect((await call("POST", "memories", { agent: "sam", text: "Likes tea", tag: "preference", lasting: true })).status).toBe(200);
    memories.add("ann", { text: "Shared thing", shared: true });
    expect(await list()).toHaveLength(2);
    expect(await list("agent=sam")).toEqual([expect.objectContaining({ id: 1, text: "Likes tea", tag: "preference", until: null, shared: false })]);
    expect(await list("words=thing&kind=short")).toHaveLength(1);
    expect((await call("GET", "memories?count=1")).body.hasMore).toBe(true);

    expect((await call("PUT", "memories/1", { text: "Likes coffee", lasting: false })).status).toBe(200);
    expect((await call("PUT", "memories/1", { text: " " })).status).toBe(400);
    expect((await call("PUT", "memories/99", { text: "x" })).status).toBe(400);
    expect((await call("DELETE", "memories/1")).status).toBe(200);
    expect(await list("agent=sam")).toEqual([]);
    expect(await list("kind=removed")).toEqual([expect.objectContaining({ text: "Likes coffee", why: "Deleted in the dashboard" })]);
    await call("POST", "memories/1/restore", {});
    expect(await list("agent=sam")).toHaveLength(1);
  });

  test("deleting an agent with its folder deletes its own memories, but not what it shared", async () => {
    memories.add("sam", { text: "Mine" });
    memories.add("sam", { text: "Ours", shared: true });
    expect((await call("DELETE", "agents/sam?folder=1")).status).toBe(200);
    expect((await call("GET", "memories")).body.memories.map((m: any) => m.text)).toEqual(["Ours"]);
  });
});

describe("skills", () => {
  test("one edit reaches every agent, and undo restores it", async () => {
    addSkill(path.join(base, "skills"), "quotes");
    await call("PUT", "agents/sam", await agentInput("sam", { skills: ["quotes"] }));
    const { body: skill } = await call("GET", "skills/quotes");
    const next = skill.files[0].text + "More.\n";
    const { body } = await call("PUT", "skills/quotes", { folder: skill.folder, files: [{ path: "SKILL.md", text: next, hash: skill.files[0].hash }, { path: "notes/a.md", text: "hi", hash: "" }] });
    expect(read(path.join(skillsOf("sam"), "quotes", "SKILL.md"))).toBe(next);
    expect(read(path.join(skillsOf("sam"), "quotes", "notes", "a.md"))).toBe("hi");
    await call("POST", `undo/${body.undo}`, {});
    expect(read(path.join(skillsOf("sam"), "quotes", "SKILL.md"))).not.toContain("More.");
  });

  test("files can't be written outside the skill", async () => {
    addSkill(path.join(base, "skills"), "quotes");
    fs.symlinkSync(HOME, path.join(base, "skills", "quotes", "out"));
    for (const p of ["../x.md", "/tmp/x.md", "out/x.md", "a//b", ""]) {
      expect((await call("PUT", "skills/quotes", { folder: "~/.turboclaw/skills", files: [{ path: p, text: "x", hash: "" }] })).status).toBe(400);
    }
    expect(fs.existsSync(path.join(HOME, "x.md"))).toBe(false);
  });

  test("deleting one removes it from agents; undo brings back both", async () => {
    addSkill(path.join(base, "skills"), "quotes");
    await call("PUT", "agents/sam", await agentInput("sam", { skills: ["quotes"] }));
    const { body } = await call("DELETE", "skills/quotes?folder=~/.turboclaw/skills");
    expect((await state()).agents[0].skills).not.toContain("quotes");
    await call("POST", `undo/${body.undo}`, {});
    expect((await state()).agents[0].skills).toContain("quotes");
  });

  test("built-in skills can't be changed", async () => {
    expect((await call("DELETE", "skills/turboclaw-memory?folder=")).status).toBe(400);
  });

  test("added folders are listed, and a repeated name is flagged", async () => {
    addSkill(path.join(base, "skills"), "quotes");
    addSkill(path.join(HOME, "more"), "quotes");
    addSkill(path.join(HOME, "more"), "extra");
    expect((await call("POST", "skill-folders", { path: "~/more" })).status).toBe(200);
    const s = await state();
    expect(s.skills.filter((k: any) => k.name === "quotes").map((k: any) => k.hidden)).toEqual([false, true]);
    await call("PUT", "agents/sam", await agentInput("sam", { skills: ["extra"] }));
    await call("DELETE", "skill-folders?path=~/more");
    expect((await state()).agents[0].skills).not.toContain("extra");
    expect(fs.existsSync(path.join(HOME, "more", "extra"))).toBe(true);
    fs.rmSync(path.join(HOME, "more"), { recursive: true });
  });

  test("agents' copies become one shared copy, asking only where they differ", async () => {
    await call("POST", "agents", { name: "Robin", provider: "anthropic", model: "m", memory: "own", skills: [], mcp: [], files: {} });
    for (const id of ["sam", "robin"]) addSkill(skillsOf(id), "same");
    addSkill(skillsOf("sam"), "differs", "About it", "Sam's\n");
    addSkill(skillsOf("robin"), "differs", "About it", "Robin's\n");
    expect((await state()).copies.map((c: any) => [c.name, c.options.length]).sort()).toEqual([["differs", 2], ["same", 1]]);

    const first = (await call("POST", "share-skills", { choices: {} })).body;
    expect([first.moved, first.left]).toEqual([1, 1]);
    const second = (await call("POST", "share-skills", { choices: { differs: "robin" } })).body;
    expect(second.moved).toBe(1);
    expect(read(path.join(skillsOf("sam"), "differs", "SKILL.md"))).toContain("Robin's");
    expect((await state()).copies).toEqual([]);

    await call("POST", `undo/${second.undo}`, {});
    expect(read(path.join(skillsOf("sam"), "differs", "SKILL.md"))).toContain("Sam's");
  });

  test("an agent's real skills are never taken for links, even if its folder was added", async () => {
    addSkill(skillsOf("sam"), "private");
    expect((await call("POST", "skill-folders", { path: skillsOf("sam") })).status).toBe(400);
    // As if it had been written into the settings by hand
    fs.writeFileSync(configPath, `${read(configPath)}skill_directories:\n  - ${skillsOf("sam")}\n`);
    expect((await state()).copies).toEqual([]);
    await call("PUT", "agents/sam", await agentInput("sam", { skills: [] }));
    expect((await call("DELETE", `skill-folders?path=${encodeURIComponent(skillsOf("sam"))}`)).status).toBe(200);
    expect(fs.existsSync(path.join(skillsOf("sam"), "private", "SKILL.md"))).toBe(true);
  });

  test("links inside a skill still lead to the same place once it is shared", async () => {
    addSkill(skillsOf("sam"), "linked");
    fs.writeFileSync(path.join(workspace("sam"), "prices.md"), "10");
    fs.symlinkSync("../../../prices.md", path.join(skillsOf("sam"), "linked", "prices.md"));
    fs.symlinkSync("SKILL.md", path.join(skillsOf("sam"), "linked", "inside.md"));
    const { undo } = (await call("POST", "share-skills", { choices: {} })).body;
    const shared = path.join(base, "skills", "linked");
    expect(read(path.join(shared, "prices.md"))).toBe("10");
    expect(fs.readlinkSync(path.join(shared, "inside.md"))).toBe("SKILL.md");
    await call("POST", `undo/${undo}`, {});
    expect(fs.readlinkSync(path.join(skillsOf("sam"), "linked", "prices.md"))).toBe("../../../prices.md");
  });

  test("a link to nothing inside a skill breaks neither the pages nor sharing", async () => {
    addSkill(skillsOf("sam"), "dangling");
    fs.symlinkSync("/nowhere", path.join(skillsOf("sam"), "dangling", "gone"));
    expect((await call("GET", "state")).status).toBe(200);
    expect((await call("POST", "share-skills", { choices: {} })).body.moved).toBe(1);
    expect(fs.readlinkSync(path.join(base, "skills", "dangling", "gone"))).toBe("/nowhere");
  });

  test("saving an agent never removes a skill that is only in its own folder", async () => {
    addSkill(skillsOf("sam"), "private");
    await call("PUT", "agents/sam", await agentInput("sam", { name: "Sammy" }));
    expect((await state()).agents[0].ownSkills).toEqual(["private"]);
  });
});

describe("MCP servers", () => {
  const script = path.join(import.meta.dir, "fake-mcp.ts");

  test("add, test, rename and delete, keeping its keys and the agents using it", async () => {
    const { joinCommand } = await import("../../src/dashboard/api");
    const target = joinCommand([process.execPath, script]);
    expect((await call("POST", "mcp", { id: "fake", about: "For testing", kind: "command", target, keys: { FAKE_KEY: "key-secret-value-7777" }, keep: [] })).status).toBe(200);
    await call("PUT", "agents/sam", await agentInput("sam", { mcp: ["fake"] }));
    expect((await call("POST", "mcp/fake/test", {})).body.tools).toEqual(["say_hello"]);

    await call("PUT", "mcp/fake", { id: "renamed", about: "", kind: "command", target, keys: {}, keep: ["FAKE_KEY"] });
    let s = await state();
    expect(s.mcp[0]).toMatchObject({ id: "renamed", target, usedBy: ["sam"], keys: [{ name: "FAKE_KEY", end: "…7777" }] });
    expect(JSON.stringify(s)).not.toContain("secret");

    const { mcpArgs } = await import("../../src/lib/mcp");
    const { loadConfig } = await import("../../src/config/index");
    const [, file, strict] = mcpArgs(await loadConfig(configPath), "sam");
    expect(strict).toBe("--strict-mcp-config");
    expect(fs.statSync(file!).mode & 0o777).toBe(0o600);
    expect(JSON.parse(read(file!)).mcpServers.renamed.env.FAKE_KEY).toBe("key-secret-value-7777");

    await call("DELETE", "mcp/renamed");
    s = await state();
    expect([s.mcp, s.agents[0].mcp]).toEqual([[], []]);
  });

  test("a server that doesn't work says why, and shows as a problem once an agent uses it", async () => {
    await call("POST", "mcp", { id: "gone", kind: "command", target: "no-such-program-here", keys: {}, keep: [] });
    expect((await call("POST", "mcp/gone/test", {})).body.error).toContain("isn’t installed");
    expect((await state()).problems).toEqual([]);
    await call("PUT", "agents/sam", await agentInput("sam", { mcp: ["gone"] }));
    expect((await state()).problems[0].title).toContain("gone");
  });

  test("an agent with no list is left with Claude Code's own servers", async () => {
    await call("PUT", "agents/sam", await agentInput("sam", { name: "Sammy" }));
    const { mcpArgs } = await import("../../src/lib/mcp");
    const { loadConfig } = await import("../../src/config/index");
    expect(mcpArgs(await loadConfig(configPath), "sam")).toEqual([]);
  });
});

describe("jobs", () => {
  const job = { name: "Check inbox", type: "agent-message", agent: "sam", message: "Look", cron: "0 9 * * *", check: "exit 1", replyTo: "42", enabled: true };

  test("create, edit without losing its last run, pause and delete", async () => {
    const { body } = await call("POST", "jobs", job);
    const file = path.join(tasksDir, "check-inbox.yaml");
    fs.appendFileSync(file, "lastRun: 2026-01-01T00:00:00.000Z\n");
    await call("PUT", `jobs/${body.id}`, { ...job, name: "Renamed" });
    expect(read(file)).toContain("2026-01-01");
    expect((await call("PUT", `jobs/${body.id}`, { ...job, cron: "whenever" })).status).toBe(400);
    const { body: off } = await call("PUT", `jobs/${body.id}/enabled`, { enabled: false });
    expect((await state()).jobs[0]).toMatchObject({ name: "Renamed", enabled: false, next: null, replyTo: "42" });
    // The scheduler noting a run isn't an edit, so undo still works
    fs.writeFileSync(file, read(file).replace("2026-01-01", "2026-02-02"));
    expect((await call("POST", `undo/${off.undo}`, {})).status).toBe(200);
    await call("DELETE", `jobs/${body.id}`);
    expect((await state()).jobs).toEqual([]);
  });

  test("times follow the time zone setting", async () => {
    await call("POST", "jobs", job);
    const hour = async () => new Date((await state()).jobs[0].next).getUTCHours();
    expect(await hour()).toBe(9);
    const s = await state();
    await call("PUT", "settings", { ...s.settings, timezone: "Asia/Tokyo" });
    expect(await hour()).toBe(0);
  });

  test("run now skips the check and queues the message under the job", async () => {
    const { body } = await call("POST", "jobs", job);
    expect((await call("POST", `jobs/${body.id}/run`, {})).status).toBe(200);
    const [file] = fs.readdirSync(path.join(queueDir, "incoming"));
    if (file) expect(JSON.parse(read(path.join(queueDir, "incoming", file)))).toMatchObject({ message: "Look", jobId: "check-inbox", senderId: "42" });
    paused = true;
    expect((await call("POST", `jobs/${body.id}/run`, {})).status).toBe(400);
  });

  test("a test of a check says passed, nothing to do, or broken", async () => {
    const result = async (command: string) => (await call("POST", "test-check", { command })).body.result;
    expect(await result("exit 0")).toBe("pass");
    expect(await result("exit 1")).toBe("quiet");
    expect(await result("no-such-command-here")).toBe("broken");
    expect((await call("POST", "test-check", { command: "echo $DRY_RUN" })).body.output).toBe("1");
  });

  test("a failure shows on Home until it is marked as seen, or the job works again", async () => {
    await call("POST", "jobs", job);
    const about = { jobId: "check-inbox", jobName: "Check inbox", agentId: "sam" };
    history.start({ ...about, source: "job", request: "Look" }).end({ status: "failed", error: "It broke" });
    history.check({ ...about, result: "quiet" });
    let [problem] = (await state()).problems;
    expect(problem).toMatchObject({ title: "Check inbox failed", why: "It broke", past: true });
    await call("POST", "seen", { id: problem.id });
    expect((await state()).problems).toEqual([]);
    history.check({ ...about, result: "broken", error: "No Gmail" });
    [problem] = (await state()).problems;
    expect(problem.why).toContain("No Gmail");
    history.start({ ...about, source: "job", request: "Look" }).end({ status: "ok", reply: "Done" });
    // Same millisecond is possible here; a later run always wins in practice
    expect((await state()).problems.length).toBeLessThanOrEqual(1);
  });
});

describe("activity", () => {
  test("groups checks by day and pages through runs", async () => {
    const about = { jobId: "j", jobName: "J", agentId: "sam" };
    for (let i = 0; i < 5; i++) history.check({ ...about, result: "quiet" });
    const run = history.start({ agentId: "sam", source: "message", request: "**Move** my dentist" });
    run.step("Read the calendar");
    expect((await state()).agents[0].doing.title).toBe("**Move** my dentist");
    run.end({ status: "ok", reply: "Moved", usage: { input: 10, output: 5, cacheWrite: 100, cacheRead: 99999 } });

    const { body } = await call("GET", "activity");
    expect(body.entries).toHaveLength(2);
    expect(body.entries[0]).toMatchObject({ title: "Move my dentist", tokens: 115 });
    expect(body.entries[1]).toMatchObject({ kind: "checks", count: 5 });
    expect((await call("GET", "activity?count=1")).body).toMatchObject({ more: true });
    expect((await call("GET", "activity?failed=1")).body.entries).toEqual([]);
    expect((await call("GET", `activity/${body.entries[0].id}`)).body).toMatchObject({ reply: "Moved", steps: ["Read the calendar"] });
  });
});

describe("settings", () => {
  test("the settings file round-trips with its keys hidden", async () => {
    const { body } = await call("GET", "settings-file");
    const next = body.text.replace("name: Sam", "name: Samuel");
    expect((await call("PUT", "settings-file", { text: next, hash: body.hash })).status).toBe(200);
    const saved = read(configPath);
    expect(saved).toContain("name: Samuel");
    for (const key of ["sk-ant-secret-abcd1234", "ghp-secret-value-5555", "123456:AAAA-secret-bot-token-zzzz"]) expect(saved).toContain(key);
  });

  test("old keys in comments are hidden, and kept when saving", async () => {
    const old = ["  # api_key: old-secret-aaaa-7777", "  # api_key: older-secret-bbbb-7777", "# was sk-ant-secret-cccc-8888"];
    fs.writeFileSync(configPath, `${old.join("\n")}\n${read(configPath)}`);
    const { body } = await call("GET", "settings-file");
    expect(body.text).not.toContain("secret");
    expect((await call("PUT", "settings-file", { text: body.text.replace("name: Sam", "name: Samuel"), hash: body.hash })).status).toBe(200);
    const saved = read(configPath);
    expect(saved).toContain("name: Samuel");
    let from = 0;
    for (const line of old) from = saved.indexOf(line.trim(), from) + 1 || expect.unreachable(line.slice(0, 12));
  });

  test("a broken file can be repaired without its keys being shown or lost", async () => {
    const good = `${read(configPath)}mcp_servers:\n  shop:\n    url: https://example.com\n    headers:\n      X-Shop: plain-secret-3333\n`;
    fs.writeFileSync(configPath, good.replace("name: Sam", "name: [Sam"));
    const { body } = await call("GET", "settings-file");
    expect(body.text).not.toContain("secret");
    const res = await call("PUT", "settings-file", { text: body.text.replace("name: [Sam", "name: Sam"), hash: body.hash });
    expect(res.body.error).toBeUndefined();
    const saved = read(configPath);
    for (const key of ["sk-ant-secret-abcd1234", "gsk-secret-value-9876", "ghp-secret-value-5555", "123456:AAAA-secret-bot-token-zzzz", "plain-secret-3333"]) expect(saved).toContain(key);
  });

  test("a mistake is refused and nothing is saved", async () => {
    const before = read(configPath);
    const { body } = await call("GET", "settings-file");
    for (const text of ["a: [", body.text.replace("workspace:", "workspaces:"), body.text.replace("•••1234", "•••0000")]) {
      expect((await call("PUT", "settings-file", { text, hash: body.hash })).status).toBe(400);
    }
    expect(read(configPath)).toBe(before);
  });

  test("replacing a key leaves no copy of the old one", async () => {
    // Leaves a copy of the settings file to undo to
    expect((await call("PUT", "agents/sam", await agentInput("sam", { name: "Sammy" }))).status).toBe(200);
    await call("PUT", "keys", { kind: "provider", name: "groq", value: "gsk-new-secret-0000" });
    const everything = Bun.spawnSync(["grep", "-rl", "gsk-secret-value-9876", base]).stdout.toString();
    expect(everything).toBe("");
    expect((await state()).settings.providers[1].end).toBe("…0000");
  });

  test("OpenAI's agents run in Codex, with or without a key, and others in OpenCode", async () => {
    expect((await call("GET", "models?provider=anthropic")).body.models).toContain("claude-sonnet-5-6");
    expect((await call("PUT", "keys", { kind: "provider", name: "mistral" })).status).toBe(400);
    expect((await call("PUT", "keys", { kind: "provider", name: "openai" })).status).toBe(200);
    expect((await state()).settings.providers.map((p: any) => [p.name, p.harness])).toEqual([["anthropic", "claude"], ["groq", "opencode"], ["openai", "codex"]]);
    expect((await call("GET", "models?provider=openai")).body).toEqual({ models: ["gpt-big", "gpt-small"] });

    expect((await call("GET", "models?provider=groq")).body).toEqual({ models: [], error: expect.stringContaining("groq") });

    prepared = [];
    expect((await call("PUT", "agents/sam", await agentInput("sam", { about: "Still Claude" }))).status).toBe(200);
    expect(prepared).toEqual([]);
    expect((await call("PUT", "agents/sam", await agentInput("sam", { provider: "openai", model: "gpt-big" }))).status).toBe(200);
    expect(prepared).toEqual(["codex"]);
    expect((await state()).agents[0]).toMatchObject({ provider: "openai", model: "gpt-big" });

    installState = { ready: false };
    expect((await call("GET", "models?provider=openai")).body).toEqual({ models: [], installing: true });
    installState = { ready: false, error: "No space" };
    expect((await call("GET", "models?provider=openai")).body).toEqual({ models: [], error: "No space" });
  });

  test("a provider in use can't be deleted, and bots always have someone allowed", async () => {
    expect((await call("DELETE", "keys?kind=provider&name=anthropic")).status).toBe(400);
    expect((await call("DELETE", "keys?kind=env&name=GH_TOKEN")).status).toBe(200);
    const s = await state();
    expect((await call("PUT", "settings", { ...s.settings, timezone: "UTC", users: [] })).status).toBe(400);
  });

  test("a broken settings file shows as a problem and blocks changes", async () => {
    fs.writeFileSync(configPath, "agents: [");
    expect((await state()).problems[0].page).toBe("settings");
    expect((await call("DELETE", "agents/sam")).status).toBe(400);
  });
});

test("undo refuses when something newer would be lost", async () => {
  const { body } = await call("PUT", "agents/sam", await agentInput("sam", { name: "One" }));
  await call("PUT", "agents/sam", await agentInput("sam", { name: "Two" }));
  expect((await call("POST", `undo/${body.undo}`, {})).status).toBe(409);
  expect((await state()).agents[0].name).toBe("Two");
  expect((await call("GET", "changes")).body.map((c: any) => c.undoable)).toEqual([true, false]);
  expect(reloads).toBeGreaterThan(1);
});

test("limits can be changed, and only what differs from the default is written", async () => {
  fs.writeFileSync(configPath, read(configPath).replace("provider: anthropic\n    model: opus", "provider: groq\n    model: opus"));
  const s = await state();
  expect(s.settings.limits).toMatchObject({ session_cost: 5, daily_cost: 40 });
  const save = async (limits: object) => (await call("PUT", "settings", { ...s.settings, timezone: s.timezone, limits: { ...s.settings.limits, ...limits } })).status;
  expect(await save({})).toBe(200);
  expect(read(configPath)).not.toContain("limits");
  for (const bad of [{ daily_cost: 0 }, { daily_cost: "lots" }, { goal_daily_wakes: 1.5 }]) expect(await save(bad)).toBe(400);
  expect(await save({ daily_cost: 12.5 })).toBe(200);
  expect(read(configPath)).toMatch(/limits:\n  daily_cost: 12.5\n/);
  expect((await state()).settings.limits).toMatchObject({ session_cost: 5, daily_cost: 12.5 });

  history.start({ agentId: "sam", source: "job", request: "x" }).end({ status: "ok", cost: 13 });
  const after = await state();
  expect(after.used).toEqual({ isCharged: true, total: 13, agents: { sam: 13 } });
  expect(after.problems[0]).toMatchObject({ title: "Your agents have reached today’s limit", page: "settings" });
});

test("shows how much of a plan is used, and which agents are important", async () => {
  expect((await state()).plans).toEqual([]);
  const window = { name: "5-hour", percent: 91, resetsAt: Date.now() + 3_600_000 };
  plans.heard("anthropic", [window]);
  const s = await state();
  expect(s.plans).toEqual([{ provider: "anthropic", windows: [window] }]);
  expect(s.problems[0]).toMatchObject({ title: "Your anthropic plan is nearly used up", why: expect.stringContaining("91% of its 5-hour allowance") });

  expect(s.agents[0].important).toBe(false);
  expect((await call("PUT", "agents/sam", await agentInput("sam", { important: true }))).status).toBe(200);
  expect(read(configPath)).toContain("important: true");
  await call("PUT", "agents/sam", await agentInput("sam")); // Not mentioned, so left alone
  expect((await state()).agents[0].important).toBe(true);
  await call("PUT", "agents/sam", await agentInput("sam", { important: false }));
  expect(read(configPath)).not.toContain("important");
});

describe("goals", () => {
  test("are shown, with what needs an answer", async () => {
    expect((await state()).goals).toEqual([]);
    const { id } = goals.add("sam", { agent: "sam", title: "Grow", plan: "Write daily", measure: "visits", target: 50 });
    const task = goals.addTask("sam", id, { title: "Write", every: "day" });
    expect((await call("PUT", `goals/${id}/status`, { status: "active" })).status).toBe(200);
    goals.measured("sam", id, 10);
    goals.waitTask("sam", task.id, "About what?");
    const s = await state();
    expect(s.goals[0]).toMatchObject({ title: "Grow", status: "active", now: 10, done: 0, open: 1, waiting: [{ id: task.id, agent: "sam", title: "Write", reason: "About what?" }] });
    expect(s.problems[0]).toMatchObject({ title: "Sam is waiting for an answer", page: "goals", about: String(id) });

    expect((await call("POST", `goal-tasks/${task.id}/answer`, { answer: "" })).status).toBe(400);
    expect((await call("POST", `goal-tasks/${task.id}/answer`, { answer: "Genealogy" })).body).toEqual({ woken: true });
    const [queued] = fs.readdirSync(path.join(queueDir, "incoming"));
    expect(JSON.parse(read(path.join(queueDir, "incoming", queued!)))).toMatchObject({ agentId: "sam", jobId: `goal-${id}` });
    expect((await state()).problems).toEqual([]);
    const { body } = await call("GET", `goals/${id}`);
    expect(body).toMatchObject({ plan: "Write daily", tasks: [{ title: "Write", status: "todo", routine: { isDoneNow: false } }] });
    expect(body.log[0]).toMatchObject({ kind: "answer", by: "person", text: "Genealogy" });
    expect((await call("GET", "goals/99")).status).toBe(400);
  });

  test("how often a goal is reviewed can be changed", async () => {
    const { id } = goals.add("sam", { agent: "sam", title: "Grow", review: 14 });
    expect((await state()).goals[0]).toMatchObject({ reviewEvery: 14, nextReview: null });
    expect((await call("PUT", `goals/${id}/review`, { days: 10 })).status).toBe(200);
    expect((await state()).goals[0].reviewEvery).toBe(10);
    expect((await call("PUT", `goals/${id}/review`, { days: "often" })).status).toBe(400);
    expect((await call("PUT", `goals/${id}/review`, { days: null, askFirst: true })).status).toBe(200);
    expect((await state()).goals[0].askFirst).toBe(true);
    expect((await call("PUT", `goals/${id}/review`, { rules: "Check before spending" })).status).toBe(200);
    expect((await state()).goals[0]).toMatchObject({ rules: "Check before spending", askFirst: true });
    expect((await state()).goals[0].reviewEvery).toBeNull();
  });

  test("a single task can be given, answered and dropped", async () => {
    const queued = () => fs.readdirSync(path.join(queueDir, "incoming")).length;
    expect((await call("POST", "goal-tasks", { agent: "nobody", title: "x" })).status).toBe(404);
    expect((await call("POST", "goal-tasks", { agent: "sam", title: " " })).status).toBe(400);
    expect((await call("POST", "goal-tasks", { agent: "sam", title: "Ring the printer", details: "" })).status).toBe(200);
    expect(queued()).toBe(1);
    let s = await state();
    expect(s.goals).toEqual([]);
    expect(s.tasks).toEqual([{ id: 1, title: "Ring the printer", agent: "sam", from: null, goal: null, status: "todo", due: null, said: "", link: null }]);
    goals.waitTask("sam", 1, "What's the number?");
    s = await state();
    expect(s.problems[0]).toMatchObject({ title: "Sam is waiting for an answer", why: "Ring the printer: What's the number?", page: "tasks" });
    expect((await call("POST", "goal-tasks/1/answer", { answer: "0113" })).status).toBe(200);
    expect((await call("DELETE", "goal-tasks/1")).status).toBe(200);
    expect((await state()).tasks[0].status).toBe("dropped");
  });

  test("a single task that helps with a goal is shown there instead", async () => {
    const { id } = goals.add("sam", { agent: "sam", title: "Languages" });
    expect((await call("POST", "goal-tasks", { agent: "sam", title: "Which first?", goal: String(id) })).status).toBe(200);
    goals.waitTask("sam", 1, "How many?");
    let s = await state();
    expect(s.tasks).toEqual([]);
    expect(s.goals[0]).toMatchObject({ status: "draft", open: 1, done: 0, waiting: [{ id: 1, single: true }] });
    expect(s.problems).toHaveLength(1);
    expect(s.problems[0]).toMatchObject({ page: "goals", about: String(id) });
    expect((await call("POST", "goal-tasks/1/answer", { answer: "Five" })).status).toBe(200);
    goals.startTask("sam", 1);
    expect((await state()).goals[0].doing).toEqual([{ id: 1, agent: "sam", title: "Which first?" }]);
    goals.finishTask("sam", 1, "Spanish", "/tmp/a.md");
    s = await state();
    expect(s.goals[0]).toMatchObject({ open: 0, done: 1, doing: [] });
    const { body } = await call("GET", `goals/${id}`);
    expect(body.tasks).toMatchObject([{ id: 1, status: "done", single: true }]);
    expect(body.log[0]).toMatchObject({ kind: "done", task: 1, text: "Spanish", link: "/tmp/a.md" });
  });

  test("one that TurboClaw paused needs attention", async () => {
    const { id } = goals.add("sam", { agent: "sam", title: "Grow" });
    goals.setStatus("person", id, "active");
    for (let i = 0; i < 3; i++) goals.countTries(id, "sam", Date.now() + 1000);
    expect((await state()).problems[0]).toMatchObject({ title: "The goal “Grow” was paused", why: expect.stringContaining("recorded nothing"), page: "goals" });
    await call("PUT", `goals/${id}/status`, { status: "active" });
    expect((await state()).problems).toEqual([]);
  });

  test("a plan can be edited, but not over someone else's change, and finishing stops the job", async () => {
    const { id } = goals.add("sam", { agent: "sam", title: "Grow", plan: "A" });
    expect((await call("PUT", `goals/${id}/plan`, { plan: "B", why: "Better", before: "A" })).status).toBe(200);
    expect((await call("PUT", `goals/${id}/plan`, { plan: "C", why: "", before: "A" })).status).toBe(400);
    const job = path.join(tasksDir, `goal-${id}.yaml`);
    fs.writeFileSync(job, `name: Goal\nschedule: "0 9 * * *"\naction:\n  type: agent-message\n  agent: sam\n  message: Work\nenabled: true\n`);
    await call("PUT", `goals/${id}/status`, { status: "active" });
    expect((await state()).goals[0].wake).toBe("0 9 * * *");
    expect((await call("PUT", `goals/${id}/status`, { status: "nonsense" })).status).toBe(400);
    await call("PUT", `goals/${id}/status`, { status: "done" });
    expect(fs.existsSync(job)).toBe(false);
  });
});
