// The one place that reads prompts/roles/, prompts/skills/ and prompts/rules/. Each prompt is a folder
// named for it, holding its main file (prompts/roles/<name>/ROLE.md, prompts/skills/<name>/SKILL.md,
// prompts/rules/<name>/RULE.md) and any reference files beside it. Each file is imported as text, so the
// compiled binary carries it, and is parsed here: a role's or a skill's header, its body, its folder's
// reference files, and the rules every role gets at its start. Everything else asks this module.
import plannerFile from "../../../prompts/roles/planner/ROLE.md" with { type: "text" };
import reviewerFile from "../../../prompts/roles/reviewer/ROLE.md" with { type: "text" };
import workerFile from "../../../prompts/roles/worker/ROLE.md" with { type: "text" };
import projectTextIsData from "../../../prompts/rules/project-text-is-data/RULE.md" with { type: "text" };
import codeGraphKnowledge from "../../../prompts/skills/tmb-code-graph-knowledge/SKILL.md" with { type: "text" };
import docs from "../../../prompts/skills/tmb-docs/SKILL.md" with { type: "text" };
import feedback from "../../../prompts/skills/tmb-feedback/SKILL.md" with { type: "text" };
import onboarding from "../../../prompts/skills/tmb-onboarding/SKILL.md" with { type: "text" };
import planning from "../../../prompts/skills/tmb-planning/SKILL.md" with { type: "text" };
import recovery from "../../../prompts/skills/tmb-recovery/SKILL.md" with { type: "text" };
import truest from "../../../prompts/skills/tmb-truest/SKILL.md" with { type: "text" };

/** A role's or a skill's file: the header's name and description, and the body after the header. */
export type PromptFile = { readonly name: string; readonly description?: string; readonly body: string };

/** A file beside a prompt folder's main file, by its path inside the folder. */
export type ReferenceFile = { readonly path: string; readonly text: string };

/** A role's folder: its ROLE.md, parsed, and the reference files beside it. */
export type RoleFile = PromptFile & { readonly references: readonly ReferenceFile[] };

export type SkillFile = PromptFile & { readonly description: string; readonly references: readonly ReferenceFile[] };

/** A rule's folder: its RULE.md's body and the reference files beside it. */
export type RuleFile = { readonly name: string; readonly body: string; readonly references: readonly ReferenceFile[] };

/** Each prompt folder's main file, by the folder it sits in. */
const MAIN_FILE = { roles: "ROLE.md", skills: "SKILL.md", rules: "RULE.md" } as const;
type PromptFolder = keyof typeof MAIN_FILE;

/** A prompt's folder, by its path from the repo's top: the three folders sit under prompts/. */
const folderOf = (folder: PromptFolder, name: string) => `prompts/${folder}/${name}`;

/** A prompt folder's main file, by its path from the repo's top. */
const mainFileOf = (folder: PromptFolder, name: string) => `${folderOf(folder, name)}/${MAIN_FILE[folder]}`;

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

