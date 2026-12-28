/**
 * Long-term goals: what an agent is working towards over days or weeks, its
 * plan, its tasks, and what has been done so far.
 *
 * An agent forgets everything between sessions, so this is what it goes by. All
 * agents share one database, which they change with `turboclaw goal` and
 * `turboclaw task`. Each is given a brief, worked out from it, when it starts
 * (see executor.ts), so knowing where things stand never depends on it
 * remembering to look.
 */

import type { Database } from "bun:sqlite";
import os from "os";
import path from "path";

import { Store, StoreError, addDays, asDate, shortDay } from "./store";
import type { Goal, GoalStatus, GoalTask, LogEntry, LogKind, RoutineProgress } from "./goal-types";

export type * from "./goal-types";
export { shortDay };

export class GoalError extends StoreError {}

const SCHEMA = `
  CREATE TABLE goals (
    id INTEGER PRIMARY KEY, agent TEXT NOT NULL, title TEXT NOT NULL, outcome TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('draft','active','paused','done','dropped')),
    start TEXT NOT NULL, due TEXT, plan TEXT NOT NULL DEFAULT '', measure TEXT, target REAL
  );
  CREATE TABLE tasks (
    id INTEGER PRIMARY KEY, goal_id INTEGER NOT NULL REFERENCES goals(id), agent TEXT NOT NULL, title TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK (status IN ('todo','doing','waiting','done','dropped')), due TEXT, every TEXT
  );
  CREATE TABLE log (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, day TEXT NOT NULL, goal_id INTEGER NOT NULL REFERENCES goals(id), task_id INTEGER REFERENCES tasks(id),
    by TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, link TEXT, value REAL,
    before TEXT -- the plan as it was, when it changes
  );
  CREATE TABLE briefed (session TEXT PRIMARY KEY, day TEXT NOT NULL, log_id INTEGER NOT NULL);
  CREATE INDEX tasks_by_goal ON tasks(goal_id, status);
  CREATE INDEX log_by_goal ON log(goal_id, id);
  CREATE INDEX log_by_task ON log(task_id, kind);
`;

/** What each version of the database added, in order. Never change one: add another. */
const VERSIONS = [SCHEMA, "ALTER TABLE goals ADD COLUMN review_every INTEGER DEFAULT 7; ALTER TABLE goals ADD COLUMN ask_first INTEGER NOT NULL DEFAULT 0", "ALTER TABLE goals ADD COLUMN rules TEXT NOT NULL DEFAULT ''", "ALTER TABLE tasks ADD COLUMN after_id INTEGER REFERENCES tasks(id)",
  "ALTER TABLE tasks ADD COLUMN strikes INTEGER NOT NULL DEFAULT 0; ALTER TABLE goals ADD COLUMN strikes INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE goals ADD COLUMN single INTEGER NOT NULL DEFAULT 0; ALTER TABLE goals ADD COLUMN woken INTEGER NOT NULL DEFAULT 0; ALTER TABLE tasks ADD COLUMN sent_back INTEGER NOT NULL DEFAULT 0",
  "CREATE TABLE wakes (goal_id INTEGER NOT NULL REFERENCES goals(id), day TEXT NOT NULL, times INTEGER NOT NULL, PRIMARY KEY (goal_id, day)); ALTER TABLE goals ADD COLUMN started_by INTEGER REFERENCES goals(id)",
  "ALTER TABLE goals ADD COLUMN part_of INTEGER REFERENCES goals(id)"];
export const DEFAULT_REVIEW = 7;
/**
 * When to stop waking an agent for something it isn't getting done. A session
 * that says nothing about a task counts double, so that's three of those, or six
 * that at least noted how it's going: big tasks can take a few sessions.
 */
const MAX_STRIKES = 6;
/** A single task has no schedule, so it's tried again after this long. */
const RETRY_MS = 3_600_000;
const MAX_SENT_BACK = 3;
/** Agents can give each other tasks, which can lead to more. Whatever starts it all, this is where it ends for the day. */
const MAX_CHAIN = 10;
const MAX_LED = 5;

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const daysBetween = (from: string, to: string) => Math.round((asDate(to).getTime() - asDate(from).getTime()) / 86_400_000);
const monday = (day: string) => addDays(day, -((asDate(day).getUTCDay() + 6) % 7));
const isDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !isNaN(asDate(text).getTime()) && asDate(text).toISOString().slice(0, 10) === text;
export const every = (days: number | null) => (!days ? "never" : days === 1 ? "every day" : `every ${days} days`);
const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

export function goalsFile(baseDir = path.join(os.homedir(), ".turboclaw")): string {
  return path.join(baseDir, "goals.db");
}

export class Goals extends Store {
  constructor(file: string, timezone: () => string = () => "UTC", now: () => Date = () => new Date()) {
    super(file, VERSIONS, timezone, now);
  }

