import fs from "fs";
import os from "os";
import path from "path";
import { parseArgs } from "util";
import { plainText } from "../plain-text";
import { loadConfig, type Config } from "../../config/index";
import { GoalError, Goals, every, goalsFile, shortDay, type Goal, type GoalStatus, type GoalTask, type LogEntry } from "../../lib/goals";
import { tellPerson } from "../../lib/person";
import { readWake, removeWake, returnResult, setWake, wakeAgents } from "../../lib/goal-wake";

const HELP = `Goals: work that goes on for days or weeks

You forget everything between sessions. A goal remembers for you: its aim, its
plan, its tasks and what has been done. When a session starts, you are told where
each of your goals stands.

Setting one up
  First interview your person, one question at a time, waiting for each answer. The
  turboclaw-goals skill says how. Skip it only if they tell you to decide for yourself.
  1. Work out the aim, how you'll know it's working, and a plan. The plan says how
     you'll get there and what a normal day looks like. It isn't a list of tasks.
       turboclaw goal add "Double sign-ups from search" --outcome "200 a week by the end of January" \\
         --due 2027-01-31 --measure "sign-ups a week" --target 200 --plan-file plan.md
  2. Add tasks: what repeats, then the first things to do, in order.
       turboclaw task add G1 "Research, write and publish one article" --every weekday
       turboclaw task add G1 "Article: reading old parish registers"
       turboclaw task add G1 "Check rankings and adjust the plan" --every fri
     When a regular task uses up one from the list, mark both as done.
     You'll be told to review progress every 7 days. If your person wants it more or less
     often, or the goal is short, set it: --review day, week, month, never or a number of days.
     After that you change the plan yourself as you learn. If your person wants to agree
     changes first, add --ask yes. If they say what you may or may not do for this goal,
     such as publishing without asking, add it in their words with --rules "…".
  3. Show your person the plan. When they agree, or if they've told you to go ahead:
       turboclaw goal start G1
       turboclaw goal wake G1 "0 9 * * 1-5"        you'll be woken then if there's work due

Goals
  goal                                   list everyone's
  goal show G1                           the whole plan, tasks and history
  goal results G1                        everything finished so far
  goal search <words>                    find anything done or decided, in any goal
  goal add <title> [--agent id] [--outcome] [--start] [--due] [--measure] [--target] [--review] [--ask yes|no] [--rules] [--plan-file]
  goal edit G1 [--title] [--outcome] [--due] [--measure] [--target] [--review] [--ask yes|no] [--rules] [--why]
  goal plan G1 --file plan.md --why "…"  replace the plan. The old one is kept
  goal log G1 "…" [--decision]           what the next session should know
  goal review G1 "…"                     what a review found, and what you changed
  goal measure G1 142 ["…"]              record how it's going
  goal wake G1 "0 9 * * 1-5"             when to work on it (or: off)
  goal work G1                           wake everyone who has work to do for it now
  goal start | pause | done | drop G1 ["why, or how it went"]

A single job for another agent
  task add <title> --for agent [--details "…"] [--due 2027-01-15] [--part-of G1]
                                         they're woken to do it now, or on that day, and you're
                                         woken with the result. If it helps with a goal, even one
                                         that isn't agreed yet, always say which with --part-of:
                                         your person sees it on that goal's page
  task list                              the ones still open, and those just finished

Tasks
  task add G1 <title> [--due 2027-01-15 | --every day|weekday|week|mon,thu] [--details]
           [--for agent] [--after T1]     for another agent, or not until T1 is done
  task show T1                           its details and history
  task start T1
  task done T1 "what you did" [--link address or path]
  task again T1 "what to fix"            send it back to be done better
  task wait T1 "what you need"           only your person, or something else, can move it on
  task answer T1 "what they said"
  task edit T1 [--title] [--details] [--due] [--for]
  task edit T1 --part-of G1              for a single job: the goal it helps with (or: none)
  task drop T1 "why"

Dates are YYYY-MM-DD. For a file, - means standard input.`;

const OPTIONS = Object.fromEntries(
  ["agent", "outcome", "start", "due", "measure", "target", "plan-file", "title", "why", "file", "after", "review", "ask", "rules", "every", "details", "for", "link", "part-of"].map((name) => [name, { type: "string" as const }])
);

