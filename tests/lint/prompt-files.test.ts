// One loader: every file in prompts/roles/, prompts/skills/ and prompts/rules/ is loaded by
// src/engine/team/prompt-files.ts, and no other file under src/ imports from those folders. Each prompt
// is a folder named for it, with its main file (ROLE.md, SKILL.md, RULE.md) and any reference files
// beside it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { LOADED_FILES } from "../../src/engine/index.ts";
import { REVIEWER_FILE, WORKER_FILE } from "../../src/engine/team/prompt-files.ts";
import type { SkillCases } from "../prompts/cases.ts";
import { filesUnder } from "./files-under.ts";

setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
const FOLDERS = ["prompts/roles", "prompts/skills", "prompts/rules"];
const LOADER = "src/engine/team/prompt-files.ts";
const MAIN_FILE: Record<string, string> = { "prompts/roles": "ROLE.md", "prompts/skills": "SKILL.md", "prompts/rules": "RULE.md" };
// A skill's evals/ holds its test cases, which are never loaded or shipped (docs/prompt-engineering/SKILLS_EVAL.md).
const SKILL_EVALS = /^prompts\/skills\/[^/]+\/evals\//;
const IMPORTS_PROMPT_FILE = /from\s+["'](?:\.\.\/)+prompts\/(?:roles|skills|rules)\//;

describe("prompt files have one loader", () => {
  test("every file in prompts/roles/, prompts/skills/ and prompts/rules/ but a skill's evals/ is one the loader loads, and it loads no other", () => {
    expect([...LOADED_FILES].sort()).toEqual(FOLDERS.flatMap(filesUnder).filter((file) => !SKILL_EVALS.test(file)).sort());
  });

  test("no file under a skill's evals/ is loaded", () => {
    expect(FOLDERS.flatMap(filesUnder).some((file) => SKILL_EVALS.test(file))).toBe(true);
    expect(LOADED_FILES.filter((file) => SKILL_EVALS.test(file))).toEqual([]);
  });

  test("each of prompts/roles/, prompts/skills/ and prompts/rules/ holds only folders, and each folder holds its main file", () => {
    for (const folder of FOLDERS) {
      const entries = readdirSync(path.join(ROOT, folder), { withFileTypes: true });
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.filter((entry) => !entry.isDirectory()).map((entry) => `${folder}/${entry.name}`)).toEqual([]);
      const missing = entries.filter((entry) => !existsSync(path.join(ROOT, folder, entry.name, MAIN_FILE[folder]!))).map((entry) => `${folder}/${entry.name}/${MAIN_FILE[folder]}`);
      expect(missing).toEqual([]);
    }
  });

  test("no file under src/ but the loader imports from prompts/roles/, prompts/skills/ or prompts/rules/", () => {
    const importers = filesUnder("src").filter((file) => /\.tsx?$/.test(file) && IMPORTS_PROMPT_FILE.test(readFileSync(path.join(ROOT, file), "utf8")));
    expect(importers).toEqual([LOADER]);
  });
});

// Every shipped skill has its cases (docs/prompt-engineering/SKILLS_EVAL.md): a case file in
// tests/prompts/, or an evals/ folder in the skill's own folder. A skill a role's header preloads loads with
// that role's agent, not from a message, so its case file says which role preloads it.
const CASES = "tests/prompts";

/** The skills with neither a case file nor an evals/ folder. */
function skillsWithoutCases(skills: readonly string[], caseFiles: readonly string[], evalsFolders: readonly string[]): string[] {
  return skills.filter((skill) => !caseFiles.includes(skill) && !evalsFolders.includes(skill));
}

/** Each mismatch between the roles' preloaded skills and the case files' preloadedBy, said as what is wrong. */
function preloadMismatches(roles: readonly { name: string; skills: readonly string[] }[], cases: readonly Pick<SkillCases, "skill" | "preloadedBy">[]): string[] {
  const problems: string[] = [];
  for (const role of roles) {
    for (const skill of role.skills) {
      const file = cases.find((c) => c.skill === skill);
      if (!file) problems.push(`role ${role.name} preloads ${skill}, which has no case file in ${CASES}/`);
      else if (file.preloadedBy !== role.name) problems.push(`role ${role.name} preloads ${skill}, but ${CASES}/${skill}.ts says preloadedBy ${file.preloadedBy ?? "nothing"}`);
    }
  }
  for (const file of cases) {
    if (file.preloadedBy === undefined) continue;
    const role = roles.find((r) => r.name === file.preloadedBy);
    if (!role || !role.skills.includes(file.skill)) problems.push(`${CASES}/${file.skill}.ts says preloadedBy ${file.preloadedBy}, but that role's header does not preload ${file.skill}`);
  }
  return problems;
}

