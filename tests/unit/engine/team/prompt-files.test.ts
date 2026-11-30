// The loader of prompts/roles/, prompts/skills/ and prompts/rules/: each header parsed or refused naming
// its file, a skill's reference files carried, and the rules every role gets under one heading.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parsePromptFile, parseRoleFolder, parseRuleFile, parseRuleFolder, parseSkillFolder, plannerRole, reviewerRole, type RoleHeader, RULES, RULES_HEADING, skillOf, withRules } from "../../../../src/engine/index.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const SKILL = "---\nname: tmb-fixture\ndescription: For a test: when a test runs, with a colon\n---\n\n# Fixture\n\nRead [the table](table.md).\n";

describe("headers", () => {
  test("name and description come from the header, word for word, and the body is the rest", () => {
    expect(parsePromptFile("prompts/skills/tmb-fixture/SKILL.md", SKILL, { name: "tmb-fixture", description: true })).toEqual({
      name: "tmb-fixture",
      description: "For a test: when a test runs, with a colon",
      body: "# Fixture\n\nRead [the table](table.md).\n",
    });
  });

  test("a header with its name only is the planner's: it has no description", () => {
    expect(parsePromptFile("prompts/roles/planner/ROLE.md", "---\nname: planner\n---\n\n# You plan\n", { name: "planner", description: false })).toEqual({ name: "planner", body: "# You plan\n" });
    expect(() => parsePromptFile("prompts/roles/planner/ROLE.md", "---\nname: planner\ndescription: Plans.\n---\n\nBody\n", { name: "planner", description: false })).toThrow(
      "prompts/roles/planner/ROLE.md: header has a description",
    );
  });

  test.each([
    ["no header", "# Fixture\n", "has no header"],
    ["an unclosed header", "---\nname: tmb-fixture\n\n# Fixture\n", "has no header"],
    ["no description", "---\nname: tmb-fixture\n---\n\nBody\n", "header has no description"],
    ["no name", "---\ndescription: When.\n---\n\nBody\n", "header has no name"],
    ["another name", "---\nname: tmb-other\ndescription: When.\n---\n\nBody\n", "is not the file's own name"],
    ["an unknown field", "---\nname: tmb-fixture\ndescription: When.\nmodel: big\n---\n\nBody\n", "is not one tmb reads"],
    ["a field twice", "---\nname: tmb-fixture\nname: tmb-fixture\ndescription: When.\n---\n\nBody\n", "is given twice"],
    ["a line that is no field", "---\nname: tmb-fixture\njust words\n---\n\nBody\n", "is not `name: value`"],
    ["an empty field", "---\nname: tmb-fixture\ndescription: \n---\n\nBody\n", "is empty"],
    ["no body", "---\nname: tmb-fixture\ndescription: When.\n---\n\n", "has no body"],
    ["a description over 1,024 characters", `---\nname: tmb-fixture\ndescription: ${"x".repeat(1_025)}\n---\n\nBody\n`, "over 1024 characters"],
  ])("a header with %s fails, naming the file", (_case, text, why) => {
    expect(() => parsePromptFile("prompts/skills/tmb-fixture/SKILL.md", text, { name: "tmb-fixture", description: true })).toThrow(`prompts/skills/tmb-fixture/SKILL.md: `);
    expect(() => parsePromptFile("prompts/skills/tmb-fixture/SKILL.md", text, { name: "tmb-fixture", description: true })).toThrow(why);
  });
});

describe("a skill's folder", () => {
  test("a skill with a reference file carries it, by its path inside the folder", () => {
    const folder = parseSkillFolder("tmb-fixture", SKILL, { "table.md": "| a | b |\n", "more/notes.md": "Notes.\n" });
    expect(folder.references).toEqual([
      { path: "more/notes.md", text: "Notes.\n" },
      { path: "table.md", text: "| a | b |\n" },
    ]);
    const skill = skillOf(folder);
    expect(skill.prompt).toBe(folder.body);
    expect(skill.references).toEqual(folder.references);
  });

  test("a skill with no reference file has none", () => {
    expect(parseSkillFolder("tmb-fixture", SKILL).references).toEqual([]);
  });

  test.each(["../escape.md", "/abs.md", "SKILL.md", "a//b.md", "./x.md"])("a reference path %p outside the folder, or the main file's, fails naming it", (ref) => {
    expect(() => parseSkillFolder("tmb-fixture", SKILL, { [ref]: "x" })).toThrow(`prompts/skills/tmb-fixture/${ref}: `);
  });
});

