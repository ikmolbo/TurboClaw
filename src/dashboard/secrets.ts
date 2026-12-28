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

/** The settings file with its keys hidden. */
export function hideSecrets(text: string): string {
  const doc = yaml.parseDocument(text);
  if (doc.errors.length > 0) {
    // It can't be read as YAML, so hide anything that looks like one of these lines
    return text.replace(/^(\s*(?:api_key|bot_token|\w*(?:TOKEN|KEY|SECRET|PASSWORD)\w*)\s*:\s*).+$/gim, `$1${MARK}`);
  }
  eachSecret(doc, (value, _place, set) => set(mask(value)));
  return doc.toString({ lineWidth: 0 });
}

/** Puts the saved keys back into an edited settings file. */
export function restoreSecrets(edited: string, saved: string): string {
  const doc = yaml.parseDocument(edited);
  if (doc.errors.length > 0) throw new Error(doc.errors[0]!.message);

  const byPlace = new Map<string, string>();
  const byMask = new Map<string, Set<string>>();
  eachSecret(yaml.parseDocument(saved), (value, place) => {
    byPlace.set(place, value);
    byMask.set(mask(value), (byMask.get(mask(value)) ?? new Set()).add(value));
  });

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
