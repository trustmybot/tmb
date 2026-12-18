// A shipped skill that breaks the Agent Skills spec or names a tool the server lacks still loads and
// misleads a model, so the skill checker (scripts/check_skill.ts) runs over every skill in prompts/skills/.
// Only its ERRORs fail here; WARNs are judgment calls. The checker reaches no network: it skips http(s) links.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkSkill, loadTools, skillFolders } from "../../scripts/check_skill.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const SKILLS = path.resolve(import.meta.dir, "../../prompts/skills");
const tools = loadTools();

function skillWith(folderName: string, skillMd: string): { folder: string; cleanup: () => void } {
  const root = mkdtempSync(path.join(tmpdir(), "check-skill-"));
  const folder = path.join(root, folderName);
  mkdirSync(folder);
  writeFileSync(path.join(folder, "SKILL.md"), skillMd);
  return { folder, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const VALID_HEADER = (name: string) => `---\nname: ${name}\ndescription: Does a thing. Use when asked. Do NOT use for others.\n---\n`;

describe("shipped skills pass the skill checker", () => {
  const folders = skillFolders(SKILLS);

  test("prompts/skills/ holds skills", () => {
    expect(folders.length).toBeGreaterThan(0);
  });

  for (const folder of folders) {
    test(`${path.basename(folder)} has no ERROR`, () => {
      expect(checkSkill(folder, tools).errs).toEqual([]);
    });
  }
});

describe("the checker finds a broken skill", () => {
  test("a name that breaks the spec and does not match its folder is an ERROR", () => {
    const { folder, cleanup } = skillWith("bad-skill", VALID_HEADER("Bad_Name") + "# Body\n");
    try {
      const errs = checkSkill(folder, tools).errs.join("\n");
      expect(errs).toContain("name 'Bad_Name'");
      expect(errs).toContain("does not match folder");
    } finally {
      cleanup();
    }
  });

  test("a Call MCP tool line naming a tool the server lacks is an ERROR", () => {
    const { folder, cleanup } = skillWith("ghost-tool", VALID_HEADER("ghost-tool") + "# Body\nCall MCP tool: `no_such_tool`\n");
    try {
      expect(checkSkill(folder, tools).errs.join("\n")).toContain("'no_such_tool' is not in tmb's catalog");
    } finally {
      cleanup();
    }
  });

  test("a Call MCP tool line naming a served tool is no ERROR", () => {
    const { folder, cleanup } = skillWith("real-tool", VALID_HEADER("real-tool") + "# Body\nCall MCP tool: `task_brief`\n");
    try {
      expect(checkSkill(folder, tools).errs).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test("a folder without SKILL.md is an ERROR", () => {
    const { folder, cleanup } = skillWith("empty", "");
    try {
      rmSync(path.join(folder, "SKILL.md"));
      expect(checkSkill(folder, tools).errs.join("\n")).toContain("no SKILL.md");
    } finally {
      cleanup();
    }
  });
});
