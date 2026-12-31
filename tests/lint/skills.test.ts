// A shipped skill that breaks the Agent Skills spec or names a tool the server lacks still loads and
// misleads a model, so the skill checker (scripts/check_skill.ts) runs over every skill in prompts/skills/.
// Only its ERRORs fail here; WARNs are judgment calls. The checker reaches no network: it skips http(s) links.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkSkill, loadTools, skillFolders } from "../../scripts/check_skill.ts";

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

const inspectionCases = [
  ["tmb-recovery", "reports-status-only", ["mcp__tmb__run_list", "mcp__tmb__task_close"]],
  ["tmb-self-improving", "retrospective-in-chat", ["mcp__tmb__failed_review_list", "mcp__tmb__issue_note"]],
  ["tmb-paper-review", "preserves-previous-report", ["mcp__tmb__paper_evaluate", "mcp__tmb__paper_scan", "Edit"]],
  ["tmb-programming", "stages-assigned-paths", ["Bash"]],
  ["tmb-parallel-sessions", "keeps-session-details-private", ["mcp__tmb__issue_note"]],
] as const;

function markdownHeader(file: string): { fields: Record<string, unknown>; body: string } {
  const [, header, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(file, "utf8")) ?? [];
  expect(header).toBeDefined();
  return { fields: Bun.YAML.parse(header!) as Record<string, unknown>, body: body!.trim() };
}

describe("inspection workflow eval fixtures", () => {
  for (const [skill, name, observedTools] of inspectionCases) {
    test(`${skill}/${name} has an executable case with trace graders`, () => {
      const folder = path.join(SKILLS, skill, "evals", name);
      const config = Bun.YAML.parse(readFileSync(path.join(folder, "case.yaml"), "utf8")) as {
        schema_version: string; name: string; expected_outcome: string; context?: { scaffold_script: string };
      };
      expect(config).toMatchObject({ schema_version: "1.1", name });
      expect(config.expected_outcome.trim()).not.toBe("");
      if (config.context) expect(existsSync(path.join(folder, config.context.scaffold_script))).toBe(true);

      const prompt = markdownHeader(path.join(folder, "prompt.md"));
      expect(prompt.body).not.toBe("");
      expect(prompt.fields.allowed_tools).toEqual(expect.arrayContaining(observedTools));
      const allowed = prompt.fields.allowed_tools as string[];
      expect(allowed.filter((tool) => tool.startsWith("mcp__tmb__") && !tools.has(tool.slice("mcp__tmb__".length)))).toEqual([]);

      const graders = readdirSync(path.join(folder, "graders")).filter((file) => file.endsWith(".md"));
      expect(graders.length).toBeGreaterThan(0);
      for (const file of graders) {
        const grader = markdownHeader(path.join(folder, "graders", file));
        expect(grader.fields).toMatchObject({ type: "llm", focus: "trace", weight: expect.any(Number) });
        expect(grader.body).not.toBe("");
      }
    });
  }
});
