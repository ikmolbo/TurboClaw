/**
 * Starts a program that talks JSON-RPC over its input and output, and sees that
 * it ends. What is said to it is in codex.ts and opencode.ts.
 */

import { stripVTControlCharacters } from "util";
import type { StreamingCallbacks, StreamingHandle } from "./executor";
import type { Usage } from "../lib/history";
import { estimateCost } from "../lib/limits";
import { createLogger } from "../lib/logger";

const logger = createLogger("harness");

/** How long it may take to answer anything but the request itself. */
const SETUP_TIMEOUT_MS = 90_000;
const STOP_WAIT_MS = 3000;
const COST_CHECK_MS = Number(process.env.TURBOCLAW_COST_CHECK_MS) || 10_000;

export class RpcError extends Error {
  constructor(message: string, readonly data?: any) {
    super(message);
  }
}

export interface Rpc {
  /** Resolves with the answer. Without a timeout, waits for as long as it takes. */
  call(method: string, params: unknown, timeoutMs?: number | null): Promise<any>;
  notify(method: string, params?: unknown): void;
}

/** The conversation with one harness. */
export interface Conversation {
  /** Set up, send the message and wait for the end. Throws if it fails. */
  run(): Promise<void>;
  onNotification(method: string, params: any): void;
  /** Answer something the harness asks. Undefined refuses. */
  onRequest?(method: string, params: any): unknown;
  /** Ask it to stop. False if it has nothing to stop yet. */
  interrupt(): boolean;
  usage(): Usage | undefined;
}

/** Collects what the agent writes. Its answer is the reply, or its last message if it doesn't say which that is. */
export class Messages {
  private texts = new Map<string, string>();
  private answers = new Set<string>();

  constructor(private onChunk: (chunk: string) => void) {}

  add(id: string, text: string): void {
    if (!text) return;
    const before = this.texts.get(id);
    const isNext = before === undefined && this.texts.size > 0;
    this.texts.set(id, (before ?? "") + text);
    this.onChunk(isNext ? `\n\n${text}` : text);
  }

  /** The whole text of a message, once it is finished. */
  finish(id: string, text: string, isAnswer = false): void {
    if (isAnswer) this.answers.add(id);
    const soFar = this.texts.get(id) ?? "";
    if (text.startsWith(soFar)) this.add(id, text.slice(soFar.length));
    else this.texts.set(id, text);
  }

  last(): string {
    const written = [...this.texts].filter(([, text]) => text.trim());
    const answer = written.filter(([id]) => this.answers.has(id));
    return (answer.length ? answer : written.slice(-1)).map(([, text]) => text.trim()).join("\n\n");
  }
}

