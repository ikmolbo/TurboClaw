import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { ensureFilesDir } from "../../src/lib/files";

let base: string;
beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), "files-dir-")); });
afterEach(() => fs.rmSync(base, { recursive: true }));

test("creates files/, ignored by git", () => {
  expect(ensureFilesDir(base)).toBe(path.join(base, "files"));
  expect(fs.readFileSync(path.join(base, "files", ".gitignore"), "utf-8")).toBe("*\n");
});

test("leaves an existing folder or link alone", () => {
  const target = path.join(base, "elsewhere");
  fs.mkdirSync(target);
  fs.symlinkSync(target, path.join(base, "files"));
  expect(ensureFilesDir(base)).toBe(path.join(base, "files"));
  expect(fs.readdirSync(target)).toEqual([]);
});

test("gives null when there is no workspace, or files isn't a folder", () => {
  expect(ensureFilesDir(path.join(base, "missing"))).toBeNull();
  fs.writeFileSync(path.join(base, "files"), "");
  expect(ensureFilesDir(base)).toBeNull();
});
