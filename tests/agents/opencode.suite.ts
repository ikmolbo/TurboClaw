/** Agents that run in OpenCode, with a stand-in for it. */
import { beforeEach, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { executePrompt, executePromptStreaming, type ExecutionResult, type ToolUseEvent } from "../../src/agents/executor";
import { listModels } from "../../src/agents/models";

const HOME = process.env.TURBOCLAW_TEST_HOME!;
if (!HOME || os.homedir() !== HOME) throw new Error("Run harness.test.ts instead: it gives these tests a home folder of their own");

const program = path.join(HOME, "bin", "opencode");
const workspace = path.join(HOME, "sam");
const log = path.join(HOME, "requests.log");
const config: any = {
  env: { SHARED: "value" }, providers: { groq: { api_key: "gsk-secret" } },
  mcp_servers: { notes: { command: "notes-server", args: ["--x"], env: { NOTES_KEY: "n" } } },
  agents: { sam: { name: "Sam", provider: "groq", model: "maker/small-model", working_directory: workspace, mcp_servers: ["notes"] } },
};
const requests = (method: string): any[] => fs.readFileSync(log, "utf-8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.method === method);

function run(message: string, sessionId: string, isNewSession: boolean, cancelWhen?: () => boolean): Promise<{ result: ExecutionResult; chunks: string; tools: ToolUseEvent[] }> {
  return new Promise((resolve, reject) => {
    let chunks = "";
    const tools: ToolUseEvent[] = [];
    const handle = executePromptStreaming(workspace, message, {
      onChunk: (c) => { chunks += c; }, onToolUse: (t) => tools.push(t), onComplete: (result) => resolve({ result, chunks, tools }), onError: reject,
    }, { agentId: "sam", config, sessionId, isNewSession });
    if (cancelWhen) {
      const timer = setInterval(() => {
        if (!cancelWhen()) return;
        clearInterval(timer);
        handle.cancel();
      }, 10);
    }
  });
}

beforeEach(() => {
  for (const name of fs.readdirSync(HOME)) fs.rmSync(path.join(HOME, name), { recursive: true, force: true });
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dir, "fake-opencode.ts")}" "$@"\n`, { mode: 0o755 });
});

test("reports the reply, tools and all the tokens as Claude does", async () => {
  const { result, chunks, tools } = await run("hello", "s1", true);
  expect(result).toEqual({ success: true, output: "All done.", error: undefined, exitCode: 0, usage: { input: 120, output: 14, cacheWrite: 0, cacheRead: 80 } });
  expect(chunks).toBe("Looking.\n\nAll done.");
  expect(tools).toEqual([{ name: "Bash", input: { command: "ls -l", description: "List files" } }]);
});

test("gives OpenCode the agent's settings, with the key only in a variable", async () => {
  await run("hello", "s1", true);
  const { config: settings, key, agent, args } = requests("session/prompt")[0];
  expect(settings).toMatchObject({ model: "groq/maker/small-model", enabled_providers: ["groq"], share: "disabled", permission: { "*": "allow", question: "deny" } });
  expect(settings.mcp).toEqual({ notes: expect.objectContaining({ type: "local", command: ["notes-server", "--x"], environment: { NOTES_KEY: "n" } }) });
  expect(fs.readFileSync(settings.instructions[0], "utf-8")).toContain("sam");
  expect({ key, agent, args }).toEqual({ key: "gsk-secret", agent: "sam", args: ["acp"] });
  expect(JSON.stringify(settings)).not.toContain("gsk-secret");
});

test("carries on with the same conversation, or afresh if it has gone", async () => {
  await run("hello", "s1", true);
  const { result, chunks } = await run("and again", "s1", false);
  expect(requests("session/resume")[0].params.sessionId).toBe("ses-1");
  expect(chunks).not.toContain("said before");
  expect(result.usage?.input).toBe(120);
  fs.rmSync(path.join(HOME, "threads.json"));
  expect((await run("again", "s1", false)).result.success).toBe(true);
  expect(requests("session/new")).toHaveLength(2);
});

test("says why it failed, and can be stopped", async () => {
  expect((await run("fail", "s1", true)).result).toMatchObject({ success: false, error: "Invalid key" });
  const isWaiting = () => requests("session/prompt").some((r) => r.params.prompt[0].text === "wait");
  expect((await run("wait", "s2", true, isWaiting)).result).toMatchObject({ success: false, error: "OpenCode was stopped before it finished" });
  expect(await executePrompt(workspace, "hello", { agentId: "sam", config, sessionId: "s3", isNewSession: true })).toMatchObject({ success: true, output: "All done." });
});

test("lists models from OpenCode, or from the provider if it has an address", async () => {
  expect(await listModels("opencode", program, "groq", { api_key: "k" })).toEqual(["big-model", "maker/small-model"]);
  let auth: string | null = null;
  const server = Bun.serve({ port: 0, fetch: (req) => {
    auth = req.headers.get("authorization");
    return new URL(req.url).pathname === "/v1/models" ? Response.json({ data: [{ id: "z" }, { id: "a" }, { id: "text-embedding" }] }) : new Response("no", { status: 404 });
  } });
  try {
    expect(await listModels("opencode", program, "mine", { api_key: "k", base_url: `http://127.0.0.1:${server.port}/v1/` })).toEqual(["a", "z"]);
    expect(auth as string | null).toBe("Bearer k");
    await expect(listModels("opencode", program, "mine", { base_url: `http://127.0.0.1:${server.port}/wrong` })).rejects.toThrow("404");
  } finally {
    server.stop(true);
  }
});