const SKILLS = readdirSync(path.join(ROOT, "prompts/skills"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const CASE_FILES = readdirSync(path.join(ROOT, CASES)).filter((file) => file.startsWith("tmb-") && file.endsWith(".ts")).map((file) => file.slice(0, -3));
const EVALS = SKILLS.filter((skill) => existsSync(path.join(ROOT, "prompts/skills", skill, "evals")));
const ROLES = [WORKER_FILE, REVIEWER_FILE].map((role) => ({ name: role.name, skills: role.header?.skills ?? [] }));

describe("every skill has its cases", () => {
  test("every skill folder in prompts/skills/ has tests/prompts/<skill>.ts or an evals/ folder", () => {
    expect(skillsWithoutCases(SKILLS, CASE_FILES, EVALS)).toEqual([]);
  });

  test("prompt engineering has authoring, read-only audit and near-miss fixtures outside the loader", () => {
    const skill = "tmb-prompt-engineering";
    const scenarios = [
      "writes-a-role",
      "writes-a-shared-rule",
      "writes-and-evaluates-a-skill",
      "audits-prompt-changes-read-only",
      "routes-prompt-documentation-consistency-to-doc-review",
      "skips-fix-a-bug",
      "skips-skill-level-field",
    ];
    for (const scenario of scenarios) {
      const folder = path.join("prompts/skills", skill, "evals", scenario);
      const prompt = readFileSync(path.join(ROOT, folder, "prompt.md"), "utf8");
      expect(prompt).toContain(`tags: [${skill}]`);
      const spec = Bun.YAML.parse(readFileSync(path.join(ROOT, folder, "case.yaml"), "utf8"));
      expect(spec).toMatchObject({ schema_version: "1.1", name: scenario, expected_outcome: expect.any(String) });
      const graders = readdirSync(path.join(ROOT, folder, "graders"));
      expect(graders.some((file) => file.endsWith(".md"))).toBe(true);
      expect(LOADED_FILES.some((file) => file.startsWith(`${folder}/`))).toBe(false);
    }
  });

  test("a skill with neither a case file nor an evals/ folder is named", () => {
    expect(skillsWithoutCases(["tmb-a", "tmb-b", "tmb-c"], ["tmb-a"], ["tmb-b"])).toEqual(["tmb-c"]);
  });

  test("a skill a role's header preloads has a case file naming that role, and a case file's preloadedBy names a role that preloads it", async () => {
    const cases = await Promise.all(CASE_FILES.map(async (file) => ((await import(`../prompts/${file}.ts`)) as { default: SkillCases }).default));
    expect(ROLES.some((role) => role.skills.length > 0)).toBe(true);
    expect(preloadMismatches(ROLES, cases)).toEqual([]);
  });

  test("a preloaded skill whose case file does not name the role, or names a role that does not preload it, is named", () => {
    const roles = [{ name: "worker", skills: ["tmb-a"] }, { name: "reviewer", skills: [] }];
    expect(preloadMismatches(roles, [{ skill: "tmb-a" }])).toEqual([`role worker preloads tmb-a, but ${CASES}/tmb-a.ts says preloadedBy nothing`]);
    expect(preloadMismatches(roles, [])).toEqual([`role worker preloads tmb-a, which has no case file in ${CASES}/`]);
    expect(preloadMismatches(roles, [{ skill: "tmb-a", preloadedBy: "worker" }, { skill: "tmb-b", preloadedBy: "reviewer" }])).toEqual([
      `${CASES}/tmb-b.ts says preloadedBy reviewer, but that role's header does not preload tmb-b`,
    ]);
  });
});

test("worker skill does not prescribe blanket Git staging", () => {
  const skill = readFileSync(path.join(ROOT, "prompts/skills/tmb-programming/SKILL.md"), "utf8");
  expect(skill.match(/\bgit(?: -C \S+)? (?:add (?:-A|--all|\.(?=\s|`))|commit -a\b)/g)).toBeNull();
});
