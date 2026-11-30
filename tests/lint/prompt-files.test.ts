// One loader: every file in prompts/roles/, prompts/skills/ and prompts/rules/ is loaded by
// src/engine/team/prompt-files.ts, and no other file under src/ imports from those folders. Each prompt
// is a folder named for it, with its main file (ROLE.md, SKILL.md, RULE.md) and any reference files
// beside it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { LOADED_FILES } from "../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
const FOLDERS = ["prompts/roles", "prompts/skills", "prompts/rules"];
const LOADER = "src/engine/team/prompt-files.ts";
const MAIN_FILE: Record<string, string> = { "prompts/roles": "ROLE.md", "prompts/skills": "SKILL.md", "prompts/rules": "RULE.md" };
// A skill's evals/ holds its test cases, which are never loaded or shipped (docs/prompt-engineering/SKILLS_EVAL.md).
const SKILL_EVALS = /^prompts\/skills\/[^/]+\/evals\//;
const IMPORTS_PROMPT_FILE = /from\s+["'](?:\.\.\/)+prompts\/(?:roles|skills|rules)\//;

function filesUnder(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
}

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
