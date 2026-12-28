/**
 * Goals, their tasks and their history. Types only, shared with the dashboard's pages.
 */

export type GoalStatus = "draft" | "active" | "paused" | "done" | "dropped";
export type TaskStatus = "todo" | "doing" | "waiting" | "done" | "dropped";
/** What an entry in the log says. "auto" ones are written by TurboClaw itself. */
export type LogKind = "status" | "plan" | "started" | "done" | "waiting" | "answer" | "decision" | "note" | "measure" | "review" | "auto";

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
  /** How many days between reviews of how it's going. Null for none. */
  review_every: number | null;
  /** 1 if changes to the plan have to be agreed first. 0 if the agent makes them itself. */
  ask_first: number;
  /** What it may and may not do for this goal, in the person's words. Empty for nothing special. */
  rules: string;
  /** 1 for a task given to another agent by itself: it has a goal of its own, which is never shown. */
  single: number;
  /** The goal or task that led to this one, however many tasks there were in between. */
  started_by: number | null;
  /** For a single task: the goal it helps with, on whose page it's shown. */
  part_of: number | null;
  /** When an agent was last woken for it. */
  woken: number;
  /** Goes up each time the lead's session comes to nothing, until the goal is paused. */
  strikes: number;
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
  /** The task that has to be done before this one can start. */
  after_id: number | null;
  /** How many times it was sent back to be done better. */
  sent_back: number;
  /** Goes up each time a session leaves it unfinished, until it's given up on. */
  strikes: number;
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
