/** Agents that run in Codex, with a stand-in for it. */
import { beforeEach, describe, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { codexModels } from "../../src/agents/codex";
import { executePrompt, executePromptStreaming, type ExecutionResult, type McpStatuses, type ToolUseEvent } from "../../src/agents/executor";
import type { PlanWindow } from "../../src/lib/limits";
import { ensureHarness, findHarness, installCommand, prepareHarness } from "../../src/agents/harness";

const HOME = process.env.TURBOCLAW_TEST_HOME!;
if (!HOME || os.homedir() !== HOME) throw new Error("Run harness.test.ts instead: it gives these tests a home folder of their own");

const FAKE = path.join(import.meta.dir, "fake-codex.ts");
const program = path.join(HOME, "bin", "codex");
const workspace = path.join(HOME, "sam");
const log = path.join(HOME, "requests.log");

function config(provider: object = { api_key: "sk-secret" }): any {
  return {
    env: { SHARED: "value" }, providers: { openai: provider, anthropic: {} },
    mcp_servers: { notes: { command: "notes-server", args: ["--x"], env: { NOTES_KEY: "n" } }, old: { url: "https://old.example.com", type: "sse" } },
    agents: { sam: { name: "Sam", provider: "openai", model: "gpt-big", working_directory: workspace, mcp_servers: ["notes", "old"] } },
  };
}
const requests = (method: string): any[] => fs.readFileSync(log, "utf-8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.method === method);

interface Outcome { plan: PlanWindow[]; result: ExecutionResult; chunks: string; tools: ToolUseEvent[]; mcp: McpStatuses }
function run(message: string, sessionId: string, isNewSession: boolean, settings = config(), cancelWhen?: () => boolean): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    let chunks = "", mcp: McpStatuses = [], plan: PlanWindow[] = [];
    const tools: ToolUseEvent[] = [];
    const handle = executePromptStreaming(workspace, message, {
      onChunk: (c) => { chunks += c; }, onToolUse: (t) => tools.push(t), onMcpStatus: (m) => { mcp = m; }, onPlanUsage: (p) => { plan = p; },
      onComplete: (result) => resolve({ result, chunks, tools, mcp, plan }), onError: reject,
    }, { agentId: "sam", config: settings, sessionId, isNewSession });
    if (cancelWhen) {
      const timer = setInterval(() => {
        if (!cancelWhen()) return;
        clearInterval(timer);
        handle.cancel();
      }, 10);
    }
  });
}

/** Stands in for `bun add -g`. */
function fakeBun(script: string): string {
  const file = path.join(HOME, "fake-bun");
  fs.writeFileSync(file, `#!/bin/sh\necho "$@" >> ${HOME}/installs.log\n${script}\n`, { mode: 0o755 });
  return file;
}

beforeEach(() => {
  for (const name of fs.readdirSync(HOME)) fs.rmSync(path.join(HOME, name), { recursive: true, force: true });
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.mkdirSync(path.join(workspace, ".claude", "skills"), { recursive: true });
  fs.writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
});

