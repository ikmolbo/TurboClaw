/** The job that wakes an agent to work on a goal. It is an ordinary job, so it can be changed in the dashboard too. */

import fs from "fs";
import path from "path";
import type { Config } from "../config";
import { getNextRunTime, loadTaskFiles, saveTask } from "../scheduler";
import { GoalError, type Goal } from "./goals";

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
  const agent = config.agents[goal.agent];
  if (!agent) throw new GoalError(`There is no agent called ${goal.agent}.`);
  const chat = agent.heartbeat?.telegram_chat_id ?? config.allowed_users?.[0];
  fs.mkdirSync(tasksDir, { recursive: true });
  await saveTask(jobFile(tasksDir, goal.id), {
    name: `Goal G${goal.id}: ${goal.title}`,
    schedule,
    action: {
      type: "agent-message",
      agent: goal.agent,
      message: `Work on your goal G${goal.id} now. Your records above say where it stands. Do what is due, following the plan, and record each thing as you finish it. If what you've learned means the plan should change, change it and say why. Then reply with a short update for your person: what you did, with links, and anything you need from them.`,
      // Nothing to do costs nothing: the agent isn't woken
      condition: `turboclaw goal due G${goal.id}`,
      ...(agent.telegram && chat && { replyTo: String(chat) }),
      session: "isolated",
    },
    enabled: true,
  });
  return next;
}

export function removeWake(tasksDir: string, goalId: number): void {
  fs.rmSync(jobFile(tasksDir, goalId), { force: true });
}
