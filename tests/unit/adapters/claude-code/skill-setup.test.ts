// The Claude Code adapter's setup, doctor and remove as they write and delete tmb's skill and agent files.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { adapter, roleFiles, skillFiles } from "../../../../src/adapters/claude-code/index.ts";
import { roleFileText } from "../../../../src/adapters/claude-code/role-files.ts";
import { skillFileText } from "../../../../src/adapters/claude-code/skill-files.ts";
import { parseRoleFolder, parseSkillFolder, type Skill, SKILLS, skillOf, SUBAGENT_ROLES, withRules } from "../../../../src/engine/index.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";
import { BINARY, project, useTempProject, writeHumanSkill } from "./skill-fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTempProject();

/** Every file under a folder, by its path inside it, sorted. */
function filesIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

describe("adapter setup, doctor and remove with skills", () => {
  test("setup writes tmb's skills and says so, a second setup changes nothing, doctor finds no gap, and remove deletes them", () => {
    const human = writeHumanSkill("helper", "---\nname: helper\ndescription: mine\n---\n\nHelp.\n");
    const first = adapter.setup(project, BINARY);
    expect(SKILLS.map((skill) => skill.name)).toEqual(["tmb-planning", "tmb-docs", "tmb-truest", "tmb-recovery", "tmb-code-graph-knowledge", "tmb-feedback", "tmb-onboarding", "tmb-programming", "tmb-code-review", "tmb-parallel-sessions", "tmb-skill-creator", "tmb-doc-review", "tmb-system-review", "tmb-paper-review"]);
    for (const skill of SKILLS) {
      expect(first).toContain(`Wrote the ${skill.name} skill to ${path.join(".claude", "skills", skill.name, "SKILL.md")}.`);
      expect(readFileSync(skillFiles.filePath(project, skill.name), "utf8")).toBe(skillFileText(skill));
    }
    expect(adapter.setup(project, BINARY).filter((line) => !/already|kept/.test(line))).toEqual([]);
    expect(adapter.wiringGaps!(project, BINARY)).toEqual([]);

    const removed = adapter.remove(project);
    for (const skill of SKILLS) expect(removed).toContain(`Removed tmb's skill file ${path.join(".claude", "skills", skill.name, "SKILL.md")}.`);
    expect(readdirSync(skillFiles.dir(project))).toEqual(["helper"]);
    expect(existsSync(human)).toBe(true);
  });

  test("a fresh setup writes each agent file and skill folder from its prompt folder's main file and reference files alone, never its evals/, so where the folder sits changes no byte", () => {
    // The temp project is no git work tree, so the agent files carry no worktree isolation.
    adapter.setup(project, BINARY);
    const agents = readdirSync(path.dirname(roleFiles.filePath(project, "worker"))).sort();
    expect(agents).toEqual(SUBAGENT_ROLES.map((role) => `${role.name}.md`).sort());
    for (const role of SUBAGENT_ROLES) {
      const file = parseRoleFolder(role.name, readFileSync(path.join(REPO_ROOT, "prompts", "roles", role.name, "ROLE.md"), "utf8"), { subagent: true });
      const fromDisk = { ...role, description: file.description!, prompt: withRules(file.body, role.name) };
      expect(readFileSync(roleFiles.filePath(project, role.name), "utf8")).toBe(roleFileText(fromDisk, { hostWorktree: false, toolServer: { kind: "project" } }));
    }
    expect(readdirSync(skillFiles.dir(project)).sort()).toEqual(SKILLS.map((skill) => skill.name).sort());
    for (const skill of SKILLS) {
      const folder = path.join(REPO_ROOT, "prompts", "skills", skill.name);
      const refs = filesIn(folder).filter((file) => file !== "SKILL.md" && !file.startsWith("evals/"));
      const references = Object.fromEntries(refs.map((ref) => [ref, readFileSync(path.join(folder, ref), "utf8")]));
      const fromDisk = skillOf(parseSkillFolder(skill.name, readFileSync(path.join(folder, "SKILL.md"), "utf8"), references));
      const written = path.dirname(skillFiles.filePath(project, skill.name));
      expect(filesIn(written)).toEqual(["SKILL.md", ...refs].sort());
      expect(readFileSync(skillFiles.filePath(project, skill.name), "utf8")).toBe(skillFileText(fromDisk));
      for (const ref of refs) expect(readFileSync(path.join(written, ref), "utf8")).toBe(references[ref]!);
    }
  });

  test("setup over an earlier build's tmb-spec skill removes tmb's folder, writes tmb-planning, and never removes a tmb-spec folder the Human made", () => {
    const old: Skill = { name: "tmb-spec", description: "An earlier build's skill", prompt: "Write the spec." };
    skillFiles.write(project, [old]);
    const oldFolder = path.dirname(skillFiles.filePath(project, "tmb-spec"));
    expect(existsSync(oldFolder)).toBe(true);

    const lines = adapter.setup(project, BINARY);
    expect(existsSync(oldFolder)).toBe(false);
    expect(lines.join("\n")).toContain("tmb-spec");
    expect(readdirSync(skillFiles.dir(project)).sort()).toEqual(SKILLS.map((skill) => skill.name).sort());
    expect(readdirSync(skillFiles.dir(project))).toContain("tmb-planning");

    const human = writeHumanSkill("tmb-spec", "---\nname: tmb-spec\ndescription: mine\n---\n\nThe Human's own spec skill.\n");
    adapter.setup(project, BINARY);
    expect(readFileSync(human, "utf8")).toBe("---\nname: tmb-spec\ndescription: mine\n---\n\nThe Human's own spec skill.\n");
    expect(readdirSync(skillFiles.dir(project))).toContain("tmb-planning");
  });

  test("remove leaves no .claude folder when only tmb's files were in it", () => {
    adapter.setup(project, BINARY);
    adapter.remove(project);
    expect(existsSync(path.join(project, ".claude"))).toBe(false);
  });
});
