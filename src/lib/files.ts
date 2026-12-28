/**
 * Small file helpers shared by everything that edits TurboClaw's own files.
 */

import fs from "fs";
import path from "path";
import { createHash } from "crypto";

/**
 * Write a file in one step, so a crash never leaves half a file behind.
 * Keeps the file's permissions; new files are private to this user.
 * If the path is a symlink, the file it points to is written, not the link.
 */
export function writeFileAtomic(filePath: string, content: string): void {
  let target = filePath;
  let mode = 0o600;
  try {
    target = fs.realpathSync(filePath);
    mode = fs.statSync(target).mode & 0o777;
  } catch {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  }
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, target);
}

export function hashText(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
}

/** True when `child` is `parent` or somewhere inside it. Compares text only: resolve links first. */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** lstat that returns null when there is nothing at the path. */
export function lstatOrNull(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}
