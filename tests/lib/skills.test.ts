import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { BUILT_IN_DIR, addBuiltInSkills, agentSkillsDir, describeSkill, skillsIn } from "../../src/lib/skills";

let workspace: string;
beforeEach(() => { workspace = fs.mkdtempSync(path.join(os.tmpdir(), "turboclaw-skills-")); });
afterEach(() => fs.rmSync(workspace, { recursive: true, force: true }));

test("an agent is given the built-in skills it's missing, and nothing of its own is replaced", () => {
  const own = path.join(agentSkillsDir(workspace), "turboclaw-memory");
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, "SKILL.md"), "Mine");

  const added = addBuiltInSkills(workspace);
  expect(added).toContain("turboclaw-goals");
  expect(added).not.toContain("turboclaw-memory");
  expect(fs.readlinkSync(path.join(agentSkillsDir(workspace), "turboclaw-goals"))).toBe(path.join(BUILT_IN_DIR, "turboclaw-goals"));
  expect(fs.readFileSync(path.join(own, "SKILL.md"), "utf-8")).toBe("Mine");
  expect(addBuiltInSkills(workspace)).toEqual([]);
});

test("a folder that isn't there isn't made", () => {
  expect(addBuiltInSkills(path.join(workspace, "gone"))).toEqual([]);
  expect(fs.existsSync(path.join(workspace, "gone"))).toBe(false);
});

test("every built-in skill has a description that can be read", () => {
  for (const name of skillsIn(BUILT_IN_DIR)) expect(describeSkill(path.join(BUILT_IN_DIR, name)).length).toBeGreaterThan(20);
});