describe("running an agent", () => {
  test("reports the reply, tools, servers and tokens as Claude does", async () => {
    const { result, chunks, tools, mcp, plan } = await run("hello", "s1", true);
    expect(plan).toEqual([{ name: "5-hour", percent: 31, resetsAt: 1_800_000_000_000 }]);
    expect(result).toEqual({ success: true, output: "All done.", error: undefined, exitCode: 0, usage: { input: 120, output: 14, cacheWrite: 0, cacheRead: 80 } });
    expect(chunks).toBe("Looking.\n\nAll done.");
    expect(tools).toEqual([{ name: "Bash", input: { command: "ls -l" } }]);
    expect(mcp).toEqual([{ name: "old", status: "failed" }, { name: "notes", status: "connected" }]);
  });

  test("tells Codex about the agent, and keeps the key out of its arguments and messages", async () => {
    await run("hello", "s1", true);
    const [start] = requests("thread/start");
    expect(start.params).toMatchObject({ model: "gpt-big", modelProvider: "turboclaw", cwd: workspace, approvalPolicy: "never", sandbox: "danger-full-access" });
    expect(start.params.developerInstructions).toContain("sam");
    expect(start.params.config.mcp_servers).toEqual({ notes: expect.objectContaining({ command: "notes-server", args: ["--x"], env: { SHARED: "value", NOTES_KEY: "n" }, default_tools_approval_mode: "approve" }) });
    expect(requests("skills/extraRoots/set")[0].params.extraRoots).toEqual([path.join(workspace, ".claude", "skills")]);
    expect(start).toMatchObject({ key: "sk-secret", agent: "sam", args: ["app-server"] });
    expect(JSON.stringify(start.params)).not.toContain("sk-secret");
  });

  test("carries on with the same conversation, without counting its tokens again", async () => {
    await run("hello", "s1", true);
    const { result } = await run("and again", "s1", false);
    expect(requests("thread/resume")[0].params.threadId).toBe("thread-1");
    expect(requests("thread/start")).toHaveLength(1);
    expect(result.usage?.input).toBe(120);
  });

  test("carries on with a copy after the sign-in changes, and afresh if the conversation has gone", async () => {
    await run("hello", "s1", true);
    fs.writeFileSync(path.join(HOME, "threads.json"), JSON.stringify({ "thread-1": "openai" }));
    expect((await run("again", "s1", false)).result.success).toBe(true);
    expect(requests("thread/fork")[0].params.threadId).toBe("thread-1");
    await run("again", "s1", false);
    expect(requests("thread/resume").at(-1).params.threadId).toBe("thread-2");

    fs.rmSync(path.join(HOME, "threads.json"));
    expect((await run("again", "s1", false)).result.success).toBe(true);
    expect(requests("thread/start")).toHaveLength(2);
  });

  test("says why it failed", async () => {
    expect((await run("fail", "s1", true)).result).toMatchObject({ success: false, error: "Incorrect API key provided" });
    expect((await run("crash", "s2", true)).result).toMatchObject({ success: false, error: "Codex stopped unexpectedly: it all went wrong" });
    expect((await run("hello", "s3", true, config({}))).result.error).toContain("Codex is not logged in");
  });

  test("can be stopped", async () => {
    const isWaiting = () => fs.existsSync(log) && requests("turn/start").length > 0;
    const { result } = await run("wait", "s1", true, config(), isWaiting);
    expect(result).toMatchObject({ success: false, error: "Codex was stopped before it finished" });
  });

  test("works for heartbeats and jobs, which don't stream", async () => {
    expect(await executePrompt(workspace, "hello", { agentId: "sam", config: config(), sessionId: "s1", isNewSession: true })).toMatchObject({ success: true, output: "All done." });
  });

  test("lists the models, the default one first", async () => {
    expect(await codexModels(program)).toEqual(["gpt-big", "gpt-small"]);
  });
});

describe("installing Codex", () => {
  const installed = () => path.join(HOME, ".bun", "bin", "codex");
  const installs = () => fs.readFileSync(path.join(HOME, "installs.log"), "utf-8").trim().split("\n");
  beforeEach(() => fs.rmSync(program));

  test("installs it once, however many agents are waiting", async () => {
    const bun = fakeBun(`sleep 0.2; mkdir -p "$BUN_INSTALL/bin"; touch "$BUN_INSTALL/bin/codex"`);
    expect(findHarness("codex")).toBeUndefined();
    expect(prepareHarness("codex", bun)).toEqual({ ready: false });
    expect(await Promise.all([ensureHarness("codex", bun), ensureHarness("codex", bun)])).toEqual([installed(), installed()]);
    expect(installs()).toEqual([installCommand("codex").replace("bun ", "")]);
    expect(prepareHarness("codex", bun)).toEqual({ ready: true });
  });

  test("says why it couldn't, and only tries again when asked", async () => {
    const bun = fakeBun(`echo "error: no space left" >&2; exit 1`);
    await expect(ensureHarness("codex", bun)).rejects.toThrow("Codex could not be installed (no space left)");
    expect(prepareHarness("codex", bun).error).toContain("no space left");
    expect(installs()).toHaveLength(1);
    await expect(ensureHarness("codex", bun)).rejects.toThrow("no space left");
    expect(installs()).toHaveLength(2);
  });
});
