/** The weekly job that asks agents to tidy their memories. */

import fs from "fs";
import path from "path";
import * as yaml from "yaml";
import { writeFileAtomic } from "./files";

/** It is made once. After that it's the person's to change or delete, and it isn't made again. */
export function ensureTidyJob(tasksDir: string, marker: string): void {
  if (fs.existsSync(marker)) return;
  writeFileAtomic(path.join(tasksDir, "tidy-memories.yaml"), yaml.stringify({
    name: "Tidy memories",
    schedule: "0 3 * * 0",
    action: { type: "command", command: "turboclaw memory tidy" },
    enabled: true,
  }));
  writeFileAtomic(marker, "");
}
