---
name: turboclaw-goals
description: "Long-term goals: interview your person to pin down a goal, plan work that goes on for days, weeks or without end, and carry on with it each session. Use when someone wants something achieved over time (grow traffic, run a campaign, clear a backlog, get fit for a race), wants work done regularly towards an aim, or asks how a goal is going, what's next, or to change its plan, rules or review period. Not for a single task, or a reminder with no aim behind it: use turboclaw-schedule for those."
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
6. **Approach.** Suggest two or three ways, say which you'd choose and why, and let them pick.
7. **Rhythm.** What gets done each day or week, and when should you be woken to do it?
8. **Freedom.** What may you do without asking, such as publishing, spending or contacting people? What must you never do? When the plan should change, do you change it or ask?
9. **Review.** How often do you step back and look at what's working, and what would make you change course, or stop?

As soon as the aim is clear, save it as a draft with `turboclaw goal add`, and record each answer with `turboclaw goal log G1 "…"`. If the conversation is cut off, carry on from there: say in a sentence what's settled, then ask the next question. Don't wait for them to lead.

**Then say it back.** In one short message: the aim, the measure, the dates, the plan, the first week's tasks, when you'll work on it, your rules and the review. Ask if it's right, and change what isn't. When they've said yes, make sure the plan, the tasks, the review and the rules are all saved, then run `turboclaw goal start` and `turboclaw goal wake`.

If they say to skip the questions or decide for yourself, do. Tell them what you assumed.

## Doing it well

- If someone describes something that will take more than a few sessions, suggest a goal, even if they don't use the word. If they agree, start the interview.
- A plan says how you'll get there and what a normal day looks like. Tasks are pieces you can finish in one session.
- Only line up a week or so of tasks. You'll know more by then.
- Record each thing as you finish it, with a link. The next session knows only what you record.
- Asked how it's going? `turboclaw goal show G1` has everything, and `turboclaw goal results G1` lists what's finished.
