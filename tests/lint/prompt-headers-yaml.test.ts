// tmb's loader (src/engine/team/prompt-headers.ts) reads a header line as plain text, and a host reads it as
// YAML, where a colon and a space inside an unquoted value is an error: such a host drops the skill or its
// description. So each shipped skill's and role's name and description must read the same in both.
import { YAML } from "bun";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PLANNER_FILE, REVIEWER_FILE, SKILL_FILES, WORKER_FILE } from "../../src/engine/team/prompt-files.ts";
import { mainFileOf, NAMING_FIELDS, parseSkillFolder } from "../../src/engine/team/prompt-headers.ts";

setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");

/** What tmb's loader read; the planner's header has no description. */
type Naming = { name: string; description?: string };

/** The YAML value of `text`, or the parser's refusal. */
function strictYaml(text: string): { value: Record<string, unknown> } | { refusal: string } {
  try {
    return { value: YAML.parse(text) as Record<string, unknown> };
  } catch (error) {
    return { refusal: error instanceof Error ? error.message : String(error) };
  }
}

/** Each field of the file's header that strict YAML refuses or reads unlike `loaded`, said with the file and the field. */
function headerMismatches(file: string, text: string, loaded: Naming): string[] {
  const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text)![1]!;
  const whole = strictYaml(header);
  if ("value" in whole) {
    return NAMING_FIELDS.filter((field) => whole.value[field] !== loaded[field]).map(
      (field) => `${file}: ${field} is ${JSON.stringify(whole.value[field])} in strict YAML and ${JSON.stringify(loaded[field])} in tmb's loader`,
    );
  }
  // A refusal is of the whole header, so each field's line is parsed alone to find the one at fault.
  const refused = NAMING_FIELDS.flatMap((field) => {
    const line = header.split(/\r?\n/).find((one) => one.startsWith(`${field}:`));
    const alone = line === undefined ? undefined : strictYaml(line);
    return alone !== undefined && "refusal" in alone ? [`${file}: strict YAML refuses ${field}: ${alone.refusal}`] : [];
  });
  return refused.length > 0 ? refused : [`${file}: strict YAML refuses the header: ${whole.refusal}`];
}

describe("each shipped header reads the same in tmb's loader and in strict YAML", () => {
  const shipped = [
    ...SKILL_FILES.map((skill) => ({ file: mainFileOf("skills", skill.name), loaded: skill as Naming })),
    ...[PLANNER_FILE, WORKER_FILE, REVIEWER_FILE].map((role) => ({ file: mainFileOf("roles", role.name), loaded: role as Naming })),
  ];

  for (const { file, loaded } of shipped) {
    test(file, () => {
      expect(headerMismatches(file, readFileSync(path.join(ROOT, file), "utf8"), loaded)).toEqual([]);
    });
  }
});

describe("a header the two read apart is named with its file and field", () => {
  const mismatchesOf = (description: string): string[] => {
    const text = `---\nname: tmb-a\ndescription: ${description}\nmetadata:\n  mcp-server: tmb\n---\n\n# Body\n`;
    return headerMismatches("tmb-a/SKILL.md", text, parseSkillFolder("tmb-a", text));
  };

  test("a colon and a space, which strict YAML refuses", () => {
    const found = mismatchesOf("Does a thing: when asked.");
    expect(found).toHaveLength(1);
    expect(found[0]).toStartWith("tmb-a/SKILL.md: strict YAML refuses description: ");
  });

  test("quotes and a comment, which the loader keeps as text", () => {
    expect(mismatchesOf('"Does a thing."')).toEqual([`tmb-a/SKILL.md: description is "Does a thing." in strict YAML and ${JSON.stringify('"Does a thing."')} in tmb's loader`]);
    expect(mismatchesOf("Does a thing. # when asked")).toEqual(['tmb-a/SKILL.md: description is "Does a thing." in strict YAML and "Does a thing. # when asked" in tmb\'s loader']);
  });

  test("a plain description is no mismatch", () => {
    expect(mismatchesOf('Does a thing. Use when the user says "do it", as in a:b.')).toEqual([]);
  });
});