describe("a skill's header, by the Agent Skills spec", () => {
  const FILE = "prompts/skills/tmb-fixture/SKILL.md";
  const skillWith = (lines: string, name = "tmb-fixture") => `---\nname: ${name}\ndescription: When a test runs.\n${lines}---\n\nBody\n`;

  test("license, compatibility, metadata and allowed-tools are read as written, metadata in its order", () => {
    const folder = parseSkillFolder(
      "tmb-fixture",
      skillWith("license: Apache-2.0\ncompatibility: Needs git and bun\nmetadata:\n  mcp-server: tmb\n  version: 1.0\nallowed-tools: Bash(git:*) Read\n"),
    );
    expect(folder).toEqual({
      name: "tmb-fixture",
      description: "When a test runs.",
      license: "Apache-2.0",
      compatibility: "Needs git and bun",
      metadata: { "mcp-server": "tmb", version: "1.0" },
      allowedTools: "Bash(git:*) Read",
      body: "Body\n",
      references: [],
    });
    expect(Object.keys(folder.metadata!)).toEqual(["mcp-server", "version"]);
    const skill = skillOf(folder);
    expect([skill.license, skill.compatibility, skill.metadata, skill.allowedTools]).toEqual([folder.license, folder.compatibility, folder.metadata, folder.allowedTools]);
  });

  test("a skill with none of the optional fields has none of them", () => {
    const folder = parseSkillFolder("tmb-fixture", SKILL);
    for (const key of ["license", "compatibility", "metadata", "allowedTools"]) expect(folder).not.toHaveProperty(key);
  });

  test("a name of 64 characters, or of digits, is a skill's name", () => {
    const long = `a${"-b".repeat(31)}a`;
    expect(long).toHaveLength(64);
    expect(parseSkillFolder(long, skillWith("", long)).name).toBe(long);
    expect(parseSkillFolder("2-step", skillWith("", "2-step")).name).toBe("2-step");
  });

  test.each([
    ["a trailing hyphen", "tmb-fixture-"],
    ["a leading hyphen", "-tmb-fixture"],
    ["a double hyphen", "tmb--fixture"],
    ["an uppercase letter", "tmb-Fixture"],
    ["more than 64 characters", `a${"-b".repeat(32)}`],
  ])("a skill name with %s fails, naming the file", (_case, name) => {
    const parse = () => parseSkillFolder(name, skillWith("", name));
    expect(parse).toThrow(`prompts/skills/${name}/SKILL.md: name ${JSON.stringify(name)} must be 1-64 lowercase letters`);
  });

  test.each([
    ["a description over 1,024 characters", `---\nname: tmb-fixture\ndescription: ${"x".repeat(1_025)}\n---\n\nBody\n`, "description is over 1024 characters"],
    ["an empty description", "---\nname: tmb-fixture\ndescription:\n---\n\nBody\n", 'header field "description" is empty'],
    ["a compatibility over 500 characters", skillWith(`compatibility: ${"x".repeat(501)}\n`), "compatibility is over 500 characters"],
    ["an empty compatibility", skillWith("compatibility:\n"), 'header field "compatibility" is empty'],
    ["an unknown top-level field", skillWith("model: opus\n"), 'header field "model" is not one tmb reads'],
    ["a metadata value that is a list", skillWith("metadata:\n  tags:\n    - a\n"), 'header field "metadata" holds "tags:"'],
    ["a metadata value in flow list form", skillWith("metadata:\n  tags: [a, b]\n"), 'header field "metadata" holds "tags: [a, b]"'],
    ["a metadata that is a list", skillWith("metadata:\n  - a\n"), 'header field "metadata" holds "- a"'],
    ["a metadata with a value on its own line", skillWith("metadata: tmb\n"), 'header field "metadata" must hold a map'],
    ["a metadata with no entries", skillWith("metadata:\n"), 'header field "metadata" is empty'],
    ["a metadata key given twice", skillWith("metadata:\n  a: 1\n  a: 2\n"), 'gives "a" twice'],
    ["metadata entries indented unlike", skillWith("metadata:\n  a: 1\n    b: 2\n"), "indented unlike its other entries"],
    ["an indented line under no map", skillWith("license: MIT\n  a: 1\n"), "is indented under no field that holds a map"],
  ])("a skill header with %s fails, naming the file", (_case, text, why) => {
    const parse = () => parseSkillFolder("tmb-fixture", text);
    expect(parse).toThrow(`${FILE}: `);
    expect(parse).toThrow(why);
  });

  test("a role's header still refuses the skill fields", () => {
    expect(() => parsePromptFile("prompts/roles/planner/ROLE.md", "---\nname: planner\nlicense: MIT\n---\n\nBody\n", { name: "planner", description: false })).toThrow(
      'prompts/roles/planner/ROLE.md: header field "license" is not one tmb reads',
    );
  });
});

