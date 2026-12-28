/** What Codex or OpenCode is given to run one request. */

import type { Config } from "../config";
import type { ExecuteOptions, StreamingCallbacks } from "./executor";

export interface HarnessRun {
  /** Path of the harness. */
  program: string;
  cwd: string;
  message: string;
  env: NodeJS.ProcessEnv;
  /** The date, the agent's ID and its folders. */
  systemContext: string;
  providerName: string;
  provider?: Config["providers"][string];
  model: string;
  /** What it may cost, if it's charged for, and what to say if it gets there. */
  maxCost?: { dollars: number; message: string };
  options: ExecuteOptions;
  callbacks: StreamingCallbacks;
}
