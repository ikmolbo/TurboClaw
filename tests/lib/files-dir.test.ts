import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { ensureFilesDir, storedFileName, storeFile } from "../../src/lib/files";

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

test.each([
  ["Sales Report (Final).PDF", "20261228-sales-report-final.pdf"],
  ["Matt’s_café menu.v2.docx", "20261228-matts-cafe-menu-v2.docx"],
  ["20260301-invoice.pdf", "20260301-invoice.pdf"],
  ["12345678-invoice.pdf", "20261228-12345678-invoice.pdf"],
  ["報告書.pdf", "20261228-報告書.pdf"],
  ["../../etc/passwd", "20261228-passwd"],
  ["---.pdf", "20261228-file.pdf"],
  ["photo", "20261228-photo"],
])("%s is stored as %s", (name, stored) => {
  expect(storedFileName(name, new Date(2026, 11, 28))).toBe(stored);
});

test("a very long name still fits", () => {
  expect(Buffer.byteLength(storedFileName("報".repeat(300) + ".pdf"))).toBeLessThan(230);
});

test("a second file with the same name doesn't replace the first", () => {
  const paths = ["one", "two"].map((s) => storeFile(base, "20261228-photo.jpg", Buffer.from(s)));
  expect(paths.map((p) => path.basename(p))).toEqual(["20261228-photo.jpg", "20261228-photo-2.jpg"]);
  expect(paths.map((p) => fs.readFileSync(p, "utf-8"))).toEqual(["one", "two"]);
});