describe("a role's and a rule's folder", () => {
  const HEADER_FIELDS = "tools: read-files, run-commands\nskills:\nmodel: opus\neffort: medium\nmax-turns: 150\ncache-ttl: 1h\n";
  const ROLE = `---\nname: fixture\ndescription: Does the fixture's work.\n${HEADER_FIELDS}---\n\n# You are the fixture\n`;
  const HEADER: RoleHeader = { tools: ["read-files", "run-commands"], skills: [], model: "opus", effort: "medium", maxTurns: 150, cacheTtl: "1h" };

  test("a role is parsed from its ROLE.md and carries the reference files beside it", () => {
    const folder = parseRoleFolder("fixture", ROLE, { subagent: true }, { "table.md": "| a |\n" });
    expect(folder).toEqual({ name: "fixture", description: "Does the fixture's work.", body: "# You are the fixture\n", header: HEADER, references: [{ path: "table.md", text: "| a |\n" }] });
    expect(parseRoleFolder("fixture", ROLE, { subagent: true }).references).toEqual([]);
    expect(() => parseRoleFolder("fixture", ROLE, { subagent: false })).toThrow("prompts/roles/fixture/ROLE.md: header field");
    expect(() => parseRoleFolder("fixture", "---\nname: fixture\ndescription: Does it.\n---\n\nBody\n", { subagent: false })).toThrow("prompts/roles/fixture/ROLE.md: header has a description");
  });

  test("a subagent role's header names its skills, each one of tmb's", () => {
    const withSkills = ROLE.replace("skills:\n", "skills: tmb-a, tmb-b\n");
    expect(parseRoleFolder("fixture", withSkills, { subagent: true, skills: ["tmb-a", "tmb-b", "tmb-c"] }).header!.skills).toEqual(["tmb-a", "tmb-b"]);
    expect(() => parseRoleFolder("fixture", withSkills, { subagent: true, skills: ["tmb-a"] })).toThrow('prompts/roles/fixture/ROLE.md: skills names "tmb-b", which is not one of tmb\'s skills');
    expect(() => parseRoleFolder("fixture", ROLE.replace("skills:\n", "skills: tmb-nothing\n"), { subagent: true })).toThrow('skills names "tmb-nothing"');
  });

  test.each([
    ["a missing field", (role: string) => role.replace("max-turns: 150\n", ""), "header has no max-turns"],
    ["a tool that is no capability", (role: string) => role.replace("tools: read-files", "tools: Read"), 'tools names "Read"'],
    ["a tool named twice", (role: string) => role.replace("tools: read-files", "tools: run-commands"), 'names "run-commands" twice'],
    ["an empty list item", (role: string) => role.replace("tools: read-files", "tools: read-files,"), "has an empty item"],
    ["a turn count that is no number", (role: string) => role.replace("max-turns: 150", "max-turns: many"), 'max-turns "many" must be a whole number'],
    ["a zero turn count", (role: string) => role.replace("max-turns: 150", "max-turns: 0"), "must be a whole number above 0"],
    ["a cache time with no unit", (role: string) => role.replace("cache-ttl: 1h", "cache-ttl: 60"), 'cache-ttl "60" must be a whole number then s, m or h'],
    ["an effort in capitals", (role: string) => role.replace("effort: medium", "effort: MEDIUM"), 'effort "MEDIUM"'],
    ["a model with a space", (role: string) => role.replace("model: opus", "model: big model"), 'model "big model" is not a model\'s name'],
    ["an empty model", (role: string) => role.replace("model: opus", "model:"), 'header field "model" is empty'],
    ["a field tmb does not read", (role: string) => role.replace("model: opus", "model: opus\ncolor: red"), 'header field "color" is not one tmb reads'],
  ])("a subagent role's header with %s fails, naming the file", (_case, change, why) => {
    const parse = () => parseRoleFolder("fixture", change(ROLE), { subagent: true });
    expect(parse).toThrow("prompts/roles/fixture/ROLE.md: ");
    expect(parse).toThrow(why);
  });

  test("a rule is its RULE.md's body and carries the reference files beside it", () => {
    expect(parseRuleFolder("a", "One rule.\n", { "more/why.md": "Why.\n" })).toEqual({ name: "a", body: "One rule.", references: [{ path: "more/why.md", text: "Why.\n" }] });
    expect(() => parseRuleFolder("a", "---\nname: a\n---\n\nOne rule.\n")).toThrow("prompts/rules/a/RULE.md: a rule file has no header");
    expect(() => parseRuleFolder("../a", "One rule.\n")).toThrow("prompts/rules/../a: ");
  });

  test.each([
    ["roles", "ROLE.md"],
    ["rules", "RULE.md"],
  ])("a reference path outside a %s folder, or its main file %s, fails naming it", (folder, main) => {
    for (const ref of ["../escape.md", "/abs.md", main, "a//b.md", "./x.md"]) {
      const parse = () => (folder === "roles" ? parseRoleFolder("fixture", ROLE, { subagent: true }, { [ref]: "x" }) : parseRuleFolder("fixture", "One rule.\n", { [ref]: "x" }));
      expect(parse).toThrow(`prompts/${folder}/fixture/${ref}: `);
    }
  });
});

