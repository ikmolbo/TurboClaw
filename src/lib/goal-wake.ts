/**
 * Waking agents to work on a goal: the job that does it on a schedule, and the
 * message each of them gets. It is an ordinary job, so it can be changed in the
 * dashboard too.
 */

import fs from "fs";
import path from "path";
import type { Config } from "../config";
import { getNextRunTime, loadTaskFiles, saveTask } from "../scheduler";
import { GoalError, type Goal, type Goals } from "./goals";
import { writeIncoming } from "./queue";

const jobFile = (tasksDir: string, goalId: number) => path.join(tasksDir, `goal-${goalId}.yaml`);

export async function readWake(tasksDir: string, goalId: number): Promise<{ schedule: string; enabled: boolean } | null> {
  if (!fs.existsSync(jobFile(tasksDir, goalId))) return null;
  const { tasks } = await loadTaskFiles(tasksDir);
  const found = tasks.find((t) => t.filename === jobFile(tasksDir, goalId))?.task;
  return found ? { schedule: found.schedule, enabled: found.enabled } : null;
}

export async function setWake(tasksDir: string, goal: Goal, schedule: string, config: Config): Promise<Date> {
  let next: Date;
  try {
    next = getNextRunTime(schedule, new Date(), config.timezone);
  } catch {
    throw new GoalError(`“${schedule}” isn't a schedule. For 9:00 on weekdays, use "0 9 * * 1-5".`);
  }
  fs.mkdirSync(tasksDir, { recursive: true });
  await saveTask(jobFile(tasksDir, goal.id), {
    name: `Goal G${goal.id}: ${goal.title}`,
    schedule,
    // Nothing to do costs nothing: nobody is woken
    action: { type: "command", command: `turboclaw goal work G${goal.id}`, condition: `turboclaw goal due G${goal.id}`, session: "isolated" },
    enabled: true,
  });
  return next;
}

export function removeWake(tasksDir: string, goalId: number): void {
  fs.rmSync(jobFile(tasksDir, goalId), { force: true });
}

/** Wake these agents to work on a goal. Returns who was, leaving out any that are about to be anyway. */
export async function wakeAgents(goals: Goals, goalId: number, agents: string[], config: Config, queueDir: string): Promise<string[]> {
  const goal = goals.goal(goalId);
  const jobId = `goal-${goalId}`;
  const incoming = path.join(queueDir, "incoming");
  const isQueued = (agent: string) =>
    fs.existsSync(incoming) && fs.readdirSync(incoming).some((file) => {
      try {
        const queued = JSON.parse(fs.readFileSync(path.join(incoming, file), "utf-8"));
        return queued.jobId === jobId && queued.agentId === agent;
      } catch {
        return false; // Just taken from the queue
      }
    });

  const woken: string[] = [];
  for (const id of agents) {
    const agent = config.agents[id];
    if (!agent || isQueued(id)) continue;
    const isLead = id === goal.agent;
    // Only the lead reports to the person: a message from everyone, every day, would soon be ignored
    const chat = isLead && agent.telegram ? agent.heartbeat?.telegram_chat_id ?? config.allowed_users?.[0] : undefined;
    const now = Date.now();
    await writeIncoming({
      channel: chat ? "telegram" : "internal", sender: "scheduler", senderId: chat ? String(chat) : "scheduler", agentId: id,
      message: isLead
        ? `Work on your goal G${goalId} now. Your records above say where it stands. Do what is due, following the plan, and record each thing as you finish it. Look at what other agents have done for it, and help if one is stuck. Don't stop to ask unless you can't go on without an answer. Then reply with a short update for your person: what was done, with links, what you changed, and anything that's waiting for them.`
        : `Do your tasks for goal G${goalId} now, which ${goal.agent} leads. Your records above say what they are. Record each one as you finish it, with a link to what you made and anything ${goal.agent} should know: nobody reads your reply. If you can't go on, use turboclaw task wait and say exactly what you need.`,
      timestamp: now, messageId: `goal-${goalId}-${id}-${now}`, sessionMode: "isolated", jobId, jobName: `Goal G${goalId}: ${goal.title}`,
    }, queueDir);
    woken.push(id);
  }
  return woken;
}
