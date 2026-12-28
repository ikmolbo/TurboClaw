/**
 * Goals, their tasks and their history. Types only, shared with the dashboard's pages.
 */

export type GoalStatus = "draft" | "active" | "paused" | "done" | "dropped";
export type TaskStatus = "todo" | "doing" | "waiting" | "done" | "dropped";
/** What an entry in the log says. "auto" ones are written by TurboClaw itself. */
export type LogKind = "status" | "plan" | "started" | "done" | "waiting" | "answer" | "decision" | "note" | "measure" | "auto";

export interface Goal {
  id: number;
  agent: string;
  title: string;
  /** What will be true when it's reached. */
  outcome: string;
  status: GoalStatus;
  /** Days, as YYYY-MM-DD. */
  start: string;
  due: string | null;
  plan: string;
  /** What is counted to see whether it's working, such as "sign-ups a week". */
  measure: string | null;
  target: number | null;
}

export interface GoalTask {
  id: number;
  goal_id: number;
  agent: string;
  title: string;
  details: string;
  status: TaskStatus;
  due: string | null;
  /** Set for something done again and again: day, weekday, week, or days such as "mon,thu". */
  every: string | null;
}

export interface LogEntry {
  id: number;
  at: number;
  day: string;
  goal_id: number;
  task_id: number | null;
  /** An agent's id, or "person". */
  by: string;
  kind: LogKind;
  text: string;
  link: string | null;
  value: number | null;
}

export interface RoutineProgress {
  /** Done today, or this week for a weekly one. */
  isDoneNow: boolean;
  /** Whether today is one of its days. */
  isDueNow: boolean;
  done: number;
  missed: number;
  /** How many are still to come, this one included. Unknown if the goal has no end. */
  left: number | null;
}
