#!/usr/bin/env bun
/**
 * Stands in for `codex app-server` in the tests. What it is sent goes in
 * requests.log in the home folder, and the message decides what it does.
 */
import fs from "fs";
import os from "os";
import path from "path";

const log = path.join(os.homedir(), "requests.log");
const threads = path.join(os.homedir(), "threads.json");
const load = (): Record<string, string> => (fs.existsSync(threads) ? JSON.parse(fs.readFileSync(threads, "utf-8")) : {});
const send = (message: object) => process.stdout.write(JSON.stringify(message) + "\n");
const notify = (method: string, params: object) => send({ method, params });

let turns = 0;
let thread = "";
for await (const line of console) {
  const { id, method, params } = JSON.parse(line);
  if (!method) continue;
  fs.appendFileSync(log, JSON.stringify({ method, params, key: process.env.TURBOCLAW_PROVIDER_KEY, agent: process.env.TURBOCLAW_AGENT_ID, args: process.argv.slice(2) }) + "\n");
  const reply = (result: object) => send({ id, result });
  const fail = (message: string) => send({ id, error: { code: -32600, message } });
  const start = (from?: string) => {
    thread = `thread-${Object.keys(load()).length + 1}`;
    fs.writeFileSync(threads, JSON.stringify({ ...load(), [thread]: params.modelProvider }));
    reply({ thread: { id: thread, forkedFromId: from } });
  };
  const usage = (turnId: string) => notify("thread/tokenUsage/updated", { threadId: thread, turnId, tokenUsage: { last: { inputTokens: 100, cachedInputTokens: 40, outputTokens: 7 } } });

  if (method === "account/read") reply({ account: null, requiresOpenaiAuth: true });
  else if (method === "model/list") reply({ data: [{ model: "gpt-small", isDefault: false }, { model: "gpt-big", isDefault: true }] });
  else if (method === "thread/start") start();
  else if (method === "thread/fork") start(params.threadId);
  else if (method === "thread/resume") {
    const provider = load()[params.threadId];
    if (!provider) fail(`no rollout found for thread id ${params.threadId}`);
    else if (provider !== params.modelProvider) fail(`Cannot change this thread's model provider from \`${provider}\` to \`${params.modelProvider}\` on resume.`);
    else {
      thread = params.threadId;
      usage("an-older-turn");
      reply({ thread: { id: thread } });
    }
  } else if (method === "turn/start") {
    const turnId = `turn-${++turns}`;
    const text: string = params.input[0].text;
    const at = { threadId: thread, turnId };
    reply({ turn: { id: turnId } });
    if (text === "crash") {
      console.error("it all went wrong");
      process.exit(3);
    }
    if (text === "wait") continue;
    if (text === "fail") {
      notify("turn/completed", { threadId: thread, turn: { id: turnId, status: "failed", error: { message: "Incorrect API key provided" } } });
      continue;
    }
    notify("mcpServer/startupStatus/updated", { threadId: thread, name: "notes", status: "ready" });
    notify("account/rateLimits/updated", { rateLimits: { limitId: "codex", primary: { usedPercent: 31, windowDurationMins: 300, resetsAt: 1_800_000_000 }, secondary: null } });
    notify("item/started", { ...at, item: { type: "commandExecution", id: "c", command: "/bin/bash -c 'ls -l'", commandActions: [{ type: "unknown", command: "ls -l" }] } });
    usage(turnId);
    notify("item/completed", { ...at, item: { type: "agentMessage", id: "a", text: "Looking.", phase: "commentary" } });
    notify("item/agentMessage/delta", { ...at, itemId: "b", delta: "All " });
    notify("item/agentMessage/delta", { ...at, itemId: "b", delta: "done." });
    notify("item/agentMessage/delta", { threadId: "a-helper", turnId, itemId: "z", delta: "not for you" });
    notify("item/completed", { ...at, item: { type: "agentMessage", id: "b", text: "All done.", phase: "final_answer" } });
    usage(turnId);
    notify("turn/completed", { threadId: thread, turn: { id: turnId, status: "completed" } });
  } else if (method === "turn/interrupt") {
    reply({});
    notify("turn/completed", { threadId: thread, turn: { id: params.turnId, status: "interrupted" } });
  } else if (id !== undefined) reply({});
}
