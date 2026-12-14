// tmb's own skills: each a procedure from prompts/skills/, named for tmb, with a one-line trigger.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseSkillFolder, SKILLS, SUBAGENT_ROLES } from "../../../../src/engine/index.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const SKILLS_DIR = path.join(REPO_ROOT, "prompts", "skills");

describe("tmb's own skills", () => {
  test("every folder in prompts/skills/ is a listed skill, and every listed skill has its folder with a SKILL.md", () => {
    const folders = readdirSync(SKILLS_DIR, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    expect(readdirSync(SKILLS_DIR).sort()).toEqual(folders);
    expect(SKILLS.map((skill) => skill.name).sort()).toEqual(folders);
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

  test("each skill carries every file in its folder but SKILL.md and its evals/ as a reference, by its path and text", () => {
    for (const skill of SKILLS) {
      const folder = path.join(SKILLS_DIR, skill.name);
      const onDisk = readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
        .filter((ref) => ref !== "SKILL.md" && !ref.startsWith("evals/"))
        .sort();
      expect((skill.references ?? []).map((ref) => ref.path).sort()).toEqual(onDisk);
      for (const ref of skill.references ?? []) expect(ref.text).toBe(readFileSync(path.join(folder, ref.path), "utf8"));
    }
    expect(SKILLS.find((skill) => skill.name === "tmb-skill-creator")?.references?.map((ref) => ref.path)).toEqual([
      "references/checklist.md",
      "references/evaluation.md",
      "references/patterns.md",
      "references/templates.md",
    ]);
    expect(SKILLS.find((skill) => skill.name === "tmb-paper-review")?.references?.map((ref) => ref.path)).toEqual(["references/registry.md"]);
  });

  test("names are unique", () => {
    expect(new Set(SKILLS.map((skill) => skill.name)).size).toBe(SKILLS.length);
  });

  test("each skill the planner's role or a skill names is a listed skill, and the role names every skill no shipped subagent role preloads", () => {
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
});
