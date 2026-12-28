/**
 * Edits config.yaml in place, keeping comments and everything it isn't asked to change.
 */

import { readFileSync } from "fs";
import * as yaml from "yaml";
import { parseConfig, type Config } from "./index";
import { writeFileAtomic } from "../lib/files";

/**
 * Change the settings file. The result is checked first: if TurboClaw couldn't
 * load it, nothing is written and this throws.
 */
export function editConfig(configPath: string, change: (doc: yaml.Document) => void): Config {
  const doc = yaml.parseDocument(readFileSync(configPath, "utf-8"));
  if (doc.errors.length > 0) throw new Error(`Failed to parse config file: ${doc.errors[0]!.message}`);
  if (!yaml.isMap(doc.contents)) doc.contents = doc.createNode({}) as any;
  change(doc);
  // lineWidth 0: don't fold long values such as commands onto several lines
  const text = doc.toString({ lineWidth: 0 });
  const config = parseConfig(text);
  writeFileAtomic(configPath, text);
  return config;
}

/**
 * Set a value, creating the sections above it. An empty section in the file
 * ("agents:" with nothing under it) is null, which setIn can't write into.
 */
export function setValue(doc: yaml.Document, keys: string[], value: unknown): void {
  for (let i = 1; i < keys.length; i++) {
    const parent = keys.slice(0, i);
    if (!yaml.isMap(doc.getIn(parent, true))) doc.setIn(parent, doc.createNode({}));
  }
  if (value === undefined) doc.deleteIn(keys);
  else doc.setIn(keys, doc.createNode(value));
}
