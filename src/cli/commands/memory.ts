import os from "os";
import path from "path";
import { parseArgs } from "util";
import { plainText } from "../plain-text";
import { loadConfig, type Config } from "../../config/index";
import { Memories, MEMORY_TAGS, MemoryError, RESTORE_DAYS, SHORT_TERM_DAYS, memoryFile, type Memory, type Reader } from "../../lib/memory";
import { writeIncoming } from "../../lib/queue";

const HELP = `Memory: what you'll still know next time

You're given your lasting memories, and the last week's notes, when a session starts.

  memory add "…" [--type t] [--lasting] [--everyone]
                                   remember something. One fact, in a sentence or two that will
                                   make sense by themselves later
  memory search <words> [--type t] find things: the best matches first
  memory list [--lasting | --short | --removed] [--type t]
  memory edit M1 "…" [--type t]    correct it
  memory keep M1 [M2 …]            make it last
  memory merge M1 M2 … --text "…"  put several together as one that lasts
  memory remove M1 [M2 …] [--why]
  memory restore M1                bring back one removed in the last ${RESTORE_DAYS} days

Types: ${MEMORY_TAGS.join(", ")}
  preference: how someone wants things done. lesson: what worked, or what to avoid.

A memory goes after ${SHORT_TERM_DAYS} days unless it's --lasting. Use that for what will still matter then.
If agents share their memory, --everyone gives one to all of them each time.
Progress on long work belongs in a goal: turboclaw goal help

Tidying up, when you're asked to
  memory untidied                  what you haven't looked through yet
  memory tidied M9                 you've looked through everything up to M9`;

function idsOf(texts: string[]): number[] {
  if (!texts.length) throw new MemoryError("Say which memory, such as M1.");
  return texts.map((t) => {
    const id = t.replace(/,$/, "").match(/^M?(\d+)$/i)?.[1];
    if (!id) throw new MemoryError(`“${t}” isn't a memory. They look like M1.`);
    return Number(id);
  });
}

const show = (m: Memory) =>
  `M${m.id} ${m.day} @${m.agent} [${m.tag}] ${m.text}${m.removed ? ` (removed ${m.removed}: ${m.why})` : m.until ? ` (until ${m.until})` : ""}`;

/** The message asking an agent to tidy. Everything it needs is in the skill. */
const TIDY_MESSAGE = "Tidy your memory: follow “Tidying up” in the turboclaw-memory skill.";

