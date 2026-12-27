// The Claude Code adapter's setup, doctor and remove as they write and delete tmb's skill and agent files.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter, skillFiles } from "../../../../src/adapters/claude-code/index.ts";
import type { Skill } from "../../../../src/engine/index.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";
import { referenceFiles } from "../skill-reference-fixtures.ts";
import { BINARY, project, useTempProject, writeHumanSkill } from "./skill-fixture.ts";

setDefaultTimeout(30_000);

useTempProject();

/** tmb's skills and shipped roles, by their folders in the repository. */
const SKILL_NAMES = readdirSync(path.join(REPO_ROOT, "prompts", "skills")).sort();

describe("adapter setup, doctor and remove with skills", () => {
  test("setup writes tmb's skills and says so, a second setup changes nothing, doctor finds no gap, and remove deletes them", () => {
    const human = writeHumanSkill("helper", "---\nname: helper\ndescription: mine\n---\n\nHelp.\n");
    const first = adapter.setup(project, BINARY);
    for (const name of SKILL_NAMES) {
      expect(first).toContain(`Wrote the ${name} skill to ${path.join(".claude", "skills", name, "SKILL.md")}.`);
      expect(readFileSync(skillFiles.filePath(project, name), "utf8")).toContain(`name: ${JSON.stringify(name)}`);
      for (const reference of referenceFiles(name)) {
        expect(readFileSync(path.join(path.dirname(skillFiles.filePath(project, name)), reference), "utf8")).toBe(readFileSync(path.join(REPO_ROOT, "prompts", "skills", name, reference), "utf8"));
      }
    }
    expect(adapter.setup(project, BINARY).filter((line) => !/already|kept/.test(line))).toEqual([]);
    expect(adapter.wiringGaps!(project, BINARY)).toEqual([]);

    const removed = adapter.remove(project);
    for (const name of SKILL_NAMES) expect(removed).toContain(`Removed tmb's skill file ${path.join(".claude", "skills", name, "SKILL.md")}.`);
    expect(readdirSync(skillFiles.dir(project))).toEqual(["helper"]);
    expect(existsSync(human)).toBe(true);
  });

  test("setup over an earlier build's tmb-spec skill removes tmb's folder, writes tmb-software-planning, and never removes a tmb-spec folder the Human made", () => {
    const old: Skill = { name: "tmb-spec", description: "An earlier build's skill", prompt: "Write the spec." };
    skillFiles.write(project, [old]);
    const oldFolder = path.dirname(skillFiles.filePath(project, "tmb-spec"));
    expect(existsSync(oldFolder)).toBe(true);

    const lines = adapter.setup(project, BINARY);
    expect(existsSync(oldFolder)).toBe(false);
    expect(lines.join("\n")).toContain("tmb-spec");
    expect(readdirSync(skillFiles.dir(project)).sort()).toEqual(SKILL_NAMES);
    expect(readdirSync(skillFiles.dir(project))).toContain("tmb-software-planning");

    const human = writeHumanSkill("tmb-spec", "---\nname: tmb-spec\ndescription: mine\n---\n\nThe Human's own spec skill.\n");
    adapter.setup(project, BINARY);
    expect(readFileSync(human, "utf8")).toBe("---\nname: tmb-spec\ndescription: mine\n---\n\nThe Human's own spec skill.\n");
    expect(readdirSync(skillFiles.dir(project))).toContain("tmb-software-planning");
  });

  test("upgrades managed planning skills and preserves edited copies", () => {
    const old: Skill = { name: "tmb-planning", description: "Earlier planning skill", prompt: "Plan work." };
    const file = skillFiles.filePath(project, old.name);
    skillFiles.write(project, [old]);
    adapter.setup(project, BINARY);
    expect(existsSync(path.dirname(file))).toBe(false);
    expect(readdirSync(skillFiles.dir(project))).toContain("tmb-software-planning");
    rmSync(skillFiles.dir(project), { recursive: true });
    skillFiles.write(project, [old]);
    const edited = `${readFileSync(file, "utf8")}My own step.\n`;
    writeFileSync(file, edited);
    adapter.setup(project, BINARY);
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(readdirSync(skillFiles.dir(project))).toContain("tmb-software-planning");
  });

  test("setup, which the refresh runs, over the earlier tmb-codebase-upkeep skill leaves tmb-code-cleanup alone, and keeps a copy the Human edited", () => {
    const old: Skill = { name: "tmb-codebase-upkeep", description: "The skill under its earlier name", prompt: "Find dead code." };
    const file = skillFiles.filePath(project, old.name);
    skillFiles.write(project, [old]);
    adapter.setup(project, BINARY);
    expect(existsSync(path.dirname(file))).toBe(false);
    expect(readdirSync(skillFiles.dir(project)).sort()).toEqual(SKILL_NAMES);
    expect(SKILL_NAMES).toContain("tmb-code-cleanup");

    rmSync(skillFiles.dir(project), { recursive: true });
    skillFiles.write(project, [old]);
    const edited = `${readFileSync(file, "utf8")}My own step.\n`;
    writeFileSync(file, edited);
    const lines = adapter.setup(project, BINARY);
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(lines.join("\n")).toContain(path.relative(project, file));
    expect(existsSync(skillFiles.filePath(project, "tmb-code-cleanup"))).toBe(true);
  });

  test("remove leaves no .claude folder when only tmb's files were in it", () => {
    adapter.setup(project, BINARY);
    adapter.remove(project);
    expect(existsSync(path.join(project, ".claude"))).toBe(false);
  });
});