export function runConversation(
  command: { name: string; args: string[]; cwd: string; env: Record<string, string | undefined>; maxCost?: { dollars: number; message: string } },
  callbacks: StreamingCallbacks,
  messages: Messages,
  start: (rpc: Rpc) => Conversation
): StreamingHandle {
  let proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  try {
    // In a process group of its own, so that everything it starts can be stopped too
    proc = Bun.spawn(command.args, { cwd: command.cwd, env: command.env, stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true });
  } catch (error) {
    queueMicrotask(() => callbacks.onError(error as Error));
    return { cancel: () => {} };
  }

  const waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  let lastId = 0;
  let stderr = "";
  let cancelled = false;
  let finished = false;

  const send = (message: object) => {
    try {
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
      proc.stdin.flush();
    } catch {
      // It has gone, which is noticed below
    }
  };

  const rpc: Rpc = {
    notify: (method, params) => send({ method, ...(params !== undefined && { params }) }),
    call: (method, params, timeoutMs = SETUP_TIMEOUT_MS) =>
      new Promise((resolve, reject) => {
        const id = ++lastId;
        const timer = timeoutMs === null ? undefined : setTimeout(() => settle(() => reject(new Error(`${command.name} didn't answer (${method})`))), timeoutMs);
        const settle = (done: () => void) => {
          clearTimeout(timer);
          if (waiting.delete(id)) done();
        };
        waiting.set(id, { resolve: (value) => settle(() => resolve(value)), reject: (error) => settle(() => reject(error)) });
        send({ id, method, params });
      }),
  };
  const conversation = start(rpc);

  const receive = (line: string) => {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return; // Not for us, such as a warning
    }
    if (!message || typeof message !== "object") return;
    try {
      if (message.method === undefined) {
        const call = waiting.get(message.id);
        if (message.error) call?.reject(new RpcError(message.error.message ?? "Unknown error", message.error.data));
        else call?.resolve(message.result);
      } else if (message.id === undefined) {
        if (!finished) conversation.onNotification(message.method, message.params ?? {});
      } else {
        const result = conversation.onRequest?.(message.method, message.params ?? {});
        send(result === undefined ? { id: message.id, error: { code: -32601, message: "Not available here" } } : { id: message.id, result });
      }
    } catch (error) {
      logger.error(`Could not handle a message from ${command.name}`, error);
    }
  };

  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-proc.pid, name);
    } catch {
      // Already gone
    }
  };

  /** Let it save its session and leave. If it won't, make it. */
  const stop = async () => {
    try {
      proc.stdin.end();
    } catch {
      // Already gone
    }
    const hasLeft = () => Promise.race([proc.exited.then(() => true), Bun.sleep(STOP_WAIT_MS).then(() => false)]);
    if (await hasLeft()) return;
    signal("SIGTERM");
    if (!(await hasLeft())) signal("SIGKILL");
  };

  // Neither of them can be given a limit, so this keeps an eye on it
  let isOverBudget = false;
  const watch = command.maxCost && setInterval(() => {
    if (finished || cancelled || estimateCost(conversation.usage()) < command.maxCost!.dollars) return;
    isOverBudget = true;
    stopEarly();
  }, COST_CHECK_MS);

  const finish = async (error?: Error) => {
    if (finished) return;
    finished = true;
    clearInterval(watch);
    await stop();
    const success = !error && !cancelled;
    if (error && !cancelled) logger.error(`${command.name} failed`, { error: error.message, stderr: stripVTControlCharacters(stderr).slice(-1000) });
    const result = {
      success,
      output: [messages.last(), isOverBudget && command.maxCost!.message].filter(Boolean).join("\n\n"),
      error: success ? undefined : isOverBudget ? "It reached the limit for one session" : cancelled ? `${command.name} was stopped before it finished` : error!.message,
      exitCode: success ? 0 : proc.exitCode || 1,
      usage: conversation.usage(),
    };
    try {
      callbacks.onComplete(result);
    } catch (thrown) {
      logger.error("Could not report the end of a run", thrown);
    }
  };

  const read = async (stream: ReadableStream<Uint8Array>, add: (text: string) => void) => {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of stream) add(decoder.decode(chunk, { stream: true }));
    } catch {
      // It has gone, and what it said so far is kept
    }
  };
  let buffer = "";
  const output = read(proc.stdout, (text) => {
    const lines = (buffer + text).split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) receive(line);
  });
  void read(proc.stderr, (text) => { stderr = (stderr + text).slice(-4000); });

  void proc.exited.then(async (code) => {
    // What it said last may still be on its way
    await Promise.race([output, Bun.sleep(1000)]);
    const reason = stripVTControlCharacters(stderr).trim().split("\n").at(-1);
    const error = new Error(`${command.name} stopped unexpectedly${reason ? `: ${reason}` : ` (code ${code})`}`);
    for (const call of [...waiting.values()]) call.reject(error);
    void finish(error);
  });

  conversation.run().then(() => finish(), (error) => finish(error instanceof Error ? error : new Error(String(error))));

  const stopEarly = () => {
    if (cancelled || finished) return;
    cancelled = true;
    if (conversation.interrupt()) setTimeout(() => void finish(), STOP_WAIT_MS).unref();
    else void finish();
  };
  return { cancel: stopEarly };
}