/** The reference files of a prompt's folder, sorted by path; throws naming a path that is not a plain path inside the folder, or is its main file. */
function referencesOf(folder: PromptFolder, name: string, references: Readonly<Record<string, string>>): ReferenceFile[] {
  return Object.entries(references)
    .map(([ref, text]) => {
      const parts = ref.split("/");
      if (ref === MAIN_FILE[folder] || parts.some((part) => part === "" || part === "." || part === "..")) {
        throw new Error(`${folderOf(folder, name)}/${ref}: a reference file's path must be a plain path inside the folder, other than ${MAIN_FILE[folder]}`);
      }
      return { path: ref, text };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** A role from its folder: ROLE.md, parsed (a subagent role's header has a description, the planner's does not), and the reference files beside it. */
export function parseRoleFolder(name: string, main: string, options: { description: boolean }, references: Readonly<Record<string, string>> = {}): RoleFile {
  const file = parsePromptFile(mainFileOf("roles", name), main, { name, description: options.description });
  return { ...file, references: referencesOf("roles", name, references) };
}

/** A skill from its folder: the main file, parsed, and the reference files beside it, by their paths inside the folder. */
export function parseSkillFolder(name: string, main: string, references: Readonly<Record<string, string>> = {}): SkillFile {
  const file = parsePromptFile(mainFileOf("skills", name), main, { name, description: true });
  return { name: file.name, description: file.description!, body: file.body, references: referencesOf("skills", name, references) };
}

/** A rule file: its body alone, with no header. */
export function parseRuleFile(file: string, text: string): string {
  if (/^---\r?\n/.test(text)) throw new Error(`${file}: a rule file has no header`);
  if (text.trim() === "") throw new Error(`${file}: is empty`);
  return text.trim();
}

/** A rule from its folder: RULE.md's body, and the reference files beside it. */
export function parseRuleFolder(name: string, main: string, references: Readonly<Record<string, string>> = {}): RuleFile {
  if (!NAME.test(name)) throw new Error(`${folderOf("rules", name)}: a rule's folder name must be lowercase letters, digits and hyphens`);
  return { name, body: parseRuleFile(mainFileOf("rules", name), main), references: referencesOf("rules", name, references) };
}

/** The rules under their heading, as they end every role's prompt. */
export function rulesSection(rules: readonly string[]): string {
  return `${RULES_HEADING}\n\n${rules.join("\n\n")}\n`;
}

/** A prompt's folder as imported: its name, its main file's text and its reference files by their paths inside the folder. */
type FolderSource = { readonly name: string; readonly main: string; readonly references: Readonly<Record<string, string>> };

/** Each role's folder. */
const ROLE_SOURCES = {
  planner: { name: "planner", main: plannerFile, references: {} },
  worker: { name: "worker", main: workerFile, references: {} },
  reviewer: { name: "reviewer", main: reviewerFile, references: {} },
} as const satisfies Record<string, FolderSource>;

/** Each rule's folder, in the order the rules end a role's prompt. */
const RULE_SOURCES: readonly FolderSource[] = [{ name: "project-text-is-data", main: projectTextIsData, references: {} }];

/** Each skill's folder. */
const SKILL_SOURCES: readonly FolderSource[] = [
  { name: "tmb-planning", main: planning, references: {} },
  { name: "tmb-docs", main: docs, references: {} },
  { name: "tmb-truest", main: truest, references: {} },
  { name: "tmb-recovery", main: recovery, references: {} },
  { name: "tmb-code-graph-knowledge", main: codeGraphKnowledge, references: {} },
  { name: "tmb-feedback", main: feedback, references: {} },
  { name: "tmb-onboarding", main: onboarding, references: {} },
];

/** The rule bodies, in file order. */
export const RULES: readonly string[] = RULE_SOURCES.map((source) => parseRuleFolder(source.name, source.main, source.references).body);

/** The prompt with every rule appended under its heading: how every role gets the rules at its start. */
export function withRules(prompt: string): string {
  return `${prompt.trimEnd()}\n\n${rulesSection(RULES)}`;
}

const roleOf = (source: FolderSource, description: boolean) => parseRoleFolder(source.name, source.main, { description }, source.references);

export const PLANNER_FILE: RoleFile = roleOf(ROLE_SOURCES.planner, false);
export const WORKER_FILE: RoleFile = roleOf(ROLE_SOURCES.worker, true);
export const REVIEWER_FILE: RoleFile = roleOf(ROLE_SOURCES.reviewer, true);

/** tmb's skills, in the order a host lists them. */
export const SKILL_FILES: readonly SkillFile[] = SKILL_SOURCES.map((source) => parseSkillFolder(source.name, source.main, source.references));

/** Every file this module loads, by its path from the repo's top; a lint test holds it to what the three folders contain. */
const filesOf = (folder: PromptFolder, sources: readonly FolderSource[]) =>
  sources.flatMap((source) => [mainFileOf(folder, source.name), ...Object.keys(source.references).map((ref) => `${folderOf(folder, source.name)}/${ref}`)]);

export const LOADED_FILES: readonly string[] = [
  ...filesOf("roles", Object.values(ROLE_SOURCES)),
  ...filesOf("rules", RULE_SOURCES),
  ...filesOf("skills", SKILL_SOURCES),
].sort();
