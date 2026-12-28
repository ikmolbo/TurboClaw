/**
 * Waking agents to work on a goal: the job that does it on a schedule, and the
 * message each of them gets. It is an ordinary job, so it can be changed in the
 * dashboard too.
 */

import fs from "fs";
import path from "path";
import type { Config } from "../config";
import { getNextRunTime, loadTaskFiles, saveTask, shortestGap } from "../scheduler";
import { GoalError, type Goal, type Goals } from "./goals";
import { limitsOf } from "./limits";
import { personOf } from "./person";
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
  if (shortestGap(schedule, config.timezone) < 60) throw new GoalError("That's too often: at most once an hour. Once a day suits most goals.");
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

/** Put a message about a goal in an agent's queue, unless there's one there already. */
async function queueFor(goal: Goal, id: string, message: string, options: { reports: boolean; sessionMode: "isolated" | "current" }, config: Config, queueDir: string): Promise<boolean> {
  if (!config.agents[id]) return false;
  const jobId = `goal-${goal.id}`;
  // "held" is what waits because a limit was reached
  const isQueued = ["incoming", "held"].map((name) => path.join(queueDir, name)).filter((dir) => fs.existsSync(dir)).some((dir) => fs.readdirSync(dir).some((file) => {
    try {
      const queued = JSON.parse(fs.readFileSync(path.join(dir, file), "utf-8"));
      return queued.jobId === jobId && queued.agentId === id;
    } catch {
      return false; // Just taken from the queue
    }
  }));
  if (isQueued) return false;
  const chat = options.reports ? personOf(config, id)?.chat : undefined;
  const now = Date.now();
  await writeIncoming({
    channel: chat ? "telegram" : "internal", sender: "scheduler", senderId: chat ?? "scheduler", agentId: id, message,
    timestamp: now, messageId: `goal-${goal.id}-${id}-${now}`, sessionMode: options.sessionMode, jobId, jobName: goal.single ? `Task: ${goal.title}` : `Goal G${goal.id}: ${goal.title}`,
  }, queueDir);
  return true;
}

/** Said once a day, in the goal's history, where agents and the person will see it. */
function noteLimit(goals: Goals, goal: Goal, limit: number): void {
  const text = `Agents have been woken ${limit} times for this today, which is the limit, so it waits until tomorrow. If they keep passing it back and forth, settle what's wanted first.`;
  if (!goals.entries(goal.id, ["auto"], 50).some((e) => e.day === goals.today() && e.text === text)) goals.note("turboclaw", goal.id, text, "auto");
}

/** Wake these agents to work on a goal, or a single task. Returns who was, leaving out any that are about to be anyway. */
export async function wakeAgents(goals: Goals, goalId: number, agents: string[], config: Config, queueDir: string): Promise<string[]> {
  const goal = goals.goal(goalId);
  const nameOf = (id: string) => config.agents[id]?.name ?? id;
  const stuck = "If you can't go on, use turboclaw task wait and say exactly what you need.";
  const woken: string[] = [];
  const limit = limitsOf(config).goal_daily_wakes;
  let left = limit - goals.wokenToday(goalId);
  for (const id of agents) {
    if (left <= 0) {
      noteLimit(goals, goal, limit);
      break;
    }
    const isLead = id === goal.agent;
    const [task] = goal.single ? goals.tasks(goalId) : [];
    const message = task
      ? `Do the task T${task.id} now, “${task.title}”, which ${isLead ? "your person" : nameOf(goal.agent)} gave you. Your records above have the details. When it's done, record the result with turboclaw task done T${task.id} "…", with --link if you made something. ${stuck} ${isLead ? "Then reply with the result for your person." : `Say what ${nameOf(goal.agent)} should know in what you record: nobody reads your reply.`}`
      : isLead
        ? `Work on your goal G${goalId} now. Your records above say where it stands. Do what is due, following the plan, and record each thing as you finish it. Look at what other agents have done for it, and help if one is stuck. Don't stop to ask unless you can't go on without an answer. Then reply with a short update for your person: what was done, with links, what you changed, and anything that's waiting for them.`
        : `Do your tasks for goal G${goalId} now, which ${goal.agent} leads. Your records above say what they are. Record each one as you finish it, with a link to what you made and anything ${goal.agent} should know: nobody reads your reply. ${stuck}`;
    // Only the lead reports to the person: a message from everyone, every day, would soon be ignored
    if (await queueFor(goal, id, message, { reports: isLead, sessionMode: "isolated" }, config, queueDir)) {
      woken.push(id);
      left--;
    }
  }
  if (woken.length) goals.markWoken(goalId, woken.length);
  return woken;
}

/** Take the result of a single task back to the agent that gave it. */
export async function returnResult(goals: Goals, taskId: number, config: Config, queueDir: string): Promise<boolean> {
  const task = goals.task(taskId);
  const goal = goals.goal(task.goal_id);
  if (!goal.single || goal.agent === task.agent) return false;
  const limit = limitsOf(config).goal_daily_wakes;
  if (goals.wokenToday(goal.id) >= limit) {
    noteLimit(goals, goal, limit);
    return false;
  }
  goals.markWoken(goal.id);
  const last = goals.lastSaid(task);
  const said = `${last?.text ?? ""}${last?.link ? `\n${last.link}` : ""}`;
  const name = config.agents[task.agent]?.name ?? task.agent;
  return queueFor(goal, goal.agent, task.status === "done"
    ? `${name} has finished T${task.id}, “${task.title}”, which you gave them:\n\n${said}\n\nCheck it against what you asked for. If it isn't right, send it back: turboclaw task again T${task.id} "what to fix". If it is, go on with whatever it was for, then tell your person what they need to know, in a few lines.`
    : `${name} won't be doing T${task.id}, “${task.title}”, which you gave them:\n\n${said}\n\nDecide what to do about it, and tell your person if they need to know.`,
  // In the conversation where it was probably given, so it's clear what it was for
  { reports: true, sessionMode: "current" }, config, queueDir);
}
