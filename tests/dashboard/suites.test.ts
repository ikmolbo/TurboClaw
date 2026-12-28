import { expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * The home folder can't be changed once a process is running, and these tests
 * must never see the real one, so they run in a process of their own.
 */
test.each(["api", "power", "bots"])("dashboard: %s", async (suite) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "turboclaw-dash-")));
  try {
    const proc = Bun.spawn([process.execPath, "test", path.join(import.meta.dir, `${suite}.suite.ts`)], {
      env: { ...process.env, HOME: home, PATH: `${home}/bin:${process.env.PATH}`, TURBOCLAW_TEST_HOME: home },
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