function idOf(text: string | undefined, letter: "G" | "T"): number {
  const id = text?.match(new RegExp(`^${letter}?(\\d+)$`, "i"))?.[1];
  if (!id) throw new GoalError(`Say which ${letter === "G" ? "goal, such as G1" : "task, such as T1"}.`);
  return Number(id);
}

const readText = (file: string) => fs.readFileSync(file === "-" ? 0 : file, "utf-8");
const number = (text: string | undefined) => {
  if (text === undefined) return undefined;
  const value = Number(text.replace(/,/g, ""));
  if (!text.trim() || !Number.isFinite(value)) throw new GoalError(`“${text}” isn't a number.`);
  return value;
};

const PERIODS: Record<string, number | null> = { never: null, day: 1, week: 7, month: 30 };
/** Undefined when it wasn't given, and null for never. */
function reviewDays(text: string | undefined): number | null | undefined {
  if (text === undefined) return undefined;
  return Object.hasOwn(PERIODS, text) ? PERIODS[text]! : number(text) || null;
}

function yesOrNo(text: string | undefined): boolean | undefined {
  if (text !== undefined && text !== "yes" && text !== "no") throw new GoalError("Use --ask yes, or --ask no.");
  return text === undefined ? undefined : text === "yes";
}

function taskLine(goals: Goals, goal: Goal, t: GoalTask): string {
  const p = t.every ? goals.routine(t, goal) : null;
  const how = p ? `every ${t.every}, ${p.done} done${p.missed ? `, ${p.missed} missed` : ""}` : t.due ? `due ${t.due}` : t.after_id ? `after T${t.after_id}` : "";
  return `  T${t.id} [${t.status}] ${t.title}${how ? ` (${how})` : ""}${t.agent === goal.agent ? "" : ` @${t.agent}`}${t.details ? `\n      ${t.details.replace(/\n/g, "\n      ")}` : ""}`;
}
const logLine = (e: LogEntry) => `  ${e.day} ${e.by} [${e.kind}${e.task_id ? ` T${e.task_id}` : ""}] ${e.value === null ? "" : `${e.value} `}${e.text}${e.link ? ` ${e.link}` : ""}`;

