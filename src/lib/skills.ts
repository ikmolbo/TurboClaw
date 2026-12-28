/**
 * Skills: one shared copy of each, linked into every agent that uses it.
 *
 * Shared skills live in ~/.turboclaw/skills, in any folder listed under
 * skill_directories, and in TurboClaw's own skills folder (the built-in ones).
 * An agent uses a skill when its .claude/skills folder has a link to it.
 */

import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import * as yaml from "yaml";
import { hashText, isInside, lstatOrNull } from "./files";

export const BUILT_IN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../skills");

export interface Skill {
  name: string;
  /** The folder it is in, as an absolute path. */
  folder: string;
  path: string;
  about: string;
  builtIn: boolean;
  /** Another skill with this name comes first, so agents can't be given this one. */
  hidden: boolean;
}

/** A skill entry in one agent's folder. */
export interface AgentSkill {
  name: string;
  path: string;
  /** "link": the shared copy. "own": only in this agent's folder. "broken": a link to nothing. */
  state: "link" | "own" | "broken";
}

export function defaultSkillsDir(): string {
  return path.join(os.homedir(), ".turboclaw", "skills");
}

/** Where new skills go: ~/.turboclaw/skills, unless skills are kept in an added folder instead. */
export function newSkillsDir(extraFolders: string[]): string {
  const added = extraFolders.map((f) => path.resolve(f)).find((f) => fs.existsSync(f));
  return added && skillsIn(defaultSkillsDir()).length === 0 ? added : defaultSkillsDir();
}

export function agentSkillsDir(workspace: string): string {
  return path.join(workspace, ".claude", "skills");
}

export function isSkillName(name: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name);
}

export function hasSkill(dir: string): boolean {
  return fs.existsSync(path.join(dir, "SKILL.md"));
}

