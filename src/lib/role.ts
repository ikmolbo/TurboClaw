/** ROLE.md: what an agent does and what to give it. The agent is told it, and its colleagues can read it. */

import fs from "fs";
import path from "path";

/** So that one long file can't crowd out everything else an agent is told. */
const MAX_LENGTH = 8000;

export const rolePath = (workspace: string) => path.join(workspace, "ROLE.md");

/** Empty if there isn't one, or it hasn't been filled in. */
export function readRole(workspace: string): string {
  try {
    const text = fs.readFileSync(rolePath(workspace), "utf-8").replace(/<!--[\s\S]*?-->/g, "").trim();
    // Only headings: nobody has written anything yet
    if (!text.split("\n").some((line) => line.trim() && !line.startsWith("#"))) return "";
    return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}\n… (the rest is in ROLE.md)` : text;
  } catch {
    return "";
  }
}
