// tmb's own skills: each a procedure from prompts/skills/, named for tmb, with a one-line trigger.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { LOADED_FILES, parseSkillFolder, SKILLS, SUBAGENT_ROLES, subagentRolesOf } from "../../../../src/engine/index.ts";
import { FORMER_SKILLS } from "../../../../src/engine/team/index.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";
import { openRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const SKILLS_DIR = path.join(REPO_ROOT, "prompts", "skills");

/**
 * Every skill name a user's role may still load: those of today, and each one renamed since. A new skill's name is
 * added; none is taken out. A name that is no skill any more goes in FORMER_SKILLS, with the skill to load instead.
 */
const SHIPPED = [
  "tmb-software-planning",
  "tmb-docs",
  "tmb-recovery",
  "tmb-code-graph-knowledge",
  "tmb-feedback",
  "tmb-onboarding",
  "tmb-programming",
  "tmb-code-review",
  "tmb-parallel-sessions",
  "tmb-skill-creator",
  "tmb-prompt-engineering",
  "tmb-doc-review",
  "tmb-system-review",
  "tmb-paper-review",
  "tmb-code-cleanup",
  "tmb-self-improving",
  "tmb-codebase-upkeep",
  "tmb-truest",
  "tmb-spec",
];

describe("tmb's own skills", () => {
  test("the list holds each skill once, in the order tmb writes them", () => {
    expect(SKILLS.map((skill) => skill.name)).toEqual(["tmb-software-planning", "tmb-docs", "tmb-recovery", "tmb-code-graph-knowledge", "tmb-feedback", "tmb-onboarding", "tmb-programming", "tmb-code-review", "tmb-parallel-sessions", "tmb-prompt-engineering", "tmb-doc-review", "tmb-system-review", "tmb-paper-review", "tmb-code-cleanup", "tmb-self-improving"]);
  });

  test("tmb-software-planning ships its title rule as a reference and names it where an issue, a task and a pull request get their titles", () => {
    const planning = SKILLS.find((skill) => skill.name === "tmb-software-planning")!;
    const file = readFileSync(path.join(SKILLS_DIR, "tmb-software-planning", "references", "titles.md"), "utf8");
    expect(planning.references).toContainEqual({ path: "references/titles.md", text: file });
    expect(file).toContain("3 to 7 words, 10 at most");
    const acceptance = planning.references?.find(({ path }) => path === "references/acceptance.md")!;
    const instructions = [
      ["SKILL.md", planning.prompt, "Parameters: title (as agreed"],
      ["SKILL.md", planning.prompt, "Parameters: issue_id, kind ("],
      [acceptance.path, acceptance.text, "| `title` |"],
      ["SKILL.md", planning.prompt, "One pull request per feature branch."],
    ] as const;
    for (const [source, text, start] of instructions) {
      const line = text.split("\n").find((line) => line.startsWith(start));
      const target = line?.match(/\[title guide\]\(([^)]+)\)/)?.[1];
      expect(target, `${source}: ${start}`).toBeDefined();
      expect(path.posix.join(path.posix.dirname(source), target!)).toBe("references/titles.md");
    }
    expect(planning.prompt).not.toMatch(/title[^\n]*\d+ characters/);
  });

  test("tmb-self-improving ships both its reference files, and no subagent role preloads it", () => {
    const skill = SKILLS.find(({ name }) => name === "tmb-self-improving")!;
    const text = (file: string) => readFileSync(path.join(SKILLS_DIR, skill.name, file), "utf8");
    expect(skill.references).toEqual(["references/code-review.md", "references/tests.md"].map((file) => ({ path: file, text: text(file) })));
    expect(SUBAGENT_ROLES.filter((role) => role.skills?.includes(skill.name))).toEqual([]);
  });

  test("prompt engineering ships the six references it links to and is available on demand", () => {
    const skill = SKILLS.find(({ name }) => name === "tmb-prompt-engineering")!;
    const routes = ["audit", "evaluation", "installation", "roles", "rules", "skills"].map((name) => `references/${name}.md`);
    expect(skill.references).toEqual(routes.map((file) => ({
      path: file,
      text: readFileSync(path.join(SKILLS_DIR, skill.name, file), "utf8"),
    })));
    for (const route of routes) expect(skill.prompt).toContain(`](${route})`);
    expect(SUBAGENT_ROLES.filter((role) => role.skills?.includes(skill.name))).toEqual([]);
  });

  test("a stored role naming the former skill loads the current name without changing the record", () => {
    const project = openRecord();
    try {
      const prompt = "Read tmb-skill-creator/SKILL.md. Keep custom-tmb-skill-creator intact.";
      project.store.createRole({ kind: "human" }, { name: "author", purpose: "Authors prompts.", prompt });
      const role = subagentRolesOf(project.store, "test-host").find(({ name }) => name === "author")!;
      expect(role.prompt).toContain("Read tmb-prompt-engineering/SKILL.md. Keep custom-tmb-skill-creator intact.");
      expect(project.store.listRoles().find(({ name }) => name === "author")?.prompt).toBe(prompt);
    } finally {
      project.close();
    }
  });

  test("stored role references resolve to shipped prompt engineering files", () => {
    const project = openRecord();
    try {
      const skill = SKILLS.find(({ name }) => name === "tmb-prompt-engineering")!;
      const references = [
        ["references/patterns.md", "references/skills.md"],
        ["references/templates.md", "references/skills.md"],
        ["references/checklist.md", "SKILL.md"],
        ["references/evaluation.md", "references/evaluation.md"],
      ];
      const paths = ["tmb-skill-creator", skill.name].flatMap((name) => references.map(([old, current]) => ({
        before: `[Read](prompts/skills/${name}/${old})`,
        after: `[Read](prompts/skills/${skill.name}/${current})`,
        destination: `prompts/skills/${skill.name}/${current}`,
      })));
      const nameOnly = "Use the tmb-skill-creator skill.";
      const unrelated = "Keep references/patterns.md and custom-tmb-skill-creator/references/checklist.md intact.";
      const prompt = [...paths.map(({ before }) => before), nameOnly, unrelated].join("\n");
      project.store.createRole({ kind: "human" }, { name: "author", purpose: "Authors prompts.", prompt });
      const role = subagentRolesOf(project.store, "test-host").find(({ name }) => name === "author")!;

      for (const { after, destination } of paths) {
        expect(role.prompt).toContain(after);
        expect(LOADED_FILES).toContain(destination);
      }
      const expected = [...paths.map(({ after }) => after), "Use the tmb-prompt-engineering skill.", unrelated].join("\n");
      expect(role.prompt.startsWith(`${expected}\n\n`)).toBe(true);
      expect(project.store.listRoles().find(({ name }) => name === "author")?.prompt).toBe(prompt);
    } finally {
      project.close();
    }
  });

  test("each skill is named tmb-…, has a one-line description and its prompt from its SKILL.md's header and body", () => {
    for (const skill of SKILLS) {
      expect(skill.name).toMatch(/^tmb-[a-z0-9-]+$/);
      expect(skill.description).not.toContain("\n");
      expect(skill.description.length).toBeGreaterThan(0);
      const file = parseSkillFolder(skill.name, readFileSync(path.join(SKILLS_DIR, skill.name, "SKILL.md"), "utf8"));
      expect(skill.description).toBe(file.description);
      expect(skill.prompt).toBe(file.body);
      expect([skill.license, skill.compatibility, skill.metadata, skill.allowedTools]).toEqual([file.license, file.compatibility, file.metadata, file.allowedTools]);
    }
  });

  test("each skill the planner's role or a skill names is a listed skill, and the role names every skill the planner uses: each but those only the worker or the reviewer preloads", () => {
    const role = readFileSync(path.join(REPO_ROOT, "prompts/roles/planner/ROLE.md"), "utf8");
    const namedIn = (text: string) => [...new Set(text.match(/\btmb-[a-z0-9-]+(?= skill)/g) ?? [])];
    // The role's Skills section names each skill bare ("- <situation>: tmb-<name>."), so only its tmb- names count: a
    // skill or a program name such as `tmb-dev` named elsewhere in the role does not.
    const skillsSection = (text: string) => text.match(/^## Skills\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? "";
    const namedInRole = (text: string) => [...new Set(skillsSection(text).match(/\btmb-[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [])];
    const names = SKILLS.map((skill) => skill.name);
    for (const name of [...namedInRole(role), ...SKILLS.map((skill) => skill.prompt).flatMap(namedIn)]) expect(names).toContain(name);
    expect(namedInRole(role).length).toBeGreaterThan(0);
    const preloaded = new Set(SUBAGENT_ROLES.flatMap((subagent) => subagent.skills ?? []));
    expect(preloaded.size).toBeGreaterThan(0);
    expect(namedInRole(role).sort()).toEqual(names.filter((name) => !preloaded.has(name)).sort());
  });

  test("each skill name tmb shipped is a skill of today or is kept in FORMER_SKILLS, and each of today is in the list", () => {
    const names = SKILLS.map((skill) => skill.name);
    expect(SHIPPED.filter((name) => !names.includes(name) && !Object.hasOwn(FORMER_SKILLS, name))).toEqual([]);
    expect(names.filter((name) => !SHIPPED.includes(name))).toEqual([]);
  });

  test("each former skill name is no skill of today and leads to one that is", () => {
    const names = new Set(SKILLS.map((skill) => skill.name));
    expect(Object.keys(FORMER_SKILLS).length).toBeGreaterThan(0);
    for (const [old, now] of Object.entries(FORMER_SKILLS)) expect([names.has(old), names.has(now)]).toEqual([false, true]);
  });
});