function subfolders(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((n) => !n.startsWith(".")).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/** Names of the skills directly inside a folder. */
export function skillsIn(folder: string): string[] {
  return subfolders(folder).filter((name) => hasSkill(path.join(folder, name)));
}

/** The description from the top of a SKILL.md. */
export function describeSkill(dir: string): string {
  try {
    const top = fs.readFileSync(path.join(dir, "SKILL.md"), "utf-8").match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const about = top && yaml.parse(top[1]!)?.description;
    return typeof about === "string" ? about.trim() : "";
  } catch {
    return "";
  }
}

/** Every shared skill, in the order they are looked up. */
export function listSkills(extraFolders: string[]): Skill[] {
  const seen = new Set<string>();
  // Built-in names are taken first, so nothing else can stand in for them
  const folders = [BUILT_IN_DIR, defaultSkillsDir(), ...extraFolders.map((f) => path.resolve(f))];
  return [...new Set(folders)].flatMap((folder) =>
    skillsIn(folder).map((name) => {
      const hidden = seen.has(name);
      seen.add(name);
      const dir = path.join(folder, name);
      return { name, folder, path: dir, about: describeSkill(dir), builtIn: folder === BUILT_IN_DIR, hidden };
    })
  );
}

function realOrNull(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

/** What is in an agent's skills folder. */
export function agentSkills(workspace: string, shared: Skill[]): AgentSkill[] {
  const dir = agentSkillsDir(workspace);
  const known = new Set(shared.map((s) => realOrNull(s.path)));
  return subfolders(dir).flatMap((name): AgentSkill[] => {
    const p = path.join(dir, name);
    const real = realOrNull(p);
    if (!real) return [{ name, path: p, state: "broken" }];
    // Only a link may ever be removed. A real folder can be shared too, if someone added
    // this agent's own skills folder to skill_directories, but it is still the only copy.
    if (known.has(real) && lstatOrNull(p)?.isSymbolicLink()) return [{ name, path: p, state: "link" }];
    return hasSkill(p) ? [{ name, path: p, state: "own" }] : [];
  });
}

export function linkSkill(skillPath: string, workspace: string): void {
  const dir = agentSkillsDir(workspace);
  const dest = path.join(dir, path.basename(skillPath));
  fs.mkdirSync(dir, { recursive: true });
  const existing = lstatOrNull(dest);
  if (existing?.isSymbolicLink()) fs.unlinkSync(dest);
  else if (existing) throw new Error(`There is already a separate copy of ${path.basename(skillPath)} in ${dir}`);
  fs.symlinkSync(skillPath, dest);
}

/**
 * Give an agent any built-in skills it doesn't have, such as one added since it
 * was made. Whatever is already there under that name is left alone.
 */
export function addBuiltInSkills(workspace: string): string[] {
  if (!fs.existsSync(workspace)) return [];
  const missing = skillsIn(BUILT_IN_DIR).filter((name) => !lstatOrNull(path.join(agentSkillsDir(workspace), name)));
  for (const name of missing) linkSkill(path.join(BUILT_IN_DIR, name), workspace);
  return missing;
}

/**
 * Give an agent exactly these shared skills. Only links are added or removed:
 * a skill that lives in the agent's own folder is never touched.
 */
export function setAgentSkills(workspace: string, wanted: string[], shared: Skill[]): void {
  const usable = new Map(shared.filter((s) => !s.hidden).map((s) => [s.name, s]));
  const want = new Set([...wanted, ...shared.filter((s) => s.builtIn).map((s) => s.name)]);
  const have = agentSkills(workspace, shared);

  for (const item of have) {
    if (item.state === "broken" || (item.state === "link" && !want.has(item.name))) fs.unlinkSync(item.path);
  }
  const kept = new Set(have.filter((i) => i.state === "own" || (i.state === "link" && want.has(i.name))).map((i) => i.name));
  for (const name of want) {
    const skill = usable.get(name);
    if (skill && !kept.has(name)) linkSkill(skill.path, workspace);
  }
}

/** Where a link inside a skill leads, if that is outside the skill and relative to it. */
function leadsOutside(skillDir: string, link: string): string | null {
  const target = fs.readlinkSync(link);
  if (path.isAbsolute(target)) return null;
  const full = path.resolve(path.dirname(link), target);
  return isInside(skillDir, full) ? null : full;
}

/** Copy a skill. Links to things outside it are made absolute, so they still lead there. */
export function copySkill(from: string, to: string): void {
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  const walk = (rel: string) => {
    for (const entry of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
      const at = path.join(rel, entry.name);
      if (entry.isDirectory()) walk(at);
      if (!entry.isSymbolicLink()) continue;
      const target = leadsOutside(from, path.join(from, at));
      if (!target) continue;
      fs.unlinkSync(path.join(to, at));
      fs.symlinkSync(target, path.join(to, at));
    }
  };
  walk("");
}

const hashes = new Map<string, { hash: string; at: number }>();

/**
 * A summary of everything in a folder, to tell whether two copies are the same.
 * Reading it all is slow for a big skill, so an answer up to maxAgeMs old will do.
 */
export function folderHash(dir: string, maxAgeMs = 0): string {
  const known = hashes.get(dir);
  if (known && Date.now() - known.at < maxAgeMs) return known.hash;
  const lines: string[] = [];
  const walk = (at: string, rel: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name === ".DS_Store") continue;
      const p = path.join(at, entry.name);
      if (entry.isSymbolicLink()) lines.push(`${rel}${entry.name}:link:${leadsOutside(dir, p) ?? fs.readlinkSync(p)}`);
      else if (entry.isDirectory()) walk(p, `${rel}${entry.name}/`);
      else if (entry.isFile()) lines.push(`${rel}${entry.name}:${hashText(fs.readFileSync(p))}`);
    }
  };
  walk(dir, "");
  const hash = hashText(lines.join("\n"));
  hashes.set(dir, { hash, at: Date.now() });
  return hash;
}
