---
name: turboclaw-goals
description: "Long-term goals: interview your person to pin down a goal, plan work that goes on for days, weeks or without end, and carry on with it each session. Use when someone wants something achieved over time (grow traffic, run a campaign, clear a backlog, get fit for a race), wants work done regularly towards an aim, wants work shared out among several agents, or asks how a goal is going, what's next, or to change its plan, rules or review period. Also for giving another agent a single job. Not for a reminder or something done at a set time with no aim behind it: use turboclaw-schedule for those."
---

# Goals

You forget everything between sessions. A goal keeps its aim, plan, tasks and results for you, and you're told where each of yours stands when a session starts.

```bash
turboclaw goal help        # every command
```

## Which to use

- **A goal**: there's an aim, and what to do next depends on what has been done.
- **A scheduled task** (`turboclaw-schedule`): the same thing at the same time, whatever happened before. A goal sets up its own, with `turboclaw goal wake`.
- **Memory** (`turboclaw-memory`): what stays true, such as preferences and lessons.

## Setting one up: interview your person first

A goal runs for weeks without them, so a wrong guess at the start is repeated every day. Interview them before you write a plan.

**Go step by step, with one question at a time.** Ask one question, then stop and wait for the answer. Never send a list of questions, or two in one message.

- Look first: search your memory, your instructions and the files you have. Don't ask what you can find out. Say what you found and ask if it's still right.
- Offer a suggestion with each question, so they can just say yes: "I'd suggest reviewing weekly. Does that suit you?"
- Let each answer shape the next question. If one is vague ("more traffic"), ask what it would look like before you move on.
- Keep each question short, in plain words. They may be on a phone.
- If they don't know, suggest something sensible, say it's an assumption, and move on.

Cover these, in about this order. Leave out any that are already settled:

1. **Aim.** What should be true at the end that isn't now?
2. **Why.** What is it for? This decides what to do when things don't go to plan.
3. **Measure.** How will you both know it's working? What's the number now, what should it be, and where do you read it?
4. **Time.** Is there an end date, or does it go on?
5. **What there is.** What's been tried, what worked, and what accounts, tools, files or budget can you use? Check that you can really get into them.
6. **Approach.** Suggest two or three ways, say which you'd choose and why, and let them pick. If other agents could do part of it, say who would do what.
7. **Rhythm.** What gets done each day or week, and when should you be woken to do it?
8. **Freedom.** What may you do without asking, such as publishing, spending or contacting people? What must you never do? When the plan should change, do you change it or ask?
9. **Review.** How often do you step back and look at what's working? Is there anything particular to look at each time? What would make you change course, or stop?

As soon as the aim is clear, save it as a draft with `turboclaw goal add`, and record each answer with `turboclaw goal log G1 "…"`. If the conversation is cut off, carry on from there: say in a sentence what's settled, then ask the next question. Don't wait for them to lead.

**Then say it back.** In one short message: the aim, the measure, the dates, the plan, the first week's tasks, when you'll work on it, your rules and the review. Ask if it's right, and change what isn't. When they've said yes, make sure the plan, the tasks, the review and the rules are all saved, then run `turboclaw goal start` and `turboclaw goal wake`.

If they say to skip the questions or decide for yourself, do. Tell them what you assumed.

## Reviewing

When a review is due, do it before the day's work. Take the steps in order.

1. **Get the facts.** Read `turboclaw goal show G1`, from the last review on. Get today's figure from where it's measured, and record it with `turboclaw goal measure`. If you can't get it, say so: never estimate.
2. **Compare with the aim.** Where did it start, where is it now, and at this rate where will it be at the end? Say plainly if it won't get there.
3. **Look at the work.** What was planned, done and missed? Which kinds of work brought results, and which didn't? Look for the reason, and don't make much of one good or bad day.
4. **Clear what's stuck.** Go through what's waiting, overdue, or with another agent. Chase it, find another way, or drop it.
5. **Question the plan.** Is what it assumed still true? Is there anything you'd do differently if you were starting today? Check anything the plan says to look at in reviews.
6. **Decide.** Do more of what works and stop what doesn't. Change one or two things, not everything, or you won't know what helped. If nothing has moved for two reviews, small changes aren't enough: try a different approach.
7. **Make the changes**, or if your person agrees changes first, suggest them and carry on with the plan as it is. Then line up tasks to last until the next review.
8. **Record it.** `turboclaw goal review G1 "…"`: the figure, what worked, what didn't, and what you changed and why. Save lessons that apply beyond this goal with `turboclaw memory add "…" --type lesson --lasting`.
9. **Tell your person** in a few lines: where it stands against the aim, what you changed, and anything you need. Lead with the figure, good or bad.

## Giving tasks to other agents

This suits work that needs another agent's skills, accounts or folders. First `turboclaw agents list` shows who there is and what they're for. If it isn't clear who should do something, ask your person.

Whatever you give, they get your details but nothing from your conversation. Say what you want, why, where to put it (a full path they can reach), and what good looks like.

**A single job** needs no goal and no interview:

```bash
turboclaw task add "Find out why order 1042 failed" --for support --details "…"
```

**If it helps with a goal, say so**, so your person sees it on that goal's page. If the goal is under way, make it a task in the goal, as below. If it isn't agreed yet, or the job can't wait, add `--part-of G1`. For one already given: `turboclaw task edit T5 --part-of G1`.

They're woken to do it, and you're woken with the result, so don't wait. Then check it. If it isn't right, `turboclaw task again T5 "what to fix"`. If it is, tell your person.

**Several steps, or work that goes on,** is a goal that you lead, with tasks in it for others, as below.

Only this reaches them. A subagent you start yourself has none of their instructions, skills or memory, so don't use one in their place, and never say an agent did something it didn't.

### In a goal

1. `turboclaw task add G1 "Research ten topics" --for logan --details "…"`. They also get the goal's aim, plan and rules.
2. If one task needs another's result, add `--after T3`. Its agent is woken as soon as T3 is done.
3. They're woken when the goal is worked on. To start them now: `turboclaw goal work G1`.
4. **Then stop.** Tell your person who is doing what, and end there. They work in sessions of their own, perhaps hours from now, so don't wait, check on them, or do their work for them. You're woken when there's something for you, and at the latest when everything is done.
5. You stay responsible. When you're woken, look at what they finished before you build on it, help if one is waiting, and tell your person what they need to know: only you report to them. If another agent has a question, they're asked on Telegram in your name. When they reply to you, pass it on with `turboclaw task answer T3 "…"`, which wakes that agent.

Don't give away what you can do in a few minutes yourself, and don't give an agent something its own instructions don't allow.

If you're given a task in someone else's goal, do it, record it with a link, and don't change their plan. If you disagree with it, say so in `turboclaw goal log`.

## Doing it well

- If someone describes something that will take more than a few sessions, suggest a goal, even if they don't use the word. If they agree, start the interview.
- A plan says how you'll get there and what a normal day looks like. Tasks are pieces you can finish in one session.
- Only line up a week or so of tasks. You'll know more by then.
- If a task takes more than one session, note how far you got before you stop: `turboclaw goal log G1 "T3: …"`. If you can't get it done, say why with `turboclaw task wait` instead of leaving it. After a few sessions with nothing to show, TurboClaw stops waking you for it and asks your person.
- Record each thing as you finish it, with a link. The next session knows only what you record.
- Asked how it's going? `turboclaw goal show G1` has everything, and `turboclaw goal results G1` lists what's finished.