/** Runs `turboclaw memory …`, and returns the exit code. */
export async function memoryCommand(argv: string[], baseDir = path.join(os.homedir(), ".turboclaw")): Promise<number> {
  let memories: Memories | undefined;
  try {
    const text = { type: "string" as const };
    const flag = { type: "boolean" as const };
    const { values, positionals } = parseArgs({
      args: argv.map(plainText), allowPositionals: true,
      // consolidated, tag and days are from when memories were in files
      options: { type: text, tag: text, text, why: text, days: text, agent: text, lasting: flag, consolidated: flag, short: flag, removed: flag, everyone: flag, help: { type: "boolean", short: "h" } },
    });
    const [command, ...rest] = positionals;
    if (values.help || !command || command === "help") {
      console.log(HELP);
      return 0;
    }
    const config: Config = await loadConfig(path.join(baseDir, "config.yaml"));
    memories = new Memories(memoryFile(baseDir), () => config.timezone);

    if (command === "tidy") {
      // For the weekly job: ask whoever has something to tidy
      const asked = Object.keys(config.agents).filter((id) => memories!.needsTidying(id));
      for (const agentId of asked) {
        await writeIncoming({ channel: "internal", sender: "scheduler", senderId: "scheduler", agentId, message: TIDY_MESSAGE, timestamp: Date.now(), messageId: `tidy-${agentId}-${Date.now()}`, sessionMode: "isolated" }, path.join(baseDir, "queue"));
      }
      console.log(asked.length ? `Asked ${asked.join(", ")} to tidy up.` : "Nobody has anything to tidy.");
      return 0;
    }

    const me = process.env.TURBOCLAW_AGENT_ID;
    // An agent's own name could come first, and still can
    let agent = values.agent ?? me;
    if (rest[0] && Object.hasOwn(config.agents, rest[0]) && (!me || rest[0] === me) && !values.agent) agent = rest.shift();
    if (!agent || !Object.hasOwn(config.agents, agent)) throw new MemoryError(agent ? `There is no agent called ${agent}.` : "Say whose memory, such as: turboclaw memory search <agent> <words>");
    if (me && agent !== me) throw new MemoryError(`That is ${agent}'s memory. Without --agent, you can use yours, and what's shared with you.`);
    const shared = config.agents[agent]!.memory_mode !== "isolated";
    const reader: Reader = { agent, shared };
    const tag = values.type ?? values.tag;
    const print = (found: Memory[], none: string) => {
      for (const m of found) console.log(show(m));
      if (!found.length) console.log(none);
    };

    switch (command) {
      case "add":
      case "write":
      case "log": {
        let words = rest.join(" ");
        let type = tag;
        let day: string | undefined;
        if (command !== "add") {
          // The old ways: a type as the first word, or a whole line as it was written in the file
          if (!type && (MEMORY_TAGS as readonly string[]).includes(rest[0] ?? "") && rest.length > 1) [type, words] = [rest[0], rest.slice(1).join(" ")];
          const line = words.match(/^-?\s*(\d{4}-\d\d-\d\d)?\s*(?:\d\d:\d\d)?\s*(?:@[\w-]+)?\s*-?\s*\[([a-z]+)\]\s+(.+)$/s);
          if (line) {
            day = line[1];
            if ((MEMORY_TAGS as readonly string[]).includes(line[2]!)) [type, words] = [line[2], line[3]!];
          }
        }
        const made = memories.add(agent, { text: words, tag: type, lasting: values.lasting || values.consolidated, everyone: values.everyone, shared, day });
        console.log(`Remembered as M${made.id}${made.until ? `, until ${made.until}` : ", for good"}.`);
        return 0;
      }
      case "search": {
        const found = memories.search(reader, rest.join(" "), { tag, limit: 30 });
        print(found, `Nothing found for “${rest.join(" ")}”. Try other words for it.`);
        return 0;
      }
      case "read":
      case "list": {
        const isOld = command === "read";
        const days = values.days === undefined ? (isOld && !values.consolidated ? 7 : undefined) : Number(values.days);
        const kind = values.lasting || values.consolidated ? "lasting" : values.short || isOld ? "short" : undefined;
        const since = days !== undefined && Number.isFinite(days) ? new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10) : undefined;
        print(memories.list(reader, { kind, tag, removed: values.removed, since, limit: 300 }), "Nothing there.");
        return 0;
      }
      case "edit": {
        const words = values.text ?? rest.slice(1).join(" ");
        const m = memories.edit(reader, idsOf(rest.slice(0, 1))[0]!, { text: words || undefined, tag, ...(values.lasting && { lasting: true }), ...(values.everyone && { everyone: true }) });
        console.log(show(m));
        return 0;
      }
      case "keep":
        for (const id of idsOf(rest)) memories.edit(reader, id, { lasting: true });
        console.log("Kept for good.");
        return 0;
      case "merge": {
        if (!values.text) throw new MemoryError("Give the new memory with --text.");
        const m = memories.merge(reader, idsOf(rest), values.text, tag);
        console.log(show(m));
        return 0;
      }
      case "remove":
        memories.remove(reader, idsOf(rest), values.why ?? "");
        console.log("Removed.");
        return 0;
      case "restore":
        console.log(show(memories.restore(reader, idsOf(rest)[0]!)));
        return 0;
      case "untidied":
        print(memories.toTidy(agent), "Nothing to tidy.");
        return 0;
      case "tidied":
        memories.tidied(agent, idsOf(rest)[0]!);
        console.log(`Done. Anything you didn't keep will go when its time is up.`);
        return 0;
      default: throw new MemoryError(`There is no command “memory ${command}”. See: turboclaw memory help`);
    }
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  } finally {
    memories?.close();
  }
}
