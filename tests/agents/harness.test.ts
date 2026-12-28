import { describe, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { codexToolUses } from "../../src/agents/codex";
import { opencodeToolUse } from "../../src/agents/opencode";
import { harnessFor } from "../../src/agents/harness";
import { Messages } from "../../src/agents/session-runner";
import { isNewToClaude, nativeSession, saveNativeSession } from "../../src/lib/harness-sessions";

/** Like the dashboard's tests, these need a home folder of their own. */
test.each(["codex", "opencode"])("agents in %s", async (suite) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "turboclaw-agents-")));
  try {
    const { OPENAI_API_KEY: _key, BUN_INSTALL: _bun, CODEX_HOME: _codex, XDG_DATA_HOME: _data, ...env } = process.env;
    const proc = Bun.spawn([process.execPath, "test", path.join(import.meta.dir, `${suite}.suite.ts`)], {
      // Nothing else on the path, so that a real one is never found
      env: { ...env, HOME: home, PATH: `${home}/bin:/usr/bin:/bin`, TURBOCLAW_TEST_HOME: home },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited, new Response(proc.stdout).text()]);
    if (code !== 0) console.error(out);
    expect(code).toBe(0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

describe("harnessFor", () => {
  test.each([
    ["anthropic", {}, "claude"],
    ["openai", {}, "codex"],
    ["openai", { api_key: "k", base_url: "https://api.openai.com/v1" }, "codex"],
    ["work", { base_url: "https://eu.api.openai.com/v1" }, "codex"],
    ["openai", { base_url: "http://localhost:8080/v1" }, "codex"],
    ["openai", { base_url: "https://example.com/anthropic" }, "claude"],
    ["groq", { api_key: "k" }, "opencode"],
    ["zai", { base_url: "https://api.z.ai/api/anthropic" }, "claude"],
    ["fake", { base_url: "https://evil.example.com/https://api.openai.com/" }, "opencode"],
    ["work", { base_url: "https://gateway.example.com", harness: "codex" }, "codex"],
    ["openai", { harness: "claude" }, "claude"],
  ] as const)("%s %o runs in %s", (name, provider, harness) => {
    expect(harnessFor(name, provider)).toBe(harness);
  });
});

describe("Messages", () => {
  const collect = () => {
    let shown = "";
    return { messages: new Messages((c) => { shown += c; }), shown: () => shown };
  };

  test("the reply is the answer, not what was said on the way", () => {
    const { messages, shown } = collect();
    messages.add("a", "Look");
    messages.finish("a", "Looking.");
    messages.finish("b", "The answer.", true);
    messages.finish("c", "Tidying up.");
    expect(messages.last()).toBe("The answer.");
    expect(shown()).toBe("Looking.\n\nThe answer.\n\nTidying up.");
  });

  test("or the last message, if none is marked as the answer", () => {
    const { messages } = collect();
    messages.finish("a", "First.");
    messages.finish("b", "Second.");
    messages.finish("c", " ");
    expect(messages.last()).toBe("Second.");
  });
});

test("tools go by the names Claude uses", () => {
  const command = (action: object) => ({ type: "commandExecution", command: "bash -c x", commandActions: [action] });
  expect(codexToolUses(command({ type: "read", command: "cat a", name: "a", path: "/w/a" }))).toEqual([{ name: "Read", input: { file_path: "/w/a" } }]);
  expect(codexToolUses(command({ type: "search", command: "rg x", query: "x" }))).toEqual([{ name: "Grep", input: { pattern: "x" } }]);
  expect(codexToolUses({ type: "fileChange", changes: [{ path: "/w/new", kind: { type: "add" } }, { path: "/w/old", kind: { type: "update" } }] }).map((u) => u.name)).toEqual(["Write", "Edit"]);
  expect(codexToolUses({ type: "mcpToolCall", server: "notes", tool: "add", arguments: { a: 1 } })).toEqual([{ name: "mcp__notes__add", input: { a: 1 } }]);
  expect(codexToolUses({ type: "reasoning" })).toEqual([]);

  expect(opencodeToolUse("read", { filePath: "/w/a" })).toEqual({ name: "Read", input: { file_path: "/w/a" } });
  expect(opencodeToolUse("apply_patch", { patchText: "*** Begin Patch\n*** Update File: b.ts\n" })).toEqual({ name: "Edit", input: { file_path: "b.ts" } });
  expect(opencodeToolUse("my_notes_add", { a: 1 }, ["my.notes"])).toEqual({ name: "mcp__my.notes__add", input: { a: 1 } });
});

test("a conversation is remembered in each harness when an agent changes between them", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "turboclaw-sessions-"));
  const file = path.join(dir, "sessions.json");
  try {
    // Only ever in Claude Code: nothing is written, and it goes by TurboClaw's own word
    expect(isNewToClaude("a", true, file)).toBe(true);
    expect(isNewToClaude("a", false, file)).toBe(false);
    expect(fs.existsSync(file)).toBe(false);

    saveNativeSession("codex", "a", "thread-a", false, file);
    expect(nativeSession("codex", "a", file)).toBe("thread-a");
    expect(isNewToClaude("a", false, file)).toBe(false);

    // Started in Codex, so Claude Code has to be told to create it, once
    saveNativeSession("codex", "b", "thread-b", true, file);
    expect(isNewToClaude("b", false, file)).toBe(true);
    expect(isNewToClaude("b", false, file)).toBe(false);
    expect(nativeSession("codex", "b", file)).toBe("thread-b");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
