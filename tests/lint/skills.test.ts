// A shipped skill that breaks the Agent Skills spec or names a tool the server lacks still loads and
// misleads a model, so the skill checker (scripts/check_skill.ts) runs over every skill in prompts/skills/.
// Only its ERRORs fail here; WARNs are judgment calls. The checker reaches no network: it skips http(s) links.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkSkill, loadTools, skillFolders } from "../../scripts/check_skill.ts";
import { checkSkillFolder } from "../../src/engine/team/skill-check.ts";

setDefaultTimeout(30_000);

const SKILLS = path.resolve(import.meta.dir, "../../prompts/skills");
const tools = loadTools();

function skillWith(folderName: string, skillMd: string): { root: string; folder: string; cleanup: () => void } {
  const root = mkdtempSync(path.join(tmpdir(), "check-skill-"));
  const folder = path.join(root, "prompts", "skills", folderName);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "SKILL.md"), skillMd);
  return { root, folder, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const VALID_HEADER = (name: string) => `---\nname: ${name}\ndescription: Adds catalog entries for new products.\n---\n`;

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

describe("built-in loader compatibility", () => {
  test("a literal multiline description is portable and fails the built-in loader", () => {
    const name = "catalog-entry";
    const text = `---\nname: ${name}\ndescription: |\n  Adds catalog entries.\n  Use for new products.\n---\nAdd a product.\n`;
    const { folder, cleanup } = skillWith(name, text);
    try {
      expect(checkSkill(folder, tools)).toEqual({ errs: [], warns: [] });
      expect(checkSkill(folder, tools, { shipped: true }).errs).toEqual([
        `TMB built-in loader: prompts/skills/${name}/SKILL.md: header line "  Adds catalog entries." is indented under no field that holds a map (metadata)`,
      ]);
    } finally {
      cleanup();
    }
  });

  test("a valid YAML description and metadata retain quotes in the built-in loader", () => {
    const name = "catalog-entry";
    const text = `---\nname: ${name}\ndescription: "Adds catalog entries."\nmetadata:\n  mcp-server: 'tmb'\n---\nAdd a product.\n`;
    const { folder, cleanup } = skillWith(name, text);
    try {
      expect(checkSkill(folder, tools, { shipped: true }).errs).toEqual([
        "TMB built-in loader reads 'description' differently from YAML",
        "TMB built-in loader reads 'metadata.mcp-server' differently from YAML",
      ]);
    } finally {
      cleanup();
    }
  });

  test("a YAML field error is reported once", () => {
    const name = "catalog-entry";
    const { folder, cleanup } = skillWith(name, `---\nname: ${name}\n---\nAdd a product.\n`);
    try {
      expect(checkSkill(folder, tools, { shipped: true }).errs).toEqual(["description must be a non-empty string"]);
    } finally {
      cleanup();
    }
  });

  test("host-specific instructions are accepted in a portable project prompts folder", () => {
    const name = "catalog-entry";
    const { folder, cleanup } = skillWith(name, VALID_HEADER(name) + "Use the catalog schema in Codex.\n");
    try {
      expect(checkSkill(folder, tools)).toEqual({ errs: [], warns: [] });
    } finally {
      cleanup();
    }
  });
});

describe("portable YAML frontmatter fences", () => {
  const description = "---\r\nname: catalog-entry\r\ndescription: |\r\n  ---\r\n  Use for products.\r\n";
  const draftOptions = { testCase: false, filesOnly: true };

  test("indented dashes start a literal description and a column-one fence closes it", () => {
    const { root, folder, cleanup } = skillWith("catalog-entry", description + "--- \t\r\nAdd a product.\r\n");
    try {
      expect(checkSkill(folder, tools)).toEqual({ errs: [], warns: [] });
      expect(checkSkillFolder(root, folder, draftOptions)).toBe(folder);
    } finally {
      cleanup();
    }
  });

  test("indented dashes do not close an unclosed YAML header", () => {
    const { root, folder, cleanup } = skillWith("catalog-entry", description);
    try {
      expect(checkSkill(folder, tools).errs).toEqual(["frontmatter does not close with ---"]);
      expect(() => checkSkillFolder(root, folder, draftOptions)).toThrow("the frontmatter is not closed");
    } finally {
      cleanup();
    }
  });

  test("indented dashes do not hide malformed YAML before the closing fence", () => {
    const { root, folder, cleanup } = skillWith("catalog-entry", description + "license: [MIT\r\n---\r\n");
    try {
      expect(checkSkill(folder, tools).errs[0]).toContain("frontmatter is not valid YAML");
      expect(() => checkSkillFolder(root, folder, draftOptions)).toThrow("the frontmatter is not valid YAML");
    } finally {
      cleanup();
    }
  });

  test("indented dashes do not hide an invalid top-level field", () => {
    const text = "---\nname: catalog-entry\ndescription: |\n  Adds catalog entries.\n  ---\n  Use for products.\nversion: forbidden\n---\nAdd a product.\n";
    const { folder, cleanup } = skillWith("catalog-entry", text);
    try {
      expect(checkSkill(folder, tools).errs).toEqual([
        "top-level field 'version' is not in the spec; put custom keys under metadata",
      ]);
    } finally {
      cleanup();
    }
  });
});

describe("the checker accepts straightforward skills", () => {
  test("a short skill needs only portable fields and useful instructions", () => {
    const { folder, cleanup } = skillWith("claude-catalog", VALID_HEADER("claude-catalog") + "# Add a product\nUse the catalog schema.\n");
    try {
      expect(checkSkill(folder, tools)).toEqual({ errs: [], warns: [] });
    } finally {
      cleanup();
    }
  });

  test("500 lines pass and a long body gets an advisory estimate", () => {
    const { folder, cleanup } = skillWith("long-skill", VALID_HEADER("long-skill") + ("catalog entry ".repeat(4) + "\n").repeat(496));
    try {
      const result = checkSkill(folder, tools);
      expect(result.errs).toEqual([]);
      expect(result.warns.join("\n")).toContain("estimated tokens");
    } finally {
      cleanup();
    }
  });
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

  test("501 lines fail the TMB limit", () => {
    const { folder, cleanup } = skillWith("long-skill", VALID_HEADER("long-skill") + "An instruction.\n".repeat(497));
    try {
      expect(checkSkill(folder, tools).errs.join("\n")).toContain("501 lines (TMB: at most 500)");
    } finally {
      cleanup();
    }
  });

  const invalidHeaders = [
    ["malformed YAML", "description: Adds products: one at a time.", "not valid YAML"],
    ["non-string description", "description: 123", "description must be a non-empty string"],
    ["unknown field", "description: Adds catalog entries.\nversion: 1", "top-level field 'version'"],
    ["non-string metadata", "description: Adds catalog entries.\nmetadata:\n  version: 1", "metadata.version must be a string"],
    ["non-string allowed-tools", "description: Adds catalog entries.\nallowed-tools: [Read]", "allowed-tools must be"],
    ["non-string license", "description: Adds catalog entries.\nlicense: [MIT]", "license must be a string"],
    ["invalid compatibility", "description: Adds catalog entries.\ncompatibility: []", "compatibility must be 1-500 chars"],
    ["TMB restricted header characters", 'description: "Adds <product>."', "angle bracket"],
  ] as const;

  for (const [condition, fields, error] of invalidHeaders) {
    test(condition + " is an ERROR", () => {
      const { folder, cleanup } = skillWith("catalog-entry", `---\nname: catalog-entry\n${fields}\n---\nAdd a product.\n`);
      try {
        expect(checkSkill(folder, tools).errs.join("\n")).toContain(error);
      } finally {
        cleanup();
      }
    });
  }

  test("a link to a missing reference is an ERROR", () => {
    const { folder, cleanup } = skillWith("bad-link", VALID_HEADER("bad-link") + "Read the [schema](references/schema.md#product).\n");
    try {
      expect(checkSkill(folder, tools).errs.join("\n")).toContain("link to missing file references/schema.md");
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
  ["tmb-self-improvement", "order-delays", ["Skill", "Write", "mcp__tmb__issue_note"]],
  ["tmb-self-improvement", "stage-outcomes", ["Skill", "Read"]],
  ["tmb-self-improvement", "retrospective-in-chat", ["mcp__tmb__failed_review_list", "mcp__tmb__issue_note"]],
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
