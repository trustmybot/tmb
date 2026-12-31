// A prompt that names a tool tmb no longer serves sends a model to call something that is not there.
// Every backticked tool-looking name in prompts/roles, prompts/skills and prompts/rules (a skill's
// evals/ aside) is one the server serves, by the same catalog the server answers calls from.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { isToolName, OPERATIONS } from "../../src/engine/tools/handlers/index.ts";

setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
const FOLDERS = ["prompts/roles", "prompts/skills", "prompts/rules"];
const SKILL_EVALS = /^prompts\/skills\/[^/]+\/evals\//;
const TOOL_PREFIXES = ["graph_", "code_graph_", "task_", "feature_", "issue_", "settings_", "run_", "team_role_", "skill_eval", "skill_search", "feedback_", "check_dry_run", "failed_check_"];
const TOOL_SHAPED = new RegExp(`^(?:doc|(?:${TOOL_PREFIXES.join("|")})[a-z_]*)$`);
// A tool's input field, such as task_id, shares a tool prefix without being a tool.
const INPUT_FIELDS = new Set(Object.values(OPERATIONS).flatMap((operation) => Object.keys(operation.inputSchema.properties)));
const BACKTICKED_WORD = /`([a-z][a-z_]*)`/g;
// A `Call MCP tool:` inside a double-backtick span is the skill-writing guides quoting the line's format, with `name` as a placeholder.
const CALL_LINE = /(?<!``)Call MCP tool:\s*`([A-Za-z_]+)`/g;

function promptFiles(): string[] {
  return FOLDERS.flatMap((dir) =>
    readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/")),
  ).filter((file) => !SKILL_EVALS.test(file));
}

/** Each `file:line: name` where a prompt line names a tmb tool the server does not serve. */
export function unknownToolNames(file: string, text: string, isServed: (name: string) => boolean): string[] {
  const offenders: string[] = [];
  text.split("\n").forEach((line, index) => {
    const names = new Set<string>();
    for (const match of line.matchAll(BACKTICKED_WORD)) if (TOOL_SHAPED.test(match[1]!) && !INPUT_FIELDS.has(match[1]!)) names.add(match[1]!);
    for (const match of line.matchAll(CALL_LINE)) names.add(match[1]!);
    for (const name of names) if (!isServed(name)) offenders.push(`${file}:${index + 1}: ${name}`);
  });
  return offenders;
}

describe("prompts name only tools the server serves", () => {
  test("every backticked tool name and `Call MCP tool:` name in a prompt is in the tool catalog", () => {
    const files = promptFiles();
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.flatMap((file) => unknownToolNames(file, readFileSync(path.join(ROOT, file), "utf8"), isToolName));
    expect(offenders.join("\n")).toBe("");
  });

  test("a retired name is reported as file:line: name, and a served one is not", () => {
    const text = "Run `code_graph_find` first.\nCall MCP tool: `graph_find`\nUse `task_nope` and `doc` and `docs` and `task_id`.\nThe ``Call MCP tool: `name` `` form.";
    expect(unknownToolNames("prompts/skills/x/SKILL.md", text, isToolName)).toEqual(["prompts/skills/x/SKILL.md:2: graph_find", "prompts/skills/x/SKILL.md:3: task_nope"]);
  });
});

describe("scoped review evaluation fixtures", () => {
  const cases = [
    "tmb-code-review/evals/uses-current-evidence-for-advice",
    "tmb-doc-review/evals/keeps-scoped-decisions-in-force",
    "tmb-doc-review/evals/reports-a-contradiction",
    "tmb-system-review/evals/reports-without-issue-note",
  ];

  for (const name of cases) {
    test(name, () => {
      const dir = path.join(ROOT, "prompts/skills", name);
      const yaml = (file: string) => Bun.YAML.parse(readFileSync(path.join(dir, file), "utf8").split(/^---$/m).at(1)!) as Record<string, unknown>;
      const spec = Bun.YAML.parse(readFileSync(path.join(dir, "case.yaml"), "utf8")) as {
        schema_version: string;
        name: string;
        expected_outcome: string;
        context?: { scaffold_script: string };
      };
      expect(spec.schema_version).toBe("1.1");
      expect(spec.name).toBe(path.basename(name));
      expect(spec.expected_outcome.trim()).not.toBe("");
      if (spec.context) expect(readFileSync(path.join(dir, spec.context.scaffold_script), "utf8")).toStartWith("#!/usr/bin/env bash");

      const { allowed_tools: allowed } = yaml("prompt.md") as { allowed_tools: string[] };
      expect(allowed).toContain("Bash");
      expect(allowed).toContain("Write");
      expect(allowed.filter((tool) => tool.startsWith("mcp__tmb__")).every((tool) => isToolName(tool.slice("mcp__tmb__".length)))).toBe(true);

      const graders = readdirSync(path.join(dir, "graders")).map((file) => yaml(path.join("graders", file)));
      expect(graders.map(({ focus }) => focus).sort()).toEqual(["last_message", "trace"]);
      expect(graders.every(({ type, weight }) => type === "llm" && Number(weight) > 0)).toBe(true);
    });
  }
});