  private log(db: Database, entry: { goal: number; task?: number; by: string; kind: LogKind; text?: string; link?: string; value?: number; before?: string }): void {
    db.query("INSERT INTO log (at, day, goal_id, task_id, by, kind, text, link, value, before) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(this.now().getTime(), this.today(), entry.goal, entry.task ?? null, entry.by, entry.kind, entry.text?.trim() ?? "", entry.link ?? null, entry.value ?? null, entry.before ?? null);
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  goals(): Goal[] {
    return this.all<Goal>("SELECT * FROM goals WHERE single = 0 ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END, id DESC");
  }

  /** Single tasks, newest first, each with who gave it. Someone's, or everyone's: those that are open, or finished since a day. */
  singles(since: string, agent?: string): { goal: Goal; task: GoalTask }[] {
    const goals = this.all<Goal>(
      `SELECT * FROM goals g WHERE single = 1 AND (status NOT IN ('done', 'dropped') OR EXISTS (SELECT 1 FROM log WHERE goal_id = g.id AND day >= ?))
       AND (? IS NULL OR agent = ? OR EXISTS (SELECT 1 FROM tasks WHERE goal_id = g.id AND agent = ?)) ORDER BY id DESC`,
      since, agent ?? null, agent ?? null, agent ?? null
    );
    return goals.flatMap((goal) => this.tasks(goal.id).slice(0, 1).map((task) => ({ goal, task })));
  }

  /** Single tasks that help with a goal, oldest first. */
  partsOf(goalId: number): { goal: Goal; task: GoalTask }[] {
    return this.all<Goal>("SELECT * FROM goals WHERE single = 1 AND part_of = ? ORDER BY id", goalId)
      .flatMap((goal) => this.tasks(goal.id).slice(0, 1).map((task) => ({ goal, task })));
  }

  goal(id: number): Goal {
    const [goal] = this.all<Goal>("SELECT * FROM goals WHERE id = ?", id);
    if (!goal) throw new GoalError(`There is no goal G${id}.`);
    return goal;
  }

  /** Those with a date first, soonest first, then in the order they were added. */
  tasks(goalId: number): GoalTask[] {
    return this.all<GoalTask>("SELECT * FROM tasks WHERE goal_id = ? ORDER BY due IS NULL, due, id", goalId);
  }

  task(id: number): GoalTask {
    const [task] = this.all<GoalTask>("SELECT * FROM tasks WHERE id = ?", id);
    if (!task) throw new GoalError(`There is no task T${id}.`);
    return task;
  }

  /** Newest first. */
  entries(goalId: number, kinds?: LogKind[], limit = 1000): LogEntry[] {
    const only = kinds ? `AND kind IN (${kinds.map((k) => `'${k}'`).join(",")})` : "";
    return this.all<LogEntry>(`SELECT id, at, day, goal_id, task_id, by, kind, text, link, value FROM log WHERE goal_id = ? ${only} ORDER BY id DESC LIMIT ?`, goalId, limit);
  }

  /** Why a task is waiting, or what was last said about it. */
  lastSaid(task: GoalTask): LogEntry | undefined {
    return this.all<LogEntry>("SELECT * FROM log WHERE task_id = ? AND text != '' ORDER BY id DESC LIMIT 1", task.id)[0];
  }

  /** Everything that mentions all the words. */
  search(words: string): LogEntry[] {
    const parts = words.toLowerCase().split(/\s+/).filter(Boolean);
    const said = "lower(l.text || ' ' || coalesce(l.link, '') || ' ' || coalesce(t.title, ''))";
    return this.all<LogEntry>(
      `SELECT l.*, coalesce(nullif(l.text, ''), t.title, '') AS text FROM log l LEFT JOIN tasks t ON t.id = l.task_id
       WHERE l.kind != 'started' AND ${parts.map(() => `instr(${said}, ?) > 0`).join(" AND ") || "0"} ORDER BY l.id DESC LIMIT 50`,
      ...parts
    );
  }

  /** How a repeated task is going. Days when the goal wasn't active don't count as missed. */
  routine(task: GoalTask, goal = this.goal(task.goal_id)): RoutineProgress {
    const today = this.today();
    const every = task.every ?? "day";
    const isWeekly = every === "week";
    const isIts = (day: string) => {
      if (every === "day") return true;
      const n = asDate(day).getUTCDay();
      return every === "weekday" ? n >= 1 && n <= 5 : every.split(",").includes(DAY_NAMES[n]!);
    };
    const period = (day: string) => (isWeekly ? monday(day) : day);
    /** One day for each time it should be done. */
    const times = (from: string, to: string) => {
      const found: string[] = [];
      for (let day = from; day <= to; day = addDays(day, 1)) {
        if (isWeekly ? found.at(-1) !== period(day) : isIts(day)) found.push(period(day));
      }
      return [...new Set(found)];
    };

    const doneOn = this.all<{ day: string }>("SELECT day FROM log WHERE task_id = ? AND kind = 'done'", task.id).map((e) => e.day);
    const statuses = this.entries(goal.id, ["status"]).reverse();
    const wasActive = (day: string) => statuses.filter((s) => s.day <= day).at(-1)?.text === "active";
    const [added] = this.all<{ day: string }>("SELECT min(day) AS day FROM log WHERE task_id = ?", task.id);
    const from = [goal.start, added?.day ?? goal.start].sort().at(-1)!;

    const before = times(from, addDays(today, -1)).filter((p) => p !== period(today) && (isWeekly ? wasActive(addDays(p, 6)) : wasActive(p)));
    const doneBefore = doneOn.filter((day) => period(day) !== period(today)).length;
    const isDoneNow = doneOn.some((day) => period(day) === period(today));
    const isDueNow = isIts(today) || isWeekly;
    const left = goal.due ? times(today, goal.due).length - (isDoneNow && isDueNow ? 1 : 0) : null;
    return { isDoneNow, isDueNow, done: doneOn.length, missed: Math.max(0, before.length - doneBefore), left: left === null ? null : Math.max(0, left) };
  }

  /** The day the next review is due, or null if there won't be one. */
  nextReview(goal: Goal): string | null {
    if (!goal.review_every || goal.status !== "active") return null;
    const next = addDays(this.entries(goal.id, ["review"], 1)[0]?.day ?? goal.start, goal.review_every);
    // At the end it's time to say how the whole thing went instead
    return goal.due && next >= goal.due ? null : next;
  }

  /** Whether it has to wait for another task to be done first. */
  private isBlocked(task: GoalTask): boolean {
    if (!task.after_id) return false;
    const { status } = this.task(task.after_id);
    return status !== "done" && status !== "dropped";
  }

  /** What there is for this agent to do now: started, due, not dated, or not yet done this time round. */
  private ready(goal: Goal, agent: string): GoalTask[] {
    const today = this.today();
    return this.tasks(goal.id).filter((t) => {
      if (t.agent !== agent || (t.status !== "todo" && t.status !== "doing") || this.isBlocked(t)) return false;
      if (t.every) {
        const { isDoneNow, isDueNow } = this.routine(t, goal);
        return isDueNow && !isDoneNow;
      }
      return t.status === "doing" || !t.due || t.due <= today;
    });
  }

  /** Which agents have something to do for a goal now: whoever leads it, and those it has given tasks to. */
  workers(id: number): string[] {
    const goal = this.goal(id);
    if (goal.status !== "active") return [];
    const helpers = [...new Set(this.tasks(id).map((t) => t.agent))].filter((a) => a !== goal.agent && this.ready(goal, a).length > 0);
    return [...(this.hasWork(id) ? [goal.agent] : []), ...helpers];
  }

  /** Who can get on now that a task is done: whoever was waiting for it, and the lead if that was the last one. */
  freedBy(taskId: number): string[] {
    const { goal_id } = this.task(taskId);
    const goal = this.goal(goal_id);
    if (goal.status !== "active") return [];
    const open = this.tasks(goal_id).filter((t) => t.status !== "done" && t.status !== "dropped");
    const freed = open.filter((t) => t.after_id === taskId && this.ready(goal, t.agent).some((r) => r.id === t.id)).map((t) => t.agent);
    return [...new Set([...freed, ...(open.length ? [] : [goal.agent])])];
  }

  /** Whether waking the goal's lead now would be any use. */
  hasWork(id: number): boolean {
    const goal = this.goal(id);
    if (goal.status !== "active") return false;
    if (goal.due && this.today() > goal.due) return true; // Time to say how it went
    const review = this.nextReview(goal);
    if (review && review <= this.today()) return true;
    const open = this.tasks(id).filter((t) => t.status !== "done" && t.status !== "dropped");
    return !open.length || this.ready(goal, goal.agent).length > 0;
  }

  // ── Changing ──────────────────────────────────────────────────────────────

  private day(text: string | undefined, what: string): string | null {
    if (!text) return null;
    if (!isDay(text)) throw new GoalError(`Write ${what} as YYYY-MM-DD.`);
    return text;
  }

  private reviewDays(days: number | null | undefined): number | null {
    if (days === null || days === undefined || days === 0) return null;
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new GoalError("Review it every 1 to 365 days, or never.");
    return days;
  }

  add(by: string, input: { agent: string; title: string; outcome?: string; start?: string; due?: string; plan?: string; measure?: string; target?: number; review?: number | null; askFirst?: boolean; rules?: string }): Goal {
    if (!input.title.trim()) throw new GoalError("Give the goal a title.");
    const start = this.day(input.start, "the start") ?? this.today();
    const due = this.day(input.due, "the end");
    if (due && due < start) throw new GoalError("It ends before it starts.");
    if (input.target !== undefined && !input.measure) throw new GoalError("Say what the target measures, with --measure.");
    const review = this.reviewDays(input.review === undefined ? DEFAULT_REVIEW : input.review);
    return this.change((db) => {
      const { id } = db.query("INSERT INTO goals (agent, title, outcome, status, start, due, plan, measure, target, review_every, ask_first, rules) VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
        .get(input.agent, input.title.trim(), input.outcome?.trim() ?? "", start, due, input.plan?.trim() ?? "", input.measure?.trim() || null, input.target ?? null, review, input.askFirst ? 1 : 0, input.rules?.trim() ?? "") as { id: number };
      this.log(db, { goal: id, by, kind: "status", text: "draft" });
      return this.goal(id);
    });
  }

  setStatus(by: string, id: number, status: GoalStatus, why = ""): Goal {
    const goal = this.goal(id);
    if (goal.status === status) return goal;
    if (status === "active" && by !== "person") {
      const led = this.goals().filter((g) => g.agent === goal.agent && g.status === "active").length;
      if (led >= MAX_LED) throw new GoalError(`${goal.agent} already leads ${led} goals, which is the most at a time. Finish or pause one first, or ask your person to start this one in the dashboard.`);
    }
    return this.change((db) => {
      db.query("UPDATE goals SET status = ?, strikes = 0 WHERE id = ?").run(status, id);
      // An agreed plan starts when it's agreed, not when it was first written down
      if (goal.status === "draft" && status === "active" && goal.start < this.today()) db.query("UPDATE goals SET start = ? WHERE id = ?").run(this.today(), id);
      this.log(db, { goal: id, by, kind: "status", text: status });
      if (why.trim()) this.log(db, { goal: id, by, kind: "decision", text: why });
      return this.goal(id);
    });
  }

  edit(by: string, id: number, input: { title?: string; outcome?: string; due?: string; measure?: string; target?: number; review?: number | null; askFirst?: boolean; rules?: string }, why = ""): Goal {
    const goal = this.goal(id);
    const next = {
      title: input.title?.trim() || goal.title, outcome: input.outcome?.trim() ?? goal.outcome, due: input.due === undefined ? goal.due : this.day(input.due, "the end"),
      measure: input.measure?.trim() ?? goal.measure, target: input.target ?? goal.target,
      review_every: input.review === undefined ? goal.review_every : this.reviewDays(input.review),
      ask_first: input.askFirst === undefined ? goal.ask_first : input.askFirst ? 1 : 0, rules: input.rules?.trim() ?? goal.rules,
    };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== goal[k]);
    if (!changed.length) return goal;
    return this.change((db) => {
      db.query("UPDATE goals SET title = ?, outcome = ?, due = ?, measure = ?, target = ?, review_every = ?, ask_first = ?, rules = ? WHERE id = ?").run(next.title, next.outcome, next.due, next.measure, next.target, next.review_every, next.ask_first, next.rules, id);
      this.log(db, { goal: id, by, kind: "decision", text: `Changed ${changed.map((k) => (k === "ask_first" ? `who decides on the plan: ${next[k] ? "the person has to agree changes first" : "the agent can change it itself"}` : k === "review_every" ? `reviews from ${every(goal[k])} to ${every(next[k])}` : `${k} from “${goal[k] || "none"}” to “${next[k] || "none"}”`)).join(", ")}${why ? `: ${why}` : ""}` });
      return this.goal(id);
    });
  }

  /** The old plan is kept. `expected` is the plan the change was made to, so that nobody else's is lost. */
  setPlan(by: string, id: number, plan: string, why: string, expected?: string): void {
    this.change((db) => {
      const goal = this.goal(id);
      if (expected !== undefined && expected !== goal.plan) throw new GoalError("The plan changed while you were editing it. Copy your changes, then reload the page.");
      if (goal.plan === plan.trim()) return;
      db.query("UPDATE goals SET plan = ? WHERE id = ?").run(plan.trim(), id);
      this.log(db, { goal: id, by, kind: "plan", text: why, before: goal.plan });
    });
  }

  addTask(by: string, goalId: number, input: { title: string; agent?: string; details?: string; due?: string; every?: string; after?: number }): GoalTask {
    const goal = this.goal(goalId);
    if (!input.title.trim()) throw new GoalError("Give the task a title.");
    const every = input.every?.toLowerCase().replace(/\s/g, "") || null;
    if (every && !["day", "weekday", "week"].includes(every) && !every.split(",").every((d) => DAY_NAMES.includes(d))) {
      throw new GoalError("Use --every day, weekday, week, or days such as mon,thu.");
    }
    const due = this.day(input.due, "the date");
    if (every && due) throw new GoalError("A repeated task has no date of its own. It goes on until the goal ends.");
    if (input.after) {
      const first = this.task(input.after);
      if (first.goal_id !== goalId) throw new GoalError(`T${first.id} belongs to another goal.`);
      if (first.every) throw new GoalError(`T${first.id} is repeated, so it's never over. Choose a task that's done once.`);
      if (every) throw new GoalError("A repeated task can't wait for another one.");
    }
    return this.change((db) => {
      const { id } = db.query("INSERT INTO tasks (goal_id, agent, title, details, status, due, every, after_id) VALUES (?, ?, ?, ?, 'todo', ?, ?, ?) RETURNING id")
        .get(goalId, input.agent ?? goal.agent, input.title.trim(), input.details?.trim() ?? "", due, every, input.after ?? null) as { id: number };
      this.log(db, { goal: goalId, task: id, by, kind: "note" });
      return this.task(id);
    });
  }

  editTask(id: number, input: { title?: string; details?: string; due?: string; agent?: string }): GoalTask {
    const task = this.task(id);
    if (input.due && task.every) throw new GoalError("A repeated task has no date of its own. It goes on until the goal ends.");
    const due = input.due === undefined ? task.due : this.day(input.due, "the date");
    return this.change((db) => {
      db.query("UPDATE tasks SET title = ?, details = ?, due = ?, agent = ? WHERE id = ?").run(input.title?.trim() || task.title, input.details?.trim() ?? task.details, due, input.agent ?? task.agent, id);
      return this.task(id);
    });
  }

  /** An agent leaves other agents' tasks to them, unless it takes one over on purpose. */
  private checkIsIts(by: string, task: GoalTask): void {
    if (by === "person" || by === task.agent) return;
    throw new GoalError(`T${task.id} is ${task.agent}'s, who is woken to do it. If you really have to do it instead, take it over first: turboclaw task edit T${task.id} --for ${by}`);
  }

  /** Give another agent a task by itself. One from a person is the agent's own to report on. */
  addSingle(by: string, agent: string, input: { title: string; details?: string; due?: string; partOf?: number }, during?: number): GoalTask {
    if (by === agent) throw new GoalError("That's for you, so just do it. To do it later, use turboclaw schedule. For more than one session's work, use a goal.");
    if (!input.title.trim()) throw new GoalError("Give the task a title.");
    const root = by === "person" || !during ? null : this.rootOf(during);
    if (root !== null) {
      const [chain] = this.all<{ n: number }>("SELECT count(*) AS n FROM goals g WHERE started_by = ? AND EXISTS (SELECT 1 FROM log WHERE goal_id = g.id AND day = ? AND kind = 'status')", root, this.today());
      if (chain!.n >= MAX_CHAIN) throw new GoalError(`This has already led to ${chain!.n} tasks for other agents today, which is the limit. Do what you can yourself, and tell your person where it has got to.`);
    }
    const lead = by === "person" ? agent : by;
    // Given while working on a goal, it's for that goal unless they say otherwise
    const partOf = input.partOf ? this.realGoal(input.partOf).id : root === null ? null : this.goalBehind(during!);
    return this.change((db) => {
      const { id } = db.query("INSERT INTO goals (agent, title, status, start, single, review_every, started_by, part_of) VALUES (?, ?, 'active', ?, 1, NULL, ?, ?) RETURNING id").get(lead, input.title.trim(), this.today(), root, partOf) as { id: number };
      this.log(db, { goal: id, by, kind: "status", text: "active" });
      return this.addTask(by, id, { ...input, agent });
    });
  }

  private realGoal(id: number): Goal {
    const goal = this.goal(id);
    if (goal.single) throw new GoalError(`There is no goal G${id}.`);
    return goal;
  }

  /** The goal itself, or the one that a single task helps with. */
  private goalBehind(id: number): number | null {
    const goal = this.goal(id);
    return goal.single ? goal.part_of : goal.id;
  }

  /** Say which goal a single task helps with, or null for none. */
  setPartOf(by: string, taskId: number, goalId: number | null): GoalTask {
    const task = this.task(taskId);
    const own = this.goal(task.goal_id);
    if (!own.single) throw new GoalError(`T${taskId} is already a task in G${own.id}.`);
    if (by !== "person" && by !== own.agent) throw new GoalError(`Only ${own.agent}, who gave T${taskId}, can say which goal it's for.`);
    const goal = goalId === null ? null : this.realGoal(goalId);
    this.change((db) => db.query("UPDATE goals SET part_of = ? WHERE id = ?").run(goal?.id ?? null, own.id));
    return task;
  }

  /** Have a task done again, with what's wrong. */
  sendBack(by: string, id: number, why: string): GoalTask {
    if (!why.trim()) throw new GoalError("Say what's wrong with it, and what would make it right.");
    const task = this.task(id);
    const goal = this.goal(task.goal_id);
    if (task.every) throw new GoalError("A repeated task comes round again by itself. Say what to change with: turboclaw task edit");
    if (task.status !== "done") throw new GoalError(`T${id} isn't done yet.`);
    if (by === task.agent) throw new GoalError(`T${id} was yours. To do more on it, add another task.`);
    if (by !== "person" && by !== goal.agent) throw new GoalError(`Only ${goal.agent}, who gave it, can send T${id} back.`);
    if (by !== "person" && task.sent_back >= MAX_SENT_BACK) throw new GoalError(`T${id} has been sent back ${MAX_SENT_BACK} times already. Finish it yourself, get it done another way, or ask your person.`);
    return this.change((db) => {
      db.query("UPDATE tasks SET status = 'todo', strikes = 0, sent_back = sent_back + 1 WHERE id = ?").run(id);
      if (goal.single) db.query("UPDATE goals SET status = 'active', strikes = 0 WHERE id = ?").run(goal.id);
      this.log(db, { goal: goal.id, task: id, by, kind: "answer", text: `Not right yet: ${why.trim()}` });
      return this.task(id);
    });
  }

  /** The goal or task that a chain of tasks began with. */
  private rootOf(id: number): number {
    const [goal] = this.all<{ started_by: number | null }>("SELECT started_by FROM goals WHERE id = ?", id);
    return goal?.started_by ?? id;
  }

  /** Remember that someone was woken for this, so that a single task isn't tried again too soon. */
  markWoken(id: number, times = 1): void {
    this.change((db) => {
      db.query("UPDATE goals SET woken = ? WHERE id = ?").run(this.now().getTime(), id);
      db.query("INSERT INTO wakes VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET times = times + excluded.times").run(id, this.today(), times);
    });
  }

  wokenToday(id: number): number {
    return this.all<{ times: number }>("SELECT times FROM wakes WHERE goal_id = ? AND day = ?", id, this.today())[0]?.times ?? 0;
  }

  /** Single tasks that weren't finished last time, or whose day has come. */
  singlesToRetry(): { goalId: number; agent: string }[] {
    return this.all<Goal>("SELECT * FROM goals WHERE single = 1 AND status = 'active' AND woken <= ?", this.now().getTime() - RETRY_MS)
      .flatMap((goal) => this.tasks(goal.id).filter((t) => this.ready(goal, t.agent).some((r) => r.id === t.id)).map((t) => ({ goalId: goal.id, agent: t.agent })));
  }

  /** Take a task on. Only one agent can, however many ask at once. */
  startTask(by: string, id: number): GoalTask {
    return this.change((db) => {
      const task = this.task(id);
      if (task.status === "done" || task.status === "dropped") throw new GoalError(`T${id} is already ${task.status}.`);
      this.checkIsIts(by, task);
      if (task.status === "doing" && !task.every) {
        const [started] = this.all<LogEntry>("SELECT * FROM log WHERE task_id = ? AND kind = 'started' ORDER BY id DESC LIMIT 1", id);
        if (started && started.by !== by) throw new GoalError(`${started.by} started T${id} on ${shortDay(started.day)}.`);
      }
      db.query("UPDATE tasks SET status = 'doing' WHERE id = ?").run(id);
      this.log(db, { goal: task.goal_id, task: id, by, kind: "started" });
      return this.task(id);
    });
  }

  /** A repeated task is ready for its next time. Any other is over. */
  finishTask(by: string, id: number, result: string, link?: string): GoalTask {
    return this.change((db) => {
      const task = this.task(id);
      if (!result.trim()) throw new GoalError("Say what was done, in a sentence. It's all the next session will know.");
      if (!task.every && task.status === "done") throw new GoalError(`T${id} is already done.`);
      this.checkIsIts(by, task);
      if (task.every && this.routine(task).isDoneNow) throw new GoalError(`T${id} is already done for ${task.every === "week" ? "this week" : "today"}. To add to it, use: turboclaw goal log G${task.goal_id}`);
      db.query("UPDATE tasks SET status = ?, strikes = 0 WHERE id = ?").run(task.every ? "todo" : "done", id);
      this.log(db, { goal: task.goal_id, task: id, by, kind: "done", text: result, link });
      this.closeSingle(db, task.goal_id, "done");
      return this.task(id);
    });
  }

  waitTask(by: string, id: number, reason: string): void {
    if (!reason.trim()) throw new GoalError("Say what it's waiting for.");
    this.change((db) => {
      const task = this.task(id);
      db.query("UPDATE tasks SET status = 'waiting' WHERE id = ?").run(id);
      this.log(db, { goal: task.goal_id, task: id, by, kind: "waiting", text: reason });
    });
  }

  /** Whatever it was waiting for has come. */
  answerTask(by: string, id: number, answer: string): void {
    if (!answer.trim()) throw new GoalError("Write an answer.");
    this.change((db) => {
      const task = this.task(id);
      if (task.status !== "waiting") throw new GoalError(`T${id} isn't waiting for anything.`);
      db.query("UPDATE tasks SET status = 'todo', strikes = 0 WHERE id = ?").run(id);
      this.log(db, { goal: task.goal_id, task: id, by, kind: "answer", text: answer });
    });
  }

  /** A single task's goal is over when the task is. */
  private closeSingle(db: Database, goalId: number, status: "done" | "dropped"): void {
    db.query("UPDATE goals SET status = ? WHERE id = ? AND single = 1").run(status, goalId);
  }

  dropTask(by: string, id: number, why: string): void {
    this.change((db) => {
      const task = this.task(id);
      this.closeSingle(db, task.goal_id, "dropped");
      db.query("UPDATE tasks SET status = 'dropped' WHERE id = ?").run(id);
      this.log(db, { goal: task.goal_id, task: id, by, kind: "decision", text: `Dropped “${task.title}”${why.trim() ? `: ${why.trim()}` : ""}` });
    });
  }

  note(by: string, goalId: number, text: string, kind: "note" | "decision" | "auto" = "note"): void {
    if (!text.trim()) throw new GoalError("Write something to record.");
    this.goal(goalId);
    this.change((db) => this.log(db, { goal: goalId, by, kind, text }));
  }

  /** Records a review, which sets when the next one is due. */
  reviewed(by: string, goalId: number, findings: string): void {
    if (!findings.trim()) throw new GoalError("Say what you found, and what you changed because of it.");
    this.goal(goalId);
    this.change((db) => this.log(db, { goal: goalId, by, kind: "review", text: findings }));
  }

  measured(by: string, goalId: number, value: number, text = ""): void {
    const goal = this.goal(goalId);
    if (!goal.measure) throw new GoalError(`G${goalId} has no measure. Give it one with: turboclaw goal edit G${goalId} --measure "…"`);
    if (!Number.isFinite(value)) throw new GoalError("Give a number.");
    this.change((db) => this.log(db, { goal: goalId, by, kind: "measure", text, value }));
  }

  // ── What agents are told ──────────────────────────────────────────────────

  private lastLogId(): number {
    return this.all<{ id: number }>("SELECT coalesce(max(id), 0) AS id FROM log")[0]?.id ?? 0;
  }

  /**
   * The brief for a session, if it needs one: when it starts, on the first
   * message of each day, and after anyone else has changed something. What the
   * agent changed itself it already knows.
   */
  briefFor(agent: string, session: string): string | null {
    if (!this.db) return null;
    const today = this.today();
    const [last] = this.all<{ day: string; log_id: number }>("SELECT day, log_id FROM briefed WHERE session = ?", session);
    if (last?.day === today) {
      const [changed] = this.all(
        `SELECT 1 FROM log l JOIN goals g ON g.id = l.goal_id WHERE l.id > ? AND l.by != ?
         AND (g.agent = ? OR EXISTS (SELECT 1 FROM tasks t WHERE t.goal_id = g.id AND t.agent = ?)) LIMIT 1`,
        last.log_id, agent, agent, agent
      );
      if (!changed) return null;
    }
    const brief = this.brief(agent);
    if (!brief) return null;
    this.change((db) => {
      db.query("INSERT OR REPLACE INTO briefed VALUES (?, ?, ?)").run(session, today, this.lastLogId());
      db.query("DELETE FROM briefed WHERE day < ?").run(addDays(today, -60));
    });
    return brief;
  }

  /** Where this agent's goals stand today. Null if it has none. */
  brief(agent: string): string | null {
    const goals = this.goals();
    const active = goals.filter((g) => g.status === "active" && (g.agent === agent || this.tasks(g.id).some((t) => t.agent === agent && t.status !== "done" && t.status !== "dropped")));
    const quiet = goals.filter((g) => g.agent === agent && (g.status === "draft" || g.status === "paused"));
    const singles = this.briefSingles(agent);
    if (!active.length && !quiet.length && !singles) return null;

    const parts = [`Where your goals and tasks stand on ${shortDay(this.today())}, from TurboClaw's records. Go by this rather than what you remember.`];
    for (const goal of active) parts.push(this.briefOne(goal, agent, active.length));
    if (quiet.length) parts.push(quiet.map((g) => `G${g.id} ${g.title}: ${g.status === "draft" ? `not agreed yet, so don't start on it. When your person brings it up, load the turboclaw-goals skill and carry on interviewing them: turboclaw goal show G${g.id} has the answers so far, so ask the next question that isn't settled, one at a time, until you can say it all back and they agree` : "paused, so leave it"}.`).join("\n"));
    if (singles) parts.push(singles);
    if (active.length || singles) {
      parts.push([
        "If you've been asked about something else, do that: this is only for when you work on these.",
        "You won't remember this session, and the next one will know only what you record. As you go:",
        "- turboclaw task start T1, then turboclaw task done T1 \"what you did\" --link <where it is>",
        "- turboclaw task wait T1 \"what you need\" when only your person can move it on, and tell them",
        "- turboclaw task answer T1 \"what they said\" when they do",
        "- turboclaw goal log G1 \"…\" for what the next session should know, with --decision for a choice and why",
        "- turboclaw goal help for the rest, such as adding tasks and changing the plan",
      ].join("\n"));
    }
    return `<goals>\n${parts.join("\n\n")}\n</goals>`;
  }

  private briefSingles(agent: string): string {
    const all = this.singles(addDays(this.today(), -2), agent);
    const lines: string[] = [];
    const list = (title: string, items: string[]) => {
      if (items.length) lines.push(`${title}:`, ...items.slice(0, 8).map((i) => `- ${i}`), ...(items.length > 8 ? [`- and ${items.length - 8} more`] : []));
    };
    const said = (t: GoalTask) => {
      const last = this.lastSaid(t);
      return last ? ` — ${oneLine(last.text, 400)}${last.link ? ` ${last.link}` : ""}` : "";
    };
    const isOpen = ({ task }: { task: GoalTask }) => task.status !== "done" && task.status !== "dropped";
    list("Single tasks for you", all.filter((s) => s.task.agent === agent && isOpen(s)).map(({ goal, task: t }) =>
      `T${t.id} ${oneLine(t.title, 200)}${t.details ? ` (${oneLine(t.details, 800)}${t.details.length > 800 ? ` turboclaw task show T${t.id} has the rest` : ""})` : ""}${goal.part_of ? `, for G${goal.part_of}` : ""}, from ${goal.agent === agent ? "your person" : goal.agent}${t.due ? `, for ${shortDay(t.due)}` : ""}${t.status === "waiting" ? ", WAITING" : ""}${said(t)}`));
    const given = all.filter((s) => s.goal.agent === agent && s.task.agent !== agent);
    list("Single tasks you gave to others", given.filter(isOpen).map(({ goal, task: t }) => `T${t.id} ${oneLine(t.title, 200)}${goal.part_of ? ` (for G${goal.part_of})` : ""}: ${t.agent}, ${t.status}${said(t)}`));
    list("Finished for you lately", given.filter((s) => !isOpen(s)).map(({ task: t }) => `T${t.id} ${oneLine(t.title, 200)}: ${t.agent}, ${t.status}${said(t)}`));
    return lines.join("\n");
  }

  private briefOne(goal: Goal, agent: string, goals: number): string {
    const today = this.today();
    const lines: string[] = [];
    const list = (title: string, items: string[], max = 8) => {
      if (!items.length) return;
      lines.push(`${title}:`, ...items.slice(0, max).map((i) => `- ${i}`));
      if (items.length > max) lines.push(`- and ${items.length - max} more`);
    };

    let when = `started ${shortDay(goal.start)}, with no end date`;
    if (goal.start > today) when = `starts ${shortDay(goal.start)}`;
    else if (goal.due && today > goal.due) when = `ENDED ${shortDay(goal.due)}. Work out how it went, tell your person, then: turboclaw goal done G${goal.id} "how it went"`;
    else if (goal.due) when = `day ${daysBetween(goal.start, today) + 1} of ${daysBetween(goal.start, goal.due) + 1}, ends ${shortDay(goal.due)}`;
    lines.push(`# G${goal.id} ${goal.title}`, `${when[0]!.toUpperCase()}${when.slice(1)}${goal.agent === agent ? "" : `. ${goal.agent} leads this, and you have tasks in it`}`);
    if (goal.outcome) lines.push(`Aim: ${oneLine(goal.outcome, 500)}`);
    if (goal.measure) {
      const readings = this.entries(goal.id, ["measure"]);
      const [now, first] = [readings[0], readings.at(-1)];
      lines.push(`Measure: ${goal.measure}${goal.target === null ? "" : `, target ${goal.target}`}. ${now ? `Latest ${now.value} on ${shortDay(now.day)}${first && first !== now ? `, from ${first.value} on ${shortDay(first.day)}` : ""}` : "Not measured yet"}. Record it with: turboclaw goal measure G${goal.id} <number>`);
    }
    if (goal.agent === agent) {
      lines.push(goal.ask_first
        ? "Your person has to agree changes to the plan before you make them."
        : "The plan and tasks are yours to change whenever it helps: do it, record why and carry on, without asking. The aim and end date aren't, and your own instructions still say what else needs asking about.");
    }
    if (goal.rules) lines.push(`Rules for this goal. Where your general instructions differ, go by these, unless those say there are no exceptions:\n${goal.rules.length > 2000 ? `${goal.rules.slice(0, 2000)}… (turboclaw goal show G${goal.id} has the rest)` : goal.rules}`);
    if (goal.plan) {
      const max = Math.max(800, Math.floor(3000 / goals));
      lines.push(goal.plan.length > max ? `Plan (the start of it: turboclaw goal show G${goal.id} has the rest):\n${goal.plan.slice(0, max)}…` : `Plan:\n${goal.plan}`);
    } else if (goal.agent === agent) lines.push(`There is no plan yet. Write one, and agree it with your person: turboclaw goal plan G${goal.id} --file <file> --why "first plan"`);

    const review = this.nextReview(goal);
    const [reviewed] = this.entries(goal.id, ["review"], 1);
    if (review && goal.agent === agent) {
      lines.push(review <= today
        ? `REVIEW DUE (${every(goal.review_every)}). Before anything else, load the turboclaw-goals skill and follow its “Reviewing” steps: are the results moving towards the aim, what worked, what didn't, and what should change? ${goal.ask_first ? "Keep to the plan for now. If it should change, add a task for your person to agree the change, and set it waiting with what you suggest and why. Then" : "Change the plan and the tasks to suit, yourself, now. Then"}: turboclaw goal review G${goal.id} "what you found and what you ${goal.ask_first ? "suggest" : "changed"}", line up tasks to last until the next review, and carry on with the day's work`
        : `Next review: ${shortDay(review)}`);
    }
    if (reviewed) lines.push(`Last review, ${shortDay(reviewed.day)}: ${oneLine(reviewed.text, 600)}`);

    const open = this.tasks(goal.id).filter((t) => t.status !== "done" && t.status !== "dropped");
    const mine = open.filter((t) => t.agent === agent);
    const said = (t: GoalTask) => {
      const last = this.lastSaid(t);
      return last ? ` — ${last.kind === "answer" ? "answered: " : ""}${oneLine(last.text, 300)}` : "";
    };
    const describe = (t: GoalTask) => `T${t.id} ${oneLine(t.title, 200)}${t.details ? ` (${oneLine(t.details, 300)}${t.details.length > 300 ? ` turboclaw task show T${t.id} has the rest` : ""})` : ""}`;
    const routines = mine.filter((t) => t.every && t.status !== "waiting").map((t) => ({ t, p: this.routine(t, goal) }));
    list("Regular work", routines.map(({ t, p }) => {
      const week = t.every === "week" ? "this week" : "today";
      const last = this.lastSaid(t);
      const now = p.isDoneNow ? `DONE ${week}` : p.isDueNow ? `NOT DONE yet ${week}` : "not one of its days";
      return `${describe(t)}, every ${t.every}: ${now}. ${p.done} done so far${p.missed ? `, ${p.missed} missed` : ""}${p.left === null ? "" : `, ${p.left} to go`}${last?.kind === "answer" ? said(t) : ""}`;
    }));
    const once = mine.filter((t) => !t.every);
    list("Started, not finished", once.filter((t) => t.status === "doing").map((t) => describe(t) + said(t)));
    const todo = once.filter((t) => t.status === "todo" && !this.isBlocked(t));
    list("Overdue", todo.filter((t) => t.due && t.due < today).map((t) => `${describe(t)}, due ${shortDay(t.due!)}${said(t)}`));
    list("Due today", todo.filter((t) => t.due === today).map((t) => describe(t) + said(t)));
    list("Next, in order", todo.filter((t) => !t.due).map((t) => describe(t) + said(t)), 5);
    list("Later", todo.filter((t) => t.due && t.due > today).map((t) => `${describe(t)}, ${shortDay(t.due!)}`), 5);
    list("Not until something else is done", once.filter((t) => t.status === "todo" && this.isBlocked(t)).map((t) => `${describe(t)}, after T${t.after_id} (${this.task(t.after_id!).agent})`), 5);
    list("Waiting, so leave these unless you have the answer", mine.filter((t) => t.status === "waiting").map((t) => describe(t) + said(t)));
    list("Other agents are doing", open.filter((t) => t.agent !== agent).map((t) => `${describe(t)}: ${t.agent}, ${t.status}${t.status === "waiting" || t.status === "doing" ? said(t) : ""}`), 8);
    const isOver = goal.due !== null && today >= goal.due;
    if (goal.agent === agent && !isOver && open.every((t) => t.agent === agent) && !once.some((t) => t.status === "todo" || t.status === "doing")) {
      lines.push(routines.length
        ? `NOTHING IS LINED UP for the regular work. Before today's, decide what it will be each time for the next week, going by the aim, the plan and what has done well, and without repeating what's finished. Add each as a task of its own, with no --every: turboclaw task add G${goal.id} "the topic or step". Then do the first. Only skip this if the regular work is the same every time.`
        : `NOTHING IS LINED UP. Work out what comes next from the aim, the plan and what has done well, and add the next week or so of tasks: turboclaw task add G${goal.id} "…". Then do the first.`);
    }

    const entry = (e: LogEntry) => `${shortDay(e.day)}${e.by === agent ? "" : ` (${e.by})`}: ${oneLine(e.text, 300)}${e.link ? ` ${e.link}` : ""}`;
    const done = this.entries(goal.id, ["done"]);
    list(`Finished so far (${done.length}; turboclaw goal results G${goal.id} lists them all, turboclaw goal search finds things)`, done.slice(0, 7).map(entry));
    list("Latest decisions", this.entries(goal.id, ["decision", "plan"], 5).filter((e) => e.text).map(entry));
    list("Latest notes", this.entries(goal.id, ["note", "auto"], 20).filter((e) => e.text).slice(0, 5).map(entry));
    return lines.join("\n");
  }

  // ── Knowing when to stop ──────────────────────────────────────────────────

  /**
   * After a session for a goal: count what it was meant to get done and didn't.
   * What has been tried too often waits for the person, and a goal whose lead
   * keeps getting nowhere is paused, rather than using up tokens for ever.
   * Returns what the person should be told, for the lead to send.
   */
  countTries(goalId: number, agent: string, since: number, name = agent): string[] {
    const news: string[] = [];
    const goal = this.goal(goalId);
    if (goal.status !== "active") return news;
    const said = this.all<LogEntry>("SELECT * FROM log WHERE goal_id = ? AND by = ? AND at >= ? AND kind != 'auto'", goalId, agent, since);
    const finishedSomething = said.some((e) => e.kind === "done");
    const isNew = (t: GoalTask) => this.all("SELECT 1 FROM log WHERE task_id = ? AND at < ? LIMIT 1", t.id, since).length === 0;
    const today = this.today();

    this.change((db) => {
      for (const task of this.ready(goal, agent)) {
        // One it hadn't got to yet isn't a failure, if it got something else done
        const wasMeant = goal.single === 1 || task.status === "doing" || (!finishedSomething && (task.every !== null || (task.due !== null && task.due <= today)));
        if (!wasMeant || isNew(task)) continue;
        const spoke = said.some((e) => (e.task_id === task.id && e.kind !== "started") || new RegExp(`\\bT${task.id}\\b`).test(e.text));
        const strikes = task.strikes + (spoke ? 1 : 2);
        db.query("UPDATE tasks SET strikes = ? WHERE id = ?").run(strikes, task.id);
        if (strikes < MAX_STRIKES) continue;
        const last = this.lastSaid(task) ?? this.entries(goalId, ["auto", "note"], 1)[0];
        db.query("UPDATE tasks SET status = 'waiting' WHERE id = ?").run(task.id);
        this.log(db, { goal: goalId, task: task.id, by: "turboclaw", kind: "waiting", text: `${agent} has been woken for this several times and hasn't finished it, so it's stopped trying. Say what to do differently, or drop it.${last ? ` The last thing noted was: ${oneLine(last.text, 300)}` : ""}` });
        news.push(`${agent === goal.agent ? "I've" : `${name} has`} stopped trying “${task.title}”${goal.single ? "" : `, for the goal “${goal.title}”`}, because several tries got nowhere.${last ? ` The last note was: ${oneLine(last.text, 400)}` : ""}\n\nReply with what to do differently, or tell me to drop it.`);
      }

      if (agent !== goal.agent || goal.single) return;
      const isOver = goal.due !== null && today > goal.due;
      const strikes = said.length && !isOver ? 0 : goal.strikes + 1;
      db.query("UPDATE goals SET strikes = ? WHERE id = ?").run(strikes, goalId);
      if (strikes < 3) return;
      news.push(isOver
        ? `The goal “${goal.title}” ended on ${shortDay(goal.due!)} but was never closed, so I've paused it. Shall I finish it, or carry on until a later date?`
        : `I've paused the goal “${goal.title}”, because I worked on it three times and had nothing to show for it. Reply to start it again, or to change the plan.`);
      this.setStatus("turboclaw", goalId, "paused", isOver ? "It ended, but was never closed. Finish it, or give it a later end date and start it again" : `${agent} was woken for it three times and recorded nothing. See Activity for what happened, then start it again`);
    });
    return news;
  }

  // ── Keeping it safe ───────────────────────────────────────────────────────

  /** Whether this agent has recorded anything about a goal since a moment ago. */
  recordedSince(goalId: number, agent: string, at: number): boolean {
    return this.all("SELECT 1 FROM log WHERE goal_id = ? AND by = ? AND kind != 'auto' AND at >= ? LIMIT 1", goalId, agent, at).length > 0;
  }
}

/** Which goal a job is for, from the job's id. */
export function goalOfJob(jobId: string | undefined): number | null {
  const id = jobId?.match(/^goal-(\d+)$/)?.[1];
  return id ? Number(id) : null;
}

/** After a session that TurboClaw started for a goal: if the agent recorded nothing, say so for the next one. */
export function noteSession(goals: Goals, goalId: number, agent: string, startedAt: number, result: { success: boolean; output?: string; error?: string }): void {
  const { status } = goals.goal(goalId);
  if (status === "done" || status === "dropped" || (result.success && goals.recordedSince(goalId, agent, startedAt))) return;
  const said = result.output?.replace(/\s+/g, " ").trim().slice(0, 600);
  const how = result.success ? "This session ended without recording anything" : `This session failed (${(result.error ?? "unknown error").replace(/\s+/g, " ").slice(0, 200)}), so check what was left half done`;
  goals.note("turboclaw", goalId, `${how}.${said ? ` It said: ${said}` : ""}`, "auto");
}