async function goalCommand(goals: Goals, by: string, args: string[], flags: Record<string, string | boolean | undefined>, config: Config, tasksDir: string, queueDir: string): Promise<number> {
  const [command, first, ...rest] = args;
  const flag = (name: string) => flags[name] as string | undefined;
  const text = rest.join(" ");
  const finish = (status: GoalStatus, said: string) => {
    const goal = goals.setStatus(by, idOf(first, "G"), status, text);
    if (status === "done" || status === "dropped") removeWake(tasksDir, goal.id);
    console.log(`G${goal.id} ${said}.`);
  };

  switch (command) {
    case undefined:
    case "list": {
      const all = goals.goals();
      if (!all.length) console.log("No goals yet. To start one, see: turboclaw goal help");
      for (const g of all) {
        const open = goals.tasks(g.id).filter((t) => t.status !== "done" && t.status !== "dropped").length;
        console.log(`G${g.id} [${g.status}] ${g.title} — ${g.agent}${g.due ? `, until ${g.due}` : ""}, ${goals.entries(g.id, ["done"]).length} done, ${open} open`);
      }
      return 0;
    }
    case "add": {
      const agent = flag("agent") ?? (by === "person" ? undefined : by);
      if (!agent || !config.agents[agent]) throw new GoalError(agent ? `There is no agent called ${agent}.` : "Say whose goal it is, with --agent.");
      const planFile = flag("plan-file");
      const goal = goals.add(by, {
        agent, title: [first, ...rest].filter(Boolean).join(" "), outcome: flag("outcome"), start: flag("start"), due: flag("due"),
        measure: flag("measure"), target: number(flag("target")), review: reviewDays(flag("review")), askFirst: yesOrNo(flag("ask")), rules: flag("rules"), plan: planFile ? readText(planFile) : undefined,
      });
      console.log(`Added G${goal.id} as a draft. Add its tasks, agree the plan with your person, then: turboclaw goal start G${goal.id}`);
      return 0;
    }
    case "show": {
      const goal = goals.goal(idOf(first, "G"));
      const wake = await readWake(tasksDir, goal.id);
      console.log(`G${goal.id} [${goal.status}] ${goal.title}\nAgent: ${goal.agent}\nFrom ${goal.start}${goal.due ? ` to ${goal.due}` : ", no end date"}\nWorks on it: ${wake?.enabled ? `${wake.schedule} (${config.timezone})` : "only when asked"}\nReviewed: ${every(goal.review_every)}${goals.nextReview(goal) ? `, next on ${goals.nextReview(goal)}` : ""}\nPlan changes: ${goal.ask_first ? "agreed with the person first" : "made by the agent itself"}`);
      if (goal.rules) console.log(`Rules: ${goal.rules}`);
      if (goal.outcome) console.log(`Aim: ${goal.outcome}`);
      if (goal.measure) console.log(`Measure: ${goal.measure}${goal.target === null ? "" : `, target ${goal.target}`}`);
      console.log(`\nPlan\n${goal.plan || "  None yet"}\n\nTasks`);
      for (const t of goals.tasks(goal.id)) console.log(taskLine(goals, goal, t));
      const parts = goals.partsOf(goal.id);
      if (parts.length) console.log("\nSingle jobs that help with it");
      for (const { goal: own, task: t } of parts) {
        const last = goals.lastSaid(t);
        console.log(`${taskLine(goals, own, { ...t, details: "" })}${last ? `\n      ${last.text.replace(/\s+/g, " ").slice(0, 300)}${last.link ? ` ${last.link}` : ""}` : ""}`);
      }
      console.log("\nHistory, newest first");
      for (const e of goals.entries(goal.id).filter((e) => e.text)) console.log(logLine(e));
      return 0;
    }
    case "results": {
      const done = goals.entries(idOf(first, "G"), ["done"]);
      for (const e of done) console.log(logLine(e));
      console.log(`${done.length} finished.`);
      return 0;
    }
    case "search": {
      const found = goals.search([first, ...rest].filter(Boolean).join(" "));
      for (const e of found) console.log(`G${e.goal_id}${logLine(e)}`);
      console.log(found.length ? `${found.length}${found.length === 50 ? " or more" : ""} found, newest first.` : "Nothing found.");
      return 0;
    }
    case "edit": {
      const goal = goals.edit(by, idOf(first, "G"), { title: flag("title"), outcome: flag("outcome"), due: flag("due"), measure: flag("measure"), target: number(flag("target")), review: reviewDays(flag("review")), askFirst: yesOrNo(flag("ask")), rules: flag("rules") }, flag("why"));
      console.log(`G${goal.id} changed.`);
      return 0;
    }
    case "plan": {
      const id = idOf(first, "G");
      const file = flag("file");
      if (!file) {
        console.log(goals.goal(id).plan || "No plan yet.");
        return 0;
      }
      if (!flag("why")) throw new GoalError("Say why it's changing, with --why.");
      goals.setPlan(by, id, readText(file), flag("why")!);
      console.log(`G${id} has a new plan.`);
      return 0;
    }
    case "log":
      goals.note(by, idOf(first, "G"), text, flags.decision ? "decision" : "note");
      console.log("Recorded.");
      return 0;
    case "review": {
      const goal = goals.goal(idOf(first, "G"));
      goals.reviewed(by, goal.id, text);
      const next = goals.nextReview(goal);
      console.log(`Recorded.${next ? ` The next review is on ${shortDay(next)}.` : ""}`);
      return 0;
    }
    case "measure": {
      const value = number(rest[0]);
      if (value === undefined) throw new GoalError("Give a number.");
      goals.measured(by, idOf(first, "G"), value, rest.slice(1).join(" "));
      console.log("Recorded.");
      return 0;
    }
    case "wake": {
      const goal = goals.goal(idOf(first, "G"));
      if (!text) throw new GoalError(`Say when, such as "0 9 * * 1-5", or: off`);
      if (text === "off") {
        removeWake(tasksDir, goal.id);
        console.log(`G${goal.id} will only be worked on when asked.`);
        return 0;
      }
      const next = await setWake(tasksDir, goal, text, config);
      const at = new Intl.DateTimeFormat("en-GB", { timeZone: config.timezone, dateStyle: "medium", timeStyle: "short" }).format(next);
      console.log(`G${goal.id} will be worked on at those times, by whoever has something to do. Next: ${at} (${config.timezone}).${goal.status === "active" ? "" : ` It won't happen until the goal is started: turboclaw goal start G${goal.id}`}`);
      return 0;
    }
    // Used by the job that wakes them: 0 to go ahead, 1 for nothing to do
    case "due": return goals.workers(idOf(first, "G")).length ? 0 : 1;
    case "work": {
      const id = idOf(first, "G");
      const goal = goals.goal(id);
      if (goal.status !== "active") throw new GoalError(`G${id} isn't under way. To start it: turboclaw goal start G${id}`);
      // Whoever is asking is awake already
      const woken = await wakeAgents(goals, id, goals.workers(id).filter((a) => a !== by), config, queueDir);
      console.log(woken.length ? `Woke ${woken.join(", ")}.${by === "person" ? "" : " They work by themselves, so don't wait: finish here, and you'll be woken when there's something for you."}` : "Nobody else has anything to do for it now.");
      return 0;
    }
    case "brief": {
      const agent = first ?? (by === "person" ? "" : by);
      console.log(goals.brief(agent) ?? `${agent || "That agent"} has no goals under way.`);
      return 0;
    }
    case "start": finish("active", "is under way"); return 0;
    case "pause": finish("paused", "is paused"); return 0;
    case "done": finish("done", "is finished"); return 0;
    case "drop": finish("dropped", "is dropped"); return 0;
    case "help":
      console.log(HELP);
      return 0;
    default: throw new GoalError(`There is no command “goal ${command}”. See: turboclaw goal help`);
  }
}

async function taskCommand(goals: Goals, by: string, args: string[], flags: Record<string, string | boolean | undefined>, config: Config, queueDir: string): Promise<number> {
  const [command, first, ...rest] = args;
  const flag = (name: string) => flags[name] as string | undefined;
  const text = rest.join(" ");
  const agent = flag("for");
  if (agent && !config.agents[agent]) throw new GoalError(`There is no agent called ${agent}.`);
  const say = (t: GoalTask, what: string) => console.log(`T${t.id} ${what}: ${t.title}`);

  switch (command) {
    case "add": {
      if (!/^G?\d+$/i.test(first ?? "")) {
        if (!agent) throw new GoalError("Say who it's for, with --for, or which goal it's part of, such as G1.");
        if (flag("every") || flag("after")) throw new GoalError("For --every or --after, make it part of a goal: turboclaw goal help");
        const during = Number(process.env.TURBOCLAW_GOAL_ID) || undefined;
        const task = goals.addSingle(by, agent, { title: [first, ...rest].filter(Boolean).join(" "), details: flag("details"), due: flag("due"), partOf: flag("part-of") ? idOf(flag("part-of"), "G") : undefined }, during);
        const name = config.agents[agent]!.name;
        const isLater = Boolean(task.due && task.due > goals.today());
        if (!isLater) await wakeAgents(goals, task.goal_id, [agent], config, queueDir);
        console.log(`T${task.id} given to ${name}, who ${isLater ? `will be woken for it on ${shortDay(task.due!)}` : "has been woken to do it"}.${by === "person" ? "" : " Don't wait for it: you'll be woken with the result."}`);
        return 0;
      }
      if (flag("part-of")) throw new GoalError(`That's already a task in G${idOf(first, "G")}, so leave out --part-of.`);
      const after = flag("after");
      const task = goals.addTask(by, idOf(first, "G"), { title: text, agent, details: flag("details"), due: flag("due"), every: flag("every"), after: after ? idOf(after, "T") : undefined });
      say(task, "added");
      if (agent && agent !== by) console.log(`${agent} will be woken for it when the goal is next worked on. For now: turboclaw goal work G${task.goal_id}`);
      return 0;
    }
    case "show": {
      const task = goals.task(idOf(first, "T"));
      const goal = goals.goal(task.goal_id);
      console.log(`${goal.single ? `From ${goal.agent === task.agent ? "a person" : goal.agent}${goal.part_of ? `, for G${goal.part_of}` : ""}` : `G${goal.id}`}\n${taskLine(goals, goal, task)}`);
      for (const e of goals.entries(task.goal_id).filter((e) => e.task_id === task.id && e.text)) console.log(logLine(e));
      return 0;
    }
    case "list": {
      const singles = goals.singles(goals.today());
      for (const { goal, task: t } of singles) {
        const last = goals.lastSaid(t);
        console.log(`T${t.id} [${t.status}] ${t.title} — ${t.agent}${goal.agent === t.agent ? "" : `, for ${goal.agent}`}${goal.part_of ? `, part of G${goal.part_of}` : ""}${t.due ? `, on ${t.due}` : ""}${last ? `\n    ${last.text.replace(/\s+/g, " ").slice(0, 300)}${last.link ? ` ${last.link}` : ""}` : ""}`);
      }
      console.log(singles.length ? "Tasks in goals are under: turboclaw goal show G1" : "No single tasks. Those in goals are under: turboclaw goal show G1");
      return 0;
    }
    case "again": {
      const task = goals.sendBack(by, idOf(first, "T"), text);
      const woken = goals.goal(task.goal_id).status === "active" ? await wakeAgents(goals, task.goal_id, [task.agent], config, queueDir) : [];
      console.log(`T${task.id} sent back${woken.length ? `, and ${config.agents[task.agent]?.name ?? task.agent} has been woken to fix it. Don't wait for it` : ""}.`);
      return 0;
    }
    case "start": say(goals.startTask(by, idOf(first, "T")), "started"); return 0;
    case "done": {
      const task = goals.finishTask(by, idOf(first, "T"), text, flag("link"));
      say(task, "done");
      const freed = await wakeAgents(goals, task.goal_id, goals.freedBy(task.id).filter((a) => a !== by), config, queueDir);
      if (freed.length) console.log(`Woke ${freed.join(", ")}, who can go on now.`);
      if (await returnResult(goals, task.id, config, queueDir)) console.log(`${goals.goal(task.goal_id).agent} has been told.`);
      return 0;
    }
    case "wait": {
      const id = idOf(first, "T");
      goals.waitTask(by, id, text);
      const task = goals.task(id);
      const goal = goals.goal(task.goal_id);
      // The lead tells its person itself. Nobody reads what the others say, so the lead's bot passes it on
      const isTold = by !== goal.agent && by !== "person" && goal.status === "active"
        && await tellPerson(config, goal.agent, `${config.agents[by]?.name ?? by} needs an answer for “${task.title}”${goal.single ? "" : `, for the goal “${goal.title}”`}:\n\n${text}\n\nReply here and I'll pass it on.`, queueDir);
      console.log(isTold ? "Recorded, and your person has been asked on Telegram." : by === goal.agent ? "Recorded. Tell your person what you need." : "Recorded. Your person can see it in the dashboard.");
      return 0;
    }
    case "answer": {
      const id = idOf(first, "T");
      goals.answerTask(by, id, text);
      const task = goals.task(id);
      const woken = task.agent !== by && goals.goal(task.goal_id).status === "active" ? await wakeAgents(goals, task.goal_id, [task.agent], config, queueDir) : [];
      console.log(woken.length ? `Recorded. Woke ${task.agent} to carry on.` : "Recorded, and ready to carry on.");
      return 0;
    }
    case "edit":
      if (flag("part-of")) goals.setPartOf(by, idOf(first, "T"), flag("part-of") === "none" ? null : idOf(flag("part-of"), "G"));
      say(goals.editTask(idOf(first, "T"), { title: flag("title"), details: flag("details"), due: flag("due"), agent }), "changed"); return 0;
    case "drop": {
      const id = idOf(first, "T");
      goals.dropTask(by, id, text);
      if (goals.goal(goals.task(id).goal_id).agent !== by) await returnResult(goals, id, config, queueDir);
      console.log("Dropped.");
      return 0;
    }
    case undefined:
    case "help": console.log(HELP); return 0;
    default: throw new GoalError(`There is no command “task ${command}”. See: turboclaw goal help`);
  }
}

/** Runs `turboclaw goal …` or `turboclaw task …`, and returns the exit code. */
export async function goalsCommand(kind: "goal" | "task", argv: string[], baseDir = path.join(os.homedir(), ".turboclaw")): Promise<number> {
  let goals: Goals | undefined;
  try {
    const { values, positionals } = parseArgs({ args: argv.map(plainText), options: { ...OPTIONS, decision: { type: "boolean" }, help: { type: "boolean", short: "h" } }, allowPositionals: true });
    if (values.help) {
      console.log(HELP);
      return 0;
    }
    const config = await loadConfig(path.join(baseDir, "config.yaml"));
    goals = new Goals(goalsFile(baseDir), () => config.timezone);
    const by = process.env.TURBOCLAW_AGENT_ID || "person";
    const flags = values as Record<string, string | boolean | undefined>;
    return kind === "goal" ? await goalCommand(goals, by, positionals, flags, config, path.join(baseDir, "tasks"), path.join(baseDir, "queue")) : await taskCommand(goals, by, positionals, flags, config, path.join(baseDir, "queue"));
  } catch (error) {
    console.error((error as Error).message);
    // 1 would tell the scheduler there's nothing to do, when something is wrong
    return 2;
  } finally {
    goals?.close();
  }
}
