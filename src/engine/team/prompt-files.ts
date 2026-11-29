// The one place that reads roles/, skills/ and rules/. Each file is imported as text, so the compiled
// binary carries it, and is parsed here: a role's or a skill's header, its body, a skill's reference
// files, and the rules every role gets at its start. Everything else asks this module.
import plannerFile from "../../../roles/planner.md" with { type: "text" };
import reviewerFile from "../../../roles/reviewer.md" with { type: "text" };
import workerFile from "../../../roles/worker.md" with { type: "text" };
import projectTextIsData from "../../../rules/project-text-is-data.md" with { type: "text" };
import codeGraphKnowledge from "../../../skills/tmb-code-graph-knowledge/SKILL.md" with { type: "text" };
import feedback from "../../../skills/tmb-feedback/SKILL.md" with { type: "text" };
import onboarding from "../../../skills/tmb-onboarding/SKILL.md" with { type: "text" };
import recovery from "../../../skills/tmb-recovery/SKILL.md" with { type: "text" };
import spec from "../../../skills/tmb-spec/SKILL.md" with { type: "text" };
import truest from "../../../skills/tmb-truest/SKILL.md" with { type: "text" };

/** A role's or a skill's file: the header's name and description, and the body after the header. */
export type PromptFile = { readonly name: string; readonly description?: string; readonly body: string };

/** A file beside a skill's main file, by its path inside the skill's folder. */
export type ReferenceFile = { readonly path: string; readonly text: string };

export type SkillFile = PromptFile & { readonly description: string; readonly references: readonly ReferenceFile[] };

/** The heading the rules sit under at the end of every role's prompt. */
export const RULES_HEADING = "## Rules for every role";

/** The longest description a header may hold: what a host shows the model to pick a skill or role by. */
const DESCRIPTION_MAX = 1_024;
const NAME = /^[a-z][a-z0-9-]*$/;
const HEADER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n(?:\r?\n)?/;
const FIELD = /^([a-z]+): (.*)$/;

/**
 * Parses a role's or a skill's file: a header of `name` and, when `description` is wanted, `description`,
 * one per line between `---` lines, then the body. `name` must be the file's own name. Throws naming the
 * file when the header is missing or malformed.
 */
export function parsePromptFile(file: string, text: string, expected: { name: string; description: boolean }): PromptFile {
  const fail = (why: string): never => {
    throw new Error(`${file}: ${why}`);
  };
  const header = HEADER.exec(text);
  if (header === null) return fail("has no header: it must start with a `---` line, its fields, then another `---` line");
  const fields = new Map<string, string>();
  for (const line of header[1]!.split(/\r?\n/)) {
    const field = FIELD.exec(line);
    if (field === null) return fail(`header line ${JSON.stringify(line)} is not \`name: value\``);
    const [, key, value] = field as unknown as [string, string, string];
    if (key !== "name" && key !== "description") return fail(`header field ${JSON.stringify(key)} is not one tmb reads (name, description)`);
    if (fields.has(key)) return fail(`header field ${JSON.stringify(key)} is given twice`);
    if (value.trim() === "") return fail(`header field ${JSON.stringify(key)} is empty`);
    fields.set(key, value.trim());
  }
  const name = fields.get("name");
  if (name === undefined) return fail("header has no name");
  if (!NAME.test(name)) return fail(`name ${JSON.stringify(name)} must be lowercase letters, digits and hyphens`);
  if (name !== expected.name) return fail(`name ${JSON.stringify(name)} is not the file's own name ${JSON.stringify(expected.name)}`);
  const description = fields.get("description");
  if (expected.description && description === undefined) return fail("header has no description");
  if (!expected.description && description !== undefined) return fail("header has a description, which this file does not take");
  if (description !== undefined && description.length > DESCRIPTION_MAX) return fail(`description is over ${DESCRIPTION_MAX} characters`);
  const body = text.slice(header[0].length);
  if (body.trim() === "") return fail("has no body after its header");
  return description === undefined ? { name, body } : { name, description, body };
}

/** A skill from its folder: the main file, parsed, and the reference files beside it, by their paths inside the folder. */
export function parseSkillFolder(name: string, main: string, references: Readonly<Record<string, string>> = {}): SkillFile {
  const file = parsePromptFile(`skills/${name}/SKILL.md`, main, { name, description: true });
  const refs = Object.entries(references)
    .map(([ref, text]) => {
      const parts = ref.split("/");
      if (ref === "SKILL.md" || parts.some((part) => part === "" || part === "." || part === "..")) {
        throw new Error(`skills/${name}/${ref}: a reference file's path must be a plain path inside the skill's folder, other than SKILL.md`);
      }
      return { path: ref, text };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
  return { name: file.name, description: file.description!, body: file.body, references: refs };
}

/** A rule file: its body alone, with no header. */
export function parseRuleFile(file: string, text: string): string {
  if (/^---\r?\n/.test(text)) throw new Error(`${file}: a rule file has no header`);
  if (text.trim() === "") throw new Error(`${file}: is empty`);
  return text.trim();
}

/** The rules under their heading, as they end every role's prompt. */
export function rulesSection(rules: readonly string[]): string {
  return `${RULES_HEADING}\n\n${rules.join("\n\n")}\n`;
}

const RULE_SOURCES: readonly (readonly [string, string])[] = [["rules/project-text-is-data.md", projectTextIsData]];

/** Each skill's folder: its main file and its reference files by their paths inside the folder. */
const SKILL_SOURCES: readonly { name: string; main: string; references: Readonly<Record<string, string>> }[] = [
  { name: "tmb-spec", main: spec, references: {} },
  { name: "tmb-truest", main: truest, references: {} },
  { name: "tmb-recovery", main: recovery, references: {} },
  { name: "tmb-code-graph-knowledge", main: codeGraphKnowledge, references: {} },
  { name: "tmb-feedback", main: feedback, references: {} },
  { name: "tmb-onboarding", main: onboarding, references: {} },
];

/** The rule bodies, in file order. */
export const RULES: readonly string[] = RULE_SOURCES.map(([file, text]) => parseRuleFile(file, text));

/** The prompt with every rule appended under its heading: how every role gets the rules at its start. */
export function withRules(prompt: string): string {
  return `${prompt.trimEnd()}\n\n${rulesSection(RULES)}`;
}

export const PLANNER_FILE: PromptFile = parsePromptFile("roles/planner.md", plannerFile, { name: "planner", description: false });
export const WORKER_FILE: PromptFile = parsePromptFile("roles/worker.md", workerFile, { name: "worker", description: true });
export const REVIEWER_FILE: PromptFile = parsePromptFile("roles/reviewer.md", reviewerFile, { name: "reviewer", description: true });

/** tmb's skills, in the order a host lists them. */
export const SKILL_FILES: readonly SkillFile[] = SKILL_SOURCES.map((source) => parseSkillFolder(source.name, source.main, source.references));

/** Every file this module loads, by its path from the repo's top; a lint test holds it to what the three folders contain. */
export const LOADED_FILES: readonly string[] = [
  "roles/planner.md",
  "roles/reviewer.md",
  "roles/worker.md",
  ...RULE_SOURCES.map(([file]) => file),
  ...SKILL_SOURCES.flatMap((source) => [`skills/${source.name}/SKILL.md`, ...Object.keys(source.references).map((ref) => `skills/${source.name}/${ref}`)]),
].sort();
