// Every role's prompt fits its budget: a host shows a hook's text whole only up to its cap, and the
// planner's role reaches its session as such a text, so a longer role is cut (trustmybot/tmb#295).
// A role is measured as it reaches its run: its body, then the rules every role gets. Skills and the
// rules have their own ceilings (docs/prompt-engineering/PROMPT_FILES.md).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { plannerRole, reviewerRole, SKILLS, SUBAGENT_ROLES } from "../../src/engine/index.ts";
import { LOCAL_PROGRAM, namingProgram, programName } from "../../src/engine/platform/program.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
/** The budget per text, below the 10,000 characters Claude Code shows of a hook's text. */
const ROLE_BUDGET = 8_000;
/** Anthropic's ceiling for a skill's main file. */
const SKILL_LINES_MAX = 500;
/** Anthropic's target for an always-loaded instruction file, for all rule files together. */
const RULES_LINES_MAX = 200;

/**
 * Every program name tmb runs as: namingProgram writes it into each role's commands at session start,
 * so a longer name makes a longer role. A pinned tmb-<version> is left out: its version, prerelease
 * suffix included, has no bound on its length.
 */
const PROGRAM_NAMES = ["tmb", programName("rc"), programName("dev"), LOCAL_PROGRAM];

const lineCount = (text: string) => text.trimEnd().split("\n").length;

describe("role size", () => {
  const roles: [string, string][] = [
    ["planner", plannerRole],
    ["reviewer (session)", reviewerRole],
    ...SUBAGENT_ROLES.map((role): [string, string] => [role.name, role.prompt]),
  ];

  test("the check sees every role", () => {
    const folders = readdirSync(path.join(ROOT, "prompts", "roles"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    expect(folders).toEqual(expect.arrayContaining(["planner", "reviewer", "worker"]));
    expect(roles.map(([name]) => name)).toEqual(expect.arrayContaining(["planner", "reviewer", "worker"]));
  });

  test(`every role, with the rules, is at most ${ROLE_BUDGET} characters under each program name`, () => {
    const over = PROGRAM_NAMES.flatMap((program) =>
      roles.map(([name, text]): [string, number] => [`prompts/roles/${name} under ${program}`, namingProgram(text, program).length]).filter(([, length]) => length > ROLE_BUDGET),
    ).map(([where, length]) => `${where}: ${length} characters`);
    expect(over).toEqual([]);
  });

  test(`every skill's SKILL.md is at most ${SKILL_LINES_MAX} lines`, () => {
    expect(SKILLS.length).toBeGreaterThan(0);
    const over = SKILLS.map((skill) => ({ file: `prompts/skills/${skill.name}/SKILL.md`, lines: lineCount(readFileSync(path.join(ROOT, "prompts", "skills", skill.name, "SKILL.md"), "utf8")) }))
      .filter((skill) => skill.lines > SKILL_LINES_MAX)
      .map((skill) => `${skill.file}: ${skill.lines} lines`);
    expect(over).toEqual([]);
  });

  test(`all rule files together are under ${RULES_LINES_MAX} lines`, () => {
    const files = readdirSync(path.join(ROOT, "prompts", "rules"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    expect(files.length).toBeGreaterThan(0);
    const lines = files.reduce((sum, entry) => sum + lineCount(readFileSync(path.join(entry.parentPath, entry.name), "utf8")), 0);
    expect(lines).toBeLessThan(RULES_LINES_MAX);
  });
});
