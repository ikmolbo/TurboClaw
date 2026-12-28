import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { Goals, goalOfJob, noteSession, type Goal } from "../../src/lib/goals";

let dir: string;
let goals: Goals;
let now: Date;
/** Noon on a day. */
const on = (day: string) => { now = new Date(`${day}T12:00:00Z`); };
const file = () => path.join(dir, "goals.db");
const make = (input: object = {}): Goal => goals.setStatus("person", goals.add("roger", { agent: "roger", title: "Grow", due: "2027-01-29", ...input }).id, "active");

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "turboclaw-goals-"));
  on("2027-01-04"); // A Monday
  goals = new Goals(file(), () => "Europe/London", () => now);
});
afterEach(() => {
  goals.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("nothing is created until there's a goal", () => {
  expect(goals.goals()).toEqual([]);
  expect(goals.briefFor("roger", "s1")).toBeNull();
  goals.backUp();
  expect(fs.readdirSync(dir)).toEqual([]);
  make();
  expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
});

describe("regular tasks", () => {
  test("count what was done, missed and is still to come", () => {
    const { id } = make();
    const task = goals.addTask("roger", id, { title: "Publish an article", every: "weekday" });
    expect(goals.routine(task)).toEqual({ isDoneNow: false, isDueNow: true, done: 0, missed: 0, left: 20 });
    goals.finishTask("roger", task.id, "First article");
    expect(goals.routine(task)).toEqual({ isDoneNow: true, isDueNow: true, done: 1, missed: 0, left: 19 });
    expect(() => goals.finishTask("roger", task.id, "Another")).toThrow("already done for today");
    // Nothing on Tuesday or Wednesday
    on("2027-01-07");
    expect(goals.routine(task)).toMatchObject({ isDoneNow: false, done: 1, missed: 2, left: 17 });
    // Not at weekends
    on("2027-01-09");
    expect(goals.routine(task)).toMatchObject({ isDueNow: false, missed: 4 });
  });

  test("don't count days when the goal was paused", () => {
    const { id } = make();
    const task = goals.addTask("roger", id, { title: "Post", every: "day" });
    goals.setStatus("person", id, "paused");
    on("2027-01-08");
    goals.setStatus("person", id, "active");
    on("2027-01-10");
    expect(goals.routine(task).missed).toBe(2); // Friday and Saturday
  });

  test("can be weekly, or on some days", () => {
    const { id } = make();
    const weekly = goals.addTask("roger", id, { title: "Report", every: "week" });
    const some = goals.addTask("roger", id, { title: "Newsletter", every: "Tue, Thu" });
    on("2027-01-06");
    goals.finishTask("roger", weekly.id, "Sent");
    expect(goals.routine(weekly)).toMatchObject({ isDoneNow: true, isDueNow: true, missed: 0, left: 3 });
    expect(goals.routine(some)).toMatchObject({ isDueNow: false, missed: 1 });
    on("2027-01-18");
    expect(goals.routine(weekly)).toMatchObject({ isDoneNow: false, missed: 1, left: 2 });
    expect(() => goals.addTask("roger", id, { title: "x", every: "month" })).toThrow("--every");
  });

  test("use the day where the person is", () => {
    const task = goals.addTask("roger", make({ due: "2027-07-30" }).id, { title: "Post", every: "day" });
    now = new Date("2027-06-10T23:30:00Z"); // Already the 11th in London
    goals.finishTask("roger", task.id, "Posted");
    expect(goals.entries(1, ["done"])[0]!.day).toBe("2027-06-11");
  });
});

describe("whether to wake the agent", () => {
  test("only when it's under way and there's something it can do", () => {
    const draft = goals.add("roger", { agent: "roger", title: "Grow", due: "2027-01-29" });
    expect(goals.hasWork(draft.id)).toBe(false);
    goals.setStatus("person", draft.id, "active");
    expect(goals.hasWork(draft.id)).toBe(true); // It has no tasks, so it needs planning

    const daily = goals.addTask("roger", draft.id, { title: "Post", every: "day" });
    goals.addTask("roger", draft.id, { title: "Later", due: "2027-01-10" });
    goals.addTask("roger", draft.id, { title: "Somebody else's", agent: "sam" });
    expect(goals.hasWork(draft.id)).toBe(true);
    goals.finishTask("roger", daily.id, "Posted");
    expect(goals.hasWork(draft.id)).toBe(false);

    on("2027-01-05");
    goals.waitTask("roger", daily.id, "Which account?");
    expect(goals.hasWork(draft.id)).toBe(false);
    goals.answerTask("person", daily.id, "The main one");
    expect(goals.hasWork(draft.id)).toBe(true);
    goals.setStatus("person", draft.id, "paused");
    expect(goals.hasWork(draft.id)).toBe(false);
  });

  test("and once it's over, to say how it went", () => {
    const { id } = make();
    goals.addTask("roger", id, { title: "Later", due: "2027-03-01" });
    expect(goals.hasWork(id)).toBe(false);
    on("2027-01-30");
    expect(goals.hasWork(id)).toBe(true);
    expect(goals.brief("roger")).toContain("ENDED Fri 29 Jan");
  });
});

describe("reviews", () => {
  test("come round as often as they're set to, until the end", () => {
    const { id } = make();
    goals.addTask("roger", id, { title: "Later", due: "2027-01-28" });
    expect(goals.nextReview(goals.goal(id))).toBe("2027-01-11");
    expect(goals.hasWork(id)).toBe(false);
    expect(goals.brief("roger")).toContain("Next review: Mon 11 Jan");

    on("2027-01-12"); // A day late, and worth waking for by itself
    expect(goals.hasWork(id)).toBe(true);
    expect(goals.brief("roger")).toContain("REVIEW DUE (every 7 days)");
    goals.reviewed("roger", id, "Short ones do best, so more of those");
    expect(goals.hasWork(id)).toBe(false);
    expect(goals.brief("roger")).toContain("Last review, Tue 12 Jan: Short ones do best");
    expect(goals.nextReview(goals.goal(id))).toBe("2027-01-19");

    expect(goals.briefFor("roger", "s1")).toContain("G1");
    goals.edit("person", id, { review: 10 });
    expect(goals.nextReview(goals.goal(id))).toBe("2027-01-22");
    expect(goals.briefFor("roger", "s1")).toContain("Changed reviews from every 7 days to every 10 days");
    goals.edit("person", id, { review: 30 });
    expect(goals.nextReview(goals.goal(id))).toBeNull(); // It'll be over by then
    goals.edit("person", id, { review: null });
    on("2027-01-27");
    expect(goals.hasWork(id)).toBe(false);
    expect(() => goals.edit("person", id, { review: 1.5 })).toThrow("1 to 365");
  });

  test("the agent changes the plan itself, unless it's told to ask", () => {
    const { id } = make({ plan: "Daily" });
    on("2027-01-11");
    expect(goals.brief("roger")).toContain("yours to change");
    expect(goals.brief("roger")).toContain("Change the plan and the tasks to suit, yourself, now");
    goals.edit("person", id, { askFirst: true });
    expect(goals.brief("roger")).toContain("has to agree changes");
    expect(goals.brief("roger")).toContain("Keep to the plan for now");
    expect(goals.brief("roger")).not.toContain("yours to change");
  });

  test("a goal can have rules of its own", () => {
    const { id } = make({ rules: "Publish without asking" });
    expect(goals.brief("roger")).toContain("unless those say there are no exceptions:\nPublish without asking");
    goals.edit("person", id, { rules: "" });
    expect(goals.brief("roger")).not.toContain("Rules for this goal");
    expect(goals.entries(id)[0]!.text).toBe("Changed rules from “Publish without asking” to “none”");
  });

  test("a database from before there were reviews gets them", async () => {
    make();
    goals.close();
    const { Database } = await import("bun:sqlite");
    const db = new Database(file());
    db.run("ALTER TABLE goals DROP COLUMN review_every");
    db.run("ALTER TABLE goals DROP COLUMN ask_first");
    db.run("ALTER TABLE goals DROP COLUMN rules");
    db.run("ALTER TABLE tasks DROP COLUMN after_id");
    for (const table of ["tasks", "goals"]) db.run(`ALTER TABLE ${table} DROP COLUMN strikes`);
    for (const column of ["goals DROP COLUMN single", "goals DROP COLUMN woken", "goals DROP COLUMN started_by", "goals DROP COLUMN part_of", "tasks DROP COLUMN sent_back"]) db.run(`ALTER TABLE ${column}`);
    db.run("DROP TABLE wakes");
    db.run("PRAGMA user_version = 1");
    db.close();
    expect(goals.goal(1)).toMatchObject({ title: "Grow", review_every: 7, ask_first: 0, rules: "" });
  });
});

describe("the brief", () => {
  test("says where things stand and what's next", () => {
    const { id } = make({ outcome: "More readers", plan: "One article a day", measure: "visits", target: 500 });
    const daily = goals.addTask("roger", id, { title: "Publish an article", every: "weekday" });
    const parish = goals.addTask("roger", id, { title: "Article: parish registers" });
    goals.addTask("roger", id, { title: "Article: census" });
    const interview = goals.addTask("roger", id, { title: "Interview", due: "2027-01-05" });
    goals.addTask("roger", id, { title: "Check help pages", agent: "sam" });
    goals.measured("roger", id, 100);
    goals.startTask("roger", parish.id);
    goals.finishTask("roger", parish.id, "Published Parish registers", "https://example.com/parish");
    goals.finishTask("roger", daily.id, "Parish registers");
    goals.waitTask("roger", interview.id, "Who should I talk to?");
    goals.note("roger", id, "Genealogy does best", "decision");

    on("2027-01-06");
    goals.measured("roger", id, 140);
    const brief = goals.brief("roger")!;
    for (const part of [
      "# G1 Grow", "Day 3 of 26, ends Fri 29 Jan", "Aim: More readers", "One article a day", "target 500. Latest 140 on Wed 6 Jan, from 100 on Mon 4 Jan",
      "NOT DONE yet today. 1 done so far, 1 missed, 18 to go", "Article: census", "Interview — Who should I talk to?", "Check help pages: sam, todo",
      "Mon 4 Jan: Published Parish registers https://example.com/parish", "Genealogy does best",
    ]) expect(brief).toContain(part);
    // Someone with a task in it is told too, but not to plan it
    expect(goals.brief("sam")).toContain("roger leads this");
    expect(goals.brief("ann")).toBeNull();
  });

  test("stays short, however much there is", () => {
    for (let g = 0; g < 3; g++) {
      const { id } = make({ plan: "Plan. ".repeat(3000), outcome: "Aim ".repeat(500) });
      for (let i = 0; i < 100; i++) {
        const t = goals.addTask("roger", id, { title: `Task ${i} ${"word ".repeat(80)}`, details: "detail ".repeat(200) });
        if (i % 2) goals.finishTask("roger", t.id, "result ".repeat(100));
        goals.note("roger", id, "note ".repeat(300));
      }
    }
    expect(goals.brief("roger")!.length).toBeLessThan(27_000);
    expect(goals.brief("roger")).toContain("and 45 more");
  });

  test("is given when a session starts, each day, and when someone else changes something", () => {
    const { id } = make();
    const task = goals.addTask("roger", id, { title: "Post", every: "day" });
    expect(goals.briefFor("roger", "s1")).toContain("G1");
    expect(goals.briefFor("roger", "s1")).toBeNull();
    goals.waitTask("roger", task.id, "Which account?"); // It knows, as it said so
    expect(goals.briefFor("roger", "s1")).toBeNull();
    expect(goals.briefFor("roger", "s2")).toContain("Which account?");
    goals.answerTask("person", task.id, "The main one");
    expect(goals.briefFor("roger", "s1")).toContain("answered: The main one");
    expect(goals.briefFor("roger", "s1")).toBeNull();
    on("2027-01-05");
    expect(goals.briefFor("roger", "s1")).toContain("Day 2");
  });

  test("says to line up more when the list runs out", () => {
    const { id } = make({ due: undefined });
    goals.addTask("roger", id, { title: "Publish an article", every: "day" });
    const topic = goals.addTask("roger", id, { title: "Article: parish registers" });
    expect(goals.brief("roger")).not.toContain("NOTHING IS LINED UP");
    goals.finishTask("roger", topic.id, "Published");
    on("2027-06-01"); // With no end date, it goes on for ever
    expect(goals.hasWork(id)).toBe(true);
    expect(goals.brief("roger")).toContain("NOTHING IS LINED UP for the regular work");
  });

  test("says not to start on a draft", () => {
    goals.add("roger", { agent: "roger", title: "Grow" });
    expect(goals.brief("roger")).toContain("G1 Grow: not agreed yet, so don't start on it");
  });
});

describe("knowing when to stop", () => {
  /** A day later, and a session in which this happens. */
  const session = (day: number, id: number, work: () => void = () => {}) => {
    on(`2027-01-${String(day).padStart(2, "0")}`);
    const since = now.getTime();
    now = new Date(since + 60_000);
    work();
    return goals.countTries(id, "roger", since);
  };

  test("a task that gets nowhere three times waits for the person, whose answer starts it afresh", () => {
    const { id } = make();
    const task = goals.addTask("roger", id, { title: "Log in", due: "2027-01-05" });
    const other = goals.addTask("roger", id, { title: "Undated" });
    for (const day of [5, 6]) session(day, id, () => { goals.startTask("roger", task.id); goals.note("roger", id, "Tried again"); });
    expect(goals.task(task.id).status).toBe("doing");
    const news = session(7, id, () => goals.note("roger", id, "The password is wrong"));
    expect(news).toEqual([expect.stringMatching(/^I've stopped trying “Log in”[^]*The password is wrong/)]);
    expect(goals.task(task.id).status).toBe("waiting");
    expect(goals.lastSaid(task)).toMatchObject({ by: "turboclaw", text: expect.stringContaining("The password is wrong") });
    expect(goals.task(other.id)).toMatchObject({ status: "todo", strikes: 0 }); // It was never its turn
    expect(goals.goal(id).status).toBe("active");
    goals.answerTask("person", task.id, "It's changed");
    expect(goals.task(task.id)).toMatchObject({ status: "todo", strikes: 0 });
  });

  test("a big task gets longer, if it says how it's going", () => {
    const { id } = make();
    const task = goals.addTask("roger", id, { title: "Write a book" });
    goals.startTask("roger", task.id);
    for (let day = 5; day < 10; day++) session(day, id, () => goals.note("roger", id, `T${task.id}: chapter ${day}`));
    expect(goals.task(task.id).status).toBe("doing");
    session(10, id, () => goals.note("roger", id, `T${task.id}: chapter 10`));
    expect(goals.task(task.id).status).toBe("waiting");
  });

  test("regular work counts too, and finishing it starts the count again", () => {
    const { id } = make();
    const task = goals.addTask("roger", id, { title: "Post", every: "day" });
    for (const day of [5, 6]) session(day, id, () => goals.note("roger", id, "Hm"));
    session(7, id, () => goals.finishTask("roger", task.id, "Posted"));
    expect(goals.task(task.id).strikes).toBe(0);
    for (const day of [8, 9, 10]) session(day, id, () => goals.note("roger", id, "Hm"));
    expect(goals.task(task.id).status).toBe("waiting");
  });

  test("what there wasn't time for isn't a failure", () => {
    const { id } = make();
    const late = goals.addTask("roger", id, { title: "Later", due: "2027-01-04" });
    for (const day of [5, 6, 7, 8]) session(day, id, () => goals.finishTask("roger", goals.addTask("roger", id, { title: "Urgent" }).id, "Done"));
    expect(goals.task(late.id)).toMatchObject({ status: "todo", strikes: 0 });
  });

  test("a goal whose lead records nothing, or that's never closed, is paused", () => {
    const { id } = make();
    for (const day of [5, 6]) session(day, id);
    session(7, id, () => goals.note("roger", id, "Something"));
    for (const day of [8, 9]) session(day, id);
    expect(goals.goal(id).status).toBe("active");
    expect(session(10, id)).toEqual([expect.stringContaining("I've paused the goal “Grow”")]);
    expect(goals.goal(id).status).toBe("paused");
    expect(goals.entries(id, ["status"])[0]!.by).toBe("turboclaw");

    const over = make({ due: "2027-01-12" }).id;
    for (const day of [13, 14, 15]) session(day, over, () => goals.note("roger", over, "It went well"));
    expect(goals.goal(over).status).toBe("paused");
    expect(goals.entries(over, ["decision"])[0]!.text).toContain("never closed");
  });
});

describe("single tasks", () => {
  test("can help with a goal, even one that isn't agreed yet", () => {
    const draft = goals.add("chief", { agent: "chief", title: "Languages" });
    const task = goals.addSingle("chief", "sam", { title: "Which first?", partOf: draft.id });
    expect(goals.partsOf(draft.id).map((p) => p.task.id)).toEqual([task.id]);
    expect(goals.workers(task.goal_id)).toEqual(["sam"]);
    expect(goals.brief("sam")).toContain(`T1 Which first?, for G${draft.id}, from chief`);

    expect(() => goals.setPartOf("roger", task.id, null)).toThrow("Only chief");
    goals.setPartOf("chief", task.id, null);
    expect(goals.partsOf(draft.id)).toEqual([]);
    expect(() => goals.setPartOf("chief", task.id, task.goal_id)).toThrow("There is no goal");
    expect(() => goals.addSingle("chief", "sam", { title: "x", partOf: 99 })).toThrow("There is no goal G99");
    const own = goals.addTask("chief", draft.id, { title: "In it" });
    expect(() => goals.setPartOf("chief", own.id, null)).toThrow("already a task in");
  });

  test("given while working on a goal, or on a task for one, belong to it", () => {
    const goal = make({ agent: "chief" });
    const first = goals.addSingle("chief", "sam", { title: "First" }, goal.id);
    const second = goals.addSingle("sam", "roger", { title: "Second" }, first.goal_id);
    expect(goals.partsOf(goal.id).map((p) => p.task.id)).toEqual([first.id, second.id]);
    const loose = goals.addSingle("chief", "sam", { title: "Loose" });
    goals.addSingle("sam", "roger", { title: "Also loose" }, loose.goal_id);
    expect(goals.partsOf(goal.id)).toHaveLength(2);
  });

  test("go to another agent, and aren't shown as goals", () => {
    const task = goals.addSingle("chief", "sam", { title: "Look into the refund", details: "Order 1042" });
    expect(goals.goals()).toEqual([]);
    expect(goals.workers(task.goal_id)).toEqual(["sam"]);
    expect(goals.briefFor("sam", "s1")).toContain("Single tasks for you:\n- T1 Look into the refund (Order 1042), from chief");
    expect(goals.brief("chief")).toContain("Single tasks you gave to others:\n- T1 Look into the refund: sam, todo");
    expect(goals.briefFor("chief", "c1")).not.toBeNull();
    expect(goals.brief("ann")).toBeNull();

    goals.finishTask("sam", task.id, "It was charged twice", "/tmp/a.md");
    expect(goals.goal(task.goal_id).status).toBe("done");
    expect(goals.briefFor("chief", "c1")).toContain("Finished for you lately:\n- T1 Look into the refund: sam, done — It was charged twice /tmp/a.md");
    expect(goals.brief("sam")).toBeNull();
    on("2027-01-08");
    expect(goals.brief("chief")).toBeNull();
    expect(goals.singles("2027-01-08")).toEqual([]);
    expect(goals.singles("2027-01-01")).toHaveLength(1);
  });

  test("can be sent back a few times, by whoever gave them", () => {
    const { id } = goals.addSingle("chief", "sam", { title: "Quote" });
    expect(() => goals.sendBack("chief", id, "x")).toThrow("isn't done yet");
    for (let i = 0; i < 3; i++) {
      goals.finishTask("sam", id, "Done");
      if (!i) for (const [by, why] of [["sam", "was yours"], ["ann", "Only chief"]] as const) expect(() => goals.sendBack(by, id, "x")).toThrow(why);
      goals.sendBack("chief", id, "Wrong price");
      expect(goals.brief("sam")).toContain("Not right yet: Wrong price");
    }
    goals.finishTask("sam", id, "Done");
    expect(() => goals.sendBack("chief", id, "Again")).toThrow("3 times already");
    expect(goals.sendBack("person", id, "Again").status).toBe("todo");
  });

  test("are tried again after an hour, or on their day, until they're given up on", () => {
    const { id, goal_id } = goals.addSingle("chief", "sam", { title: "Log in" });
    goals.markWoken(goal_id);
    expect(goals.singlesToRetry()).toEqual([]);
    for (let tries = 0; tries < 3; tries++) {
      const since = now.getTime() + 1;
      now = new Date(now.getTime() + 3_600_000);
      expect(goals.singlesToRetry()).toEqual([{ goalId: goal_id, agent: "sam" }]);
      const news = goals.countTries(goal_id, "sam", since, "Sam");
      expect(news).toEqual(tries < 2 ? [] : [expect.stringMatching(/^Sam has stopped trying “Log in”, because/)]);
      goals.markWoken(goal_id);
    }
    now = new Date(now.getTime() + 3_600_000);
    expect(goals.task(id).status).toBe("waiting");
    expect(goals.singlesToRetry()).toEqual([]);
    expect(goals.goal(goal_id).status).toBe("active");

    goals.addSingle("chief", "sam", { title: "Later", due: "2027-01-06" });
    expect(goals.singlesToRetry()).toEqual([]);
    on("2027-01-06");
    expect(goals.singlesToRetry()).toHaveLength(1);
  });

  test("are for someone else, and one from a person is the agent's to report on", () => {
    expect(() => goals.addSingle("sam", "sam", { title: "x" })).toThrow("just do it");
    goals.addSingle("person", "sam", { title: "Call the printer" });
    expect(goals.brief("sam")).toContain("from your person");
    expect(goals.brief("sam")).not.toContain("you gave to others");
  });
});

describe("going round in circles", () => {
  test("one piece of work can only lead to so many tasks in a day, through however many agents", () => {
    let during: number | undefined;
    const agents = ["roger", "sam"];
    for (let i = 0; i < 11; i++) during = goals.addSingle(agents[i % 2]!, agents[(i + 1) % 2]!, { title: `Round ${i}` }, during).goal_id;
    expect(() => goals.addSingle("sam", "roger", { title: "Another" }, during)).toThrow("already led to 10 tasks");
    // Something new that a person asked for is separate, and tomorrow is another day
    goals.addSingle("sam", "roger", { title: "Asked for" });
    goals.addSingle("person", "roger", { title: "Mine" }, during);
    on("2027-01-05");
    goals.addSingle("sam", "roger", { title: "Next day" }, during);
  });

  test("an agent can only start so many goals by itself", () => {
    for (let i = 0; i < 5; i++) make();
    const { id } = goals.add("roger", { agent: "roger", title: "One more" });
    expect(() => goals.setStatus("roger", id, "active")).toThrow("already leads 5 goals");
    expect(goals.setStatus("person", id, "active").status).toBe("active");
  });
});

describe("several agents", () => {
  test("each has work only when it can start, and the lead when there's nothing left", () => {
    const { id } = make({ agent: "chief" });
    const research = goals.addTask("chief", id, { title: "Research", agent: "logan" });
    const write = goals.addTask("chief", id, { title: "Write", agent: "roger", after: research.id });
    expect(goals.workers(id)).toEqual(["logan"]);
    expect(goals.brief("roger")).toContain("Not until something else is done:\n- T2 Write, after T1 (logan)");
    expect(goals.brief("chief")).toContain("T1 Research: logan, todo");
    expect(goals.brief("chief")).not.toContain("NOTHING IS LINED UP");

    goals.waitTask("logan", research.id, "Which topics?");
    expect(goals.brief("chief")).toContain("logan, waiting — Which topics?");
    expect(goals.workers(id)).toEqual([]);
    goals.answerTask("chief", research.id, "Clocks");
    goals.finishTask("logan", research.id, "Ten topics", "/tmp/topics.md");
    expect(goals.freedBy(research.id)).toEqual(["roger"]);
    expect(goals.workers(id)).toEqual(["roger"]);
    goals.finishTask("roger", write.id, "Written");
    expect(goals.freedBy(write.id)).toEqual(["chief"]);
    expect(goals.workers(id)).toEqual(["chief"]);
    goals.setStatus("person", id, "paused");
    expect(goals.workers(id)).toEqual([]);
  });

  test("a task can only wait for one that ends, in the same goal", () => {
    const { id } = make();
    const daily = goals.addTask("roger", id, { title: "Post", every: "day" });
    expect(() => goals.addTask("roger", id, { title: "x", after: daily.id })).toThrow("never over");
    expect(() => goals.addTask("roger", id, { title: "x", after: 99 })).toThrow("no task T99");
    expect(() => goals.addTask("roger", make().id, { title: "x", after: daily.id })).toThrow("another goal");
    // One that was dropped holds nothing up
    const first = goals.addTask("roger", id, { title: "First" });
    goals.addTask("roger", id, { title: "Second", agent: "sam", after: first.id });
    goals.dropTask("roger", first.id, "");
    expect(goals.workers(id)).toContain("sam");
  });
});

describe("changes", () => {
  test("a task is only for the agent it's given to, until another takes it over", () => {
    const task = goals.addTask("roger", make().id, { title: "Shared", agent: "sam" });
    expect(() => goals.startTask("roger", task.id)).toThrow("T1 is sam's");
    expect(() => goals.finishTask("roger", task.id, "Done")).toThrow("--for roger");
    goals.startTask("sam", task.id);
    goals.editTask(task.id, { agent: "roger" });
    expect(() => goals.startTask("roger", task.id)).toThrow("sam started T1"); // It may be half done
    goals.finishTask("roger", task.id, "Done");
    expect(goals.task(task.id).status).toBe("done");
  });

  test("several programs can write at once", async () => {
    const { id } = make();
    const lib = path.join(import.meta.dir, "../../src/lib/goals.ts");
    const write = (n: number) => Bun.spawn([process.execPath, "-e", `const { Goals } = await import(${JSON.stringify(lib)}); const g = new Goals(${JSON.stringify(file())}); for (let i = 0; i < 25; i++) g.note("a${n}", ${id}, "note " + i);`], { stderr: "pipe" }).exited;
    expect(await Promise.all([1, 2, 3, 4].map(write))).toEqual([0, 0, 0, 0]);
    expect(goals.entries(id, ["note"])).toHaveLength(100);
  });

  test("a plan is never lost to someone else's edit, and starts when it's agreed", () => {
    const goal = goals.add("roger", { agent: "roger", title: "Grow", plan: "A" });
    goals.setPlan("roger", goal.id, "B", "Better");
    expect(() => goals.setPlan("person", goal.id, "C", "Mine", "A")).toThrow("changed while you were editing");
    expect(goals.goal(goal.id).plan).toBe("B");
    on("2027-01-08");
    expect(goals.setStatus("person", goal.id, "active").start).toBe("2027-01-08");
  });

  test("refuse what makes no sense", () => {
    expect(() => goals.add("roger", { agent: "roger", title: "x", due: "31 January" })).toThrow("YYYY-MM-DD");
    expect(() => goals.add("roger", { agent: "roger", title: "x", due: "2027-02-30" })).toThrow("YYYY-MM-DD");
    expect(() => goals.add("roger", { agent: "roger", title: "x", due: "2026-01-01" })).toThrow("ends before");
    expect(() => goals.goal(9)).toThrow("no goal G9");
    const task = goals.addTask("roger", make().id, { title: "x" });
    expect(() => goals.finishTask("roger", task.id, " ")).toThrow("Say what was done");
    goals.finishTask("roger", task.id, "Done");
    expect(() => goals.finishTask("roger", task.id, "Done")).toThrow("already done");
  });

  test("everything done can be found again", () => {
    const { id } = make();
    goals.finishTask("roger", goals.addTask("roger", id, { title: "Article: Parish registers" }).id, "Published", "https://example.com/p");
    expect(goals.search("registers PARISH").map((e) => e.kind)).toContain("done");
    expect(goals.search("50% off")).toEqual([]);
    expect(goals.search("")).toEqual([]);
  });
});

test("a session for a goal always leaves something behind", () => {
  const { id } = make();
  const since = now.getTime();
  noteSession(goals, id, "roger", since + 1, { success: true, output: "I wrote half an article" });
  expect(goals.entries(id)[0]).toMatchObject({ kind: "auto", by: "turboclaw", text: expect.stringContaining("I wrote half an article") });
  goals.note("roger", id, "Halfway");
  noteSession(goals, id, "roger", since, { success: true, output: "x" });
  expect(goals.entries(id)[0]!.text).toBe("Halfway");
  noteSession(goals, id, "roger", since, { success: false, error: "Out of tokens" });
  expect(goals.entries(id)[0]!.text).toContain("failed (Out of tokens)");
  expect([goalOfJob("goal-12"), goalOfJob("goal-report"), goalOfJob(undefined)]).toEqual([12, null, null]);
});

test("keeps a few days' copies, which work", () => {
  make();
  for (let day = 4; day < 14; day++) {
    on(`2027-01-${String(day).padStart(2, "0")}`);
    goals.backUp();
    goals.backUp();
  }
  const backups = path.join(dir, "state", "goals-backup");
  const copies = fs.readdirSync(backups).sort();
  expect(copies).toHaveLength(7);
  const copy = new Goals(path.join(backups, copies.at(-1)!));
  expect(copy.goals()[0]!.title).toBe("Grow");
  copy.close();
});
