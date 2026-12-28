#!/usr/bin/env bun
/** Stands in for `opencode acp` in the tests, as fake-codex.ts does for Codex. */
import { Database } from "bun:sqlite";
import fs from "fs";
import os from "os";
import path from "path";

const log = path.join(os.homedir(), "requests.log");
const known = path.join(os.homedir(), "threads.json");
const load = (): string[] => (fs.existsSync(known) ? JSON.parse(fs.readFileSync(known, "utf-8")) : []);
const send = (message: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");

/** The real one keeps what each answer used here. */
const data = path.join(os.homedir(), ".local", "share", "opencode");
fs.mkdirSync(data, { recursive: true });
const db = new Database(path.join(data, "opencode.db"));
db.run("CREATE TABLE IF NOT EXISTS message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)");
const answered = (session: string) =>
  db.run("INSERT INTO message VALUES (?, ?, ?, ?)", [crypto.randomUUID(), session, Date.now(), JSON.stringify({ role: "assistant", tokens: { input: 60, output: 5, reasoning: 2, cache: { read: 40, write: 0 } } })]);

if (process.argv[2] === "models") {
  console.log("groq/big-model\ngroq/whisper-large\ngroq/maker/small-model");
  process.exit(0);
}

let waiting: number | undefined;
for await (const line of console) {
  const { id, method, params } = JSON.parse(line);
  if (!method) continue;
  fs.appendFileSync(log, JSON.stringify({ method, params, key: process.env.TURBOCLAW_PROVIDER_KEY, agent: process.env.TURBOCLAW_AGENT_ID, config: JSON.parse(process.env.OPENCODE_CONFIG_CONTENT!), args: process.argv.slice(2) }) + "\n");
  const reply = (result: object) => send({ id, result });
  const update = (sessionId: string, u: object) => send({ method: "session/update", params: { sessionId, update: u } });

  if (method === "session/new") {
    const sessionId = `ses-${load().length + 1}`;
    fs.writeFileSync(known, JSON.stringify([...load(), sessionId]));
    reply({ sessionId });
  } else if (method === "session/resume") {
    if (load().includes(params.sessionId)) {
      update(params.sessionId, { sessionUpdate: "agent_message_chunk", messageId: "old", content: { type: "text", text: "said before" } });
      reply({});
    } else send({ id, error: { code: -32603, message: "Session not found" } });
  } else if (method === "session/prompt") {
    const text: string = params.prompt[0].text;
    if (text === "wait") {
      waiting = id;
      continue;
    }
    if (text === "fail") {
      send({ id, error: { code: -32603, message: "Internal error: Invalid key" } });
      continue;
    }
    const { sessionId } = params;
    const say = (messageId: string, words: string) => update(sessionId, { sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text: words } });
    say("a", "Looking.");
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: "t", title: "bash", status: "pending", rawInput: {} });
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "t", title: "List files", status: "in_progress", rawInput: { command: "ls -l", description: "List files" } });
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "t", title: "List files", status: "completed", rawInput: { command: "ls -l", description: "List files" } });
    answered(sessionId);
    say("b", "All ");
    say("b", "done.");
    answered(sessionId);
    reply({ stopReason: "end_turn", usage: { inputTokens: 60, outputTokens: 7, cachedReadTokens: 40 } });
  } else if (method === "session/cancel") {
    if (waiting !== undefined) send({ id: waiting, result: { stopReason: "cancelled" } });
  } else if (id !== undefined) reply({});
}