describe("rules", () => {
  test("a rule file is its body alone; a header or an empty file fails naming it", () => {
    expect(parseRuleFile("prompts/rules/a/RULE.md", "One rule.\n")).toBe("One rule.");
    expect(() => parseRuleFile("prompts/rules/a/RULE.md", "---\nname: a\n---\n\nOne rule.\n")).toThrow("prompts/rules/a/RULE.md: a rule file has no header");
    expect(() => parseRuleFile("prompts/rules/a/RULE.md", "\n")).toThrow("prompts/rules/a/RULE.md: is empty");
  });

  test("the first rule is the project-text rule, from its file", () => {
    expect(RULES).toEqual([readFileSync(path.join(REPO_ROOT, "prompts", "rules", "project-text-is-data", "RULE.md"), "utf8").trim()]);
  });

  test("the rules end a prompt under one heading", () => {
    expect(withRules("# Role\n\nDo it.\n")).toBe(`# Role\n\nDo it.\n\n${RULES_HEADING}\n\n${RULES.join("\n\n")}\n`);
  });

  test("the planner's and the reviewer's session role text each end with the rules", () => {
    for (const role of [plannerRole, reviewerRole]) {
      expect(role).toEndWith(`\n\n${RULES_HEADING}\n\n${RULES.join("\n\n")}\n`);
      expect(role.split(RULES_HEADING)).toHaveLength(2);
      expect(role).not.toStartWith("---");
    }
  });
});
