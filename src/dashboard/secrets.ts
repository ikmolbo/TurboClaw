/**
 * Keeps saved keys out of everything the dashboard sends to the browser.
 */

import * as yaml from "yaml";

const MARK = "•••";
const SECRET_KEYS = new Set(["api_key", "bot_token"]);
const SECRET_SECTIONS = new Set(["env", "headers"]);

/** "…4f2a", or "…" for one so short that four characters would give it away. */
export function lastFew(value: string | undefined): string {
  if (!value) return "";
  return value.length >= 12 ? `…${value.slice(-4)}` : "…";
}

const mask = (value: string) => MARK + lastFew(value).slice(1);

/** Calls `fn` with every saved key in a settings file. */
function eachSecret(doc: yaml.Document, fn: (value: string, place: string, set: (v: string) => void) => void): void {
  yaml.visit(doc, {
    Pair(_, pair, path) {
      if (!yaml.isScalar(pair.value) || pair.value.value == null || pair.value.value === "") return;
      const above = path.filter(yaml.isPair).map((p) => String((p.key as yaml.Scalar).value));
      const key = String((pair.key as yaml.Scalar).value);
      if (!SECRET_KEYS.has(key) && !SECRET_SECTIONS.has(above.at(-1) ?? "")) return;
      const scalar = pair.value;
      fn(String(scalar.value), [...above, key].join("/"), (v) => { scalar.value = v; });
    },
  });
}

const NAMED = String.raw`(?:api_key|bot_token|authorization|\w*(?:token|key|secret|password)\w*)`;
/** What keys tend to look like, for the ones with no telling name in front. */
const SHAPES = /\b(?:sk-|gsk_|ghp_|github_pat_|xox[abp]-|lin_api_)[\w-]{8,}|\b\d{6,}:[\w-]{30,}/g;

/** Old keys often stay behind in comments. */
function hideInComments(line: string): string {
  const at = line.search(/(^|\s)#/);
  if (at < 0) return line;
  const comment = line
    .slice(at)
    .replace(new RegExp(String.raw`(\b${NAMED}\s*:\s*)(["']?)([^\s"'#][^\n]*?)(["']?)(\s+#.*)?$`, "i"), (all, name, open, value, close, rest) =>
      value.startsWith(MARK) ? all : `${name}${open}${mask(value)}${close}${rest ?? ""}`)
    .replace(SHAPES, mask);
  return line.slice(0, at) + comment;
}

/**
 * Hides keys in a file that can't be read as YAML, going by names and by
 * everything indented under "env" or "headers". `found` gets each key.
 */
function hideByLine(text: string, found?: (value: string) => void): string {
  const named = new RegExp(String.raw`^\s*-?\s*["']?${NAMED}["']?\s*:`, "i");
  let section = -1;
  return text.split("\n").map((line) => {
    if (!line.trim() || /^\s*#/.test(line)) return hideInComments(line);
    const indent = line.search(/\S/);
    if (section >= 0 && indent <= section) section = -1;
    const pair = line.match(/^(\s*(?:-\s+)?["']?[\w.-]+["']?\s*:\s*)(.*)$/);
    const isSection = /^\s*(env|headers)\s*:/.test(line);
    if (pair && (section >= 0 || isSection || named.test(line)) && pair[2]!.trim() && !/^#/.test(pair[2]!)) {
      const [, open = "", value = "", close = "", rest = ""] = pair[2]!.match(/^(["']?)(.*?)(\1)(\s+#.*|\s*)$/) ?? [];
      if (isSection) section = indent;
      found?.(value);
      return pair[1] + open + mask(value) + close + hideInComments(rest);
    }
    if (isSection) section = indent;
    // The rest of a key that runs over several lines
    else if (section >= 0 && !pair) return line.slice(0, indent) + MARK;
    return hideInComments(line);
  }).join("\n");
}

/** The settings file with its keys hidden. */
export function hideSecrets(text: string): string {
  const doc = yaml.parseDocument(text);
  if (doc.errors.length > 0) return hideByLine(text);
  eachSecret(doc, (value, _place, set) => set(mask(value)));
  return doc.toString({ lineWidth: 0 }).split("\n").map(hideInComments).join("\n");
}

/** Puts the saved keys back into an edited settings file. */
export function restoreSecrets(edited: string, saved: string): string {
  const savedDoc = yaml.parseDocument(saved);
  const byPlace = new Map<string, string>();
  const byMask = new Map<string, Set<string>>();
  const remember = (value: string) => byMask.set(mask(value), (byMask.get(mask(value)) ?? new Set()).add(value));
  // In order, as two old keys can look the same once hidden
  const comments = new Map<string, string[]>();
  const rememberComments = (text: string) => {
    for (const line of text.split("\n")) {
      const hidden = hideInComments(line);
      if (hidden !== line) comments.set(hidden.trim(), [...(comments.get(hidden.trim()) ?? []), line.trim()]);
    }
  };

  if (savedDoc.errors.length > 0) {
    hideByLine(saved, remember);
    rememberComments(saved);
  } else {
    eachSecret(savedDoc, (value, place, set) => {
      byPlace.set(place, value);
      remember(value);
      set(mask(value));
    });
    rememberComments(savedDoc.toString({ lineWidth: 0 }));
  }

  // Comments first, a line at a time: they aren't part of what YAML reads
  const lines = edited.split("\n").map((line) => {
    const original = line.includes(MARK) ? comments.get(line.trim())?.shift() : undefined;
    return original === undefined ? line : line.slice(0, line.search(/\S/)) + original;
  });
  const doc = yaml.parseDocument(lines.join("\n"));
  if (doc.errors.length > 0) throw new Error(doc.errors[0]!.message);

  eachSecret(doc, (value, place, set) => {
    if (!value.startsWith(MARK)) return;
    const same = byPlace.get(place);
    if (same !== undefined && mask(same) === value) return set(same);
    // It was moved or renamed: fine as long as there is only one key it could be
    const matches = byMask.get(value);
    if (matches?.size !== 1) throw new Error(`The hidden value for ${place} doesn’t match a saved one. Type the whole key.`);
    set([...matches][0]!);
  });
  const text = doc.toString({ lineWidth: 0 });
  if (text.includes(MARK)) throw new Error("A hidden value was moved somewhere it can’t be restored. Type the whole key.");
  return text;
}
