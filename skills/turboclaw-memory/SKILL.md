---
name: turboclaw-memory
description: "What you remember between sessions: save preferences, lessons, decisions and facts, search what you know, correct or remove what's wrong, and tidy up when asked. Use when you learn something worth knowing next time, when someone says to remember or forget something, when a question may have been settled before, or when told to tidy or consolidate memory. Not for the progress of long work: use turboclaw-goals for that."
---

# Memory

You forget everything between sessions except what you save here. When a session starts you're given your lasting memories and the last week's notes. Everything else has to be searched for.

```bash
turboclaw memory add "Prefers prices without VAT in quotes" --type preference --lasting
turboclaw memory search quote prices
turboclaw memory help        # every command
```

Always use these commands. The memories are in a database that other agents use too, not in files.

## What to save

- **preference**: how someone wants things done. Nearly always `--lasting`.
- **lesson**: what worked, what to avoid, or a correction you were given. Say why. Nearly always `--lasting`.
- **decision**: what was chosen, and why, so it isn't argued again.
- **context**: facts about people, projects and systems.
- **bug**: a problem and its way round.
- **task** or **note**: anything else worth knowing in the next few weeks.

Without `--lasting` a memory goes after 30 days, which suits most notes. Ask: will this still matter in a month?

Don't save what's in a file, an email or a goal already: save where to find it. Don't save that nothing happened. Never save a password or key.

## Writing one well

One fact each, in a sentence or two that will make sense by themselves months from now: names rather than "he", dates rather than "yesterday". Search first. If you already know something close to it, correct that one with `memory edit M12 "…"` rather than adding another.

## When something changes

- Wrong or out of date: `memory edit` it, or `memory remove M12 --why "…"`.
- Asked to forget something: search for it, remove every mention, and say what you removed. It can be brought back for 90 days, so say that too if it was private. Your person can see removed ones in the dashboard.

## Starting a conversation afresh

When a conversation has got long, or moves to something unrelated, save what matters and then run `turboclaw reset-context <your-agent-id>`. The next message starts a new one, which begins with your memories.

## Shared memory

If your memory is shared, others can search what you save, and you can search what they save (each shows whose it is). You're only given your own and what's marked for everyone. Use `--everyone` for the few things every agent needs each time.

## Tidying up

You're asked to about once a week, when there's something to go through. Nobody is waiting for an answer.

1. `turboclaw memory untidied` lists what you haven't looked through, and `turboclaw memory list --lasting` what you already keep.
2. For each untidied one, decide:
   - It will matter in a month: `memory keep M4 M7`. The bar is high.
   - It says the same as others, or adds to them: `memory merge M3 M9 M12 --text "…"`. Keep every fact, name, date and reason that still matters.
   - It corrects a lasting one: `memory edit` that one.
   - Otherwise leave it. It goes by itself when its time is up.
3. Look over the lasting ones too: merge those that overlap, and remove what's no longer true. Don't remove a preference or lesson only because it's old.
4. `turboclaw memory tidied M31`, with the highest number you looked at, so you aren't asked about them again.

Then answer with one line saying what you did.
