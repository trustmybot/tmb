// A fresh Claude Code setup writes tmb's real roles and skills from their folders in prompts/.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter, roleFiles, skillFiles } from "../../../src/adapters/claude-code/index.ts";
import { roleFileText } from "../../../src/adapters/claude-code/role-files.ts";
import { skillFileText } from "../../../src/adapters/claude-code/skill-files.ts";
import { parseRoleFolder, parseSkillFolder, SKILLS, skillOf, SUBAGENT_ROLES, withRules } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const BINARY = [path.join(tmpdir(), "tmb bin", "tmb")];

let project: string;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-shipped-files-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

/** Every file under a folder, by its path inside it, sorted. */
function filesIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

describe("adapter setup with tmb's own roles and skills", () => {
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
});
