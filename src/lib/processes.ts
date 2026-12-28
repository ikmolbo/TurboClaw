/**
 * Shell commands run for jobs and their checks.
 */

type Proc = Bun.Subprocess<any, "pipe", "pipe">;

/** After a command ends, how long to wait for output from anything it left running. */
export const DRAIN_MS = 2000;

const running = new Set<Proc>();
const stopped = new WeakSet<Proc>();

async function readInto(stream: ReadableStream<Uint8Array>, add: (text: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  try {
    for await (const chunk of stream) add(decoder.decode(chunk, { stream: true }));
  } catch {
    // The command is gone, and what it said so far is kept
  }
}

export interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** Ended by stopCommands(). */
  stopped: boolean;
  /** Ended by a signal, such as when it took too long. */
  killed: boolean;
}

/**
 * Run a shell command to its end. A program it leaves in the background may
 * keep the output open for ever, so that isn't waited for.
 */
export async function runShell(command: string, options: { env?: Record<string, string | undefined>; timeout?: number; stoppable?: boolean } = {}): Promise<ShellResult> {
  const proc: Proc = Bun.spawn(["sh", "-c", command], { stdout: "pipe", stderr: "pipe", env: options.env, timeout: options.timeout });
  if (options.stoppable) running.add(proc);
  let stdout = "";
  let stderr = "";
  const output = Promise.all([readInto(proc.stdout, (t) => { stdout += t; }), readInto(proc.stderr, (t) => { stderr += t; })]);
  try {
    const exitCode = await proc.exited;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([output, new Promise((resolve) => { timer = setTimeout(resolve, DRAIN_MS); })]);
    clearTimeout(timer);
    return { stdout, stderr, exitCode, stopped: stopped.has(proc), killed: proc.signalCode !== null };
  } finally {
    running.delete(proc);
  }
}

/** Everything a process started, and everything those started. */
function descendants(pid: number): number[] {
  let table = "";
  try {
    table = Bun.spawnSync(["ps", "-axo", "pid=,ppid="]).stdout.toString();
  } catch {
    return []; // No ps: only the shell itself gets stopped
  }
  const rows = table.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const found = [pid];
  for (const parent of found) for (const [child, of] of rows) if (of === parent) found.push(child!);
  return found.slice(1);
}

/** Stop the jobs' commands and checks that are running now. */
export function stopCommands(): void {
  for (const proc of running) {
    stopped.add(proc);
    const children = descendants(proc.pid);
    // The shell first, or it would go on to its next command
    proc.kill("SIGKILL");
    for (const pid of children) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Already gone
      }
    }
  }
}
