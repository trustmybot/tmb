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
import programming from "../../../prompts/skills/tmb-programming/SKILL.md" with { type: "text" };
import recovery from "../../../prompts/skills/tmb-recovery/SKILL.md" with { type: "text" };
import truest from "../../../prompts/skills/tmb-truest/SKILL.md" with { type: "text" };

/** What a role may do, in host-neutral terms; each adapter maps these onto its host's tools. Every role also gets tmb's own tools. */
export const CAPABILITIES = ["read-files", "edit-files", "run-commands"] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** A role's or a skill's file: the header's name and description, and the body after the header. */
export type PromptFile = { readonly name: string; readonly description?: string; readonly body: string };

/**
 * A subagent role's header beyond its name and description, in host-neutral words: what it may do, the
 * skills it starts with, the model and effort it runs on unless the project sets its own, the most turns
 * it takes, and how long the host keeps its prompt cached. Each host adapter writes what its host reads.
 */
export type RoleHeader = {
  readonly tools: readonly Capability[];
  readonly skills: readonly string[];
  readonly model: string;
  readonly effort: string;
  readonly maxTurns: number;
  readonly cacheTtl: string;
};

/** A file beside a prompt folder's main file, by its path inside the folder. */
export type ReferenceFile = { readonly path: string; readonly text: string };

/** A role's folder: its ROLE.md, parsed, and the reference files beside it. A subagent role's has its header; the planner's has none. */
export type RoleFile = PromptFile & { readonly header?: RoleHeader; readonly references: readonly ReferenceFile[] };

/**
 * A skill's optional header fields, from the Agent Skills spec (https://agentskills.io/specification):
 * its license, what it needs from the environment, string metadata such as the MCP server it calls, and
 * the tools it may use, as one space-separated string. Each is kept as written, for the host's SKILL.md.
 */
export type SkillHeader = {
  readonly license?: string;
  readonly compatibility?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly allowedTools?: string;
};

export type SkillFile = PromptFile & SkillHeader & { readonly description: string; readonly references: readonly ReferenceFile[] };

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
/** A skill's name, by the Agent Skills spec: lowercase letters and digits in runs joined by single hyphens, at most 64 characters. */
const SKILL_NAME = { pattern: /^[a-z0-9]+(?:-[a-z0-9]+)*$/, max: 64, rule: "1-64 lowercase letters, digits and single hyphens, with no hyphen first or last" };
/** The longest `compatibility` a skill's header may hold, by the Agent Skills spec. */
const COMPATIBILITY_MAX = 500;
const HEADER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n(?:\r?\n)?/;
const FIELD = /^([a-z][a-z-]*):(?: (.*))?$/;
/** A line of a map field: indented by spaces, then `key: value`. */
const MAP_ENTRY = /^( +)([A-Za-z0-9][A-Za-z0-9_.-]*):(?: (.*))?$/;
/** How a YAML value that is not a plain string starts: a flow list or map, a block scalar, an anchor, alias or tag. */
const NOT_PLAIN = /^[[{|>&*!]/;
/** The header fields every role's and skill's file reads. */
const NAMING_FIELDS = ["name", "description"] as const;
/** The header fields a skill's file reads: the Agent Skills spec's, in its order. */
const SKILL_FIELDS = [...NAMING_FIELDS, "license", "compatibility", "metadata", "allowed-tools"] as const;
/** The skill header fields whose value is a map of string keys to string values, one `key: value` per indented line. */
const SKILL_MAP_FIELDS = ["metadata"] as const;
/** The header fields a subagent role's file adds, each required. */
export const ROLE_HEADER_FIELDS = ["tools", "skills", "model", "effort", "max-turns", "cache-ttl"] as const;
/** The header fields whose value is a comma-separated list, which may be empty. */
const LIST_FIELDS: ReadonlySet<string> = new Set(["tools", "skills"]);
/** A model's or an effort's name, as a host names it: kept as written, checked for shape only. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:\[\]-]*$/;
const EFFORT_NAME = /^[a-z][a-z-]*$/;
/** How long a prompt stays cached: a whole number of seconds, minutes or hours. */
const DURATION = /^[1-9][0-9]*[smh]$/;

type Fail = (why: string) => never;

/**
 * A header's fields and the body after it, from a file whose header may hold only `allowed`. A field in
 * `maps` holds a map instead of a value: no value on its own line, then one `key: value` line per entry,
 * each indented alike, each value a plain string. Throws naming the file.
 */
function readHeader(
  file: string,
  text: string,
  allowed: readonly string[],
  maps: readonly string[] = [],
): { fields: Map<string, string>; maps: Map<string, Map<string, string>>; body: string; fail: Fail } {
  const fail: Fail = (why) => {
    throw new Error(`${file}: ${why}`);
  };
  const header = HEADER.exec(text);
  if (header === null) return fail("has no header: it must start with a `---` line, its fields, then another `---` line");
  const fields = new Map<string, string>();
  const mapFields = new Map<string, Map<string, string>>();
  // The map field the indented lines under it fill, and the indent its first entry set.
  let open: { key: string; entries: Map<string, string>; indent?: string } | undefined;
  for (const line of header[1]!.split(/\r?\n/)) {
    if (/^\s/.test(line)) {
      if (open === undefined) return fail(`header line ${JSON.stringify(line)} is indented under no field that holds a map (${maps.join(", ") || "none here"})`);
      const entry = MAP_ENTRY.exec(line);
      const value = (entry?.[3] ?? "").trim();
      if (entry === null || value === "" || NOT_PLAIN.test(value)) {
        return fail(`header field ${JSON.stringify(open.key)} holds ${JSON.stringify(line.trim())}, which is not \`key: value\` with a plain string value`);
      }
      open.indent ??= entry[1]!;
      if (entry[1] !== open.indent) return fail(`header field ${JSON.stringify(open.key)} holds ${JSON.stringify(line.trim())}, indented unlike its other entries`);
      if (open.entries.has(entry[2]!)) return fail(`header field ${JSON.stringify(open.key)} gives ${JSON.stringify(entry[2])} twice`);
      open.entries.set(entry[2]!, value);
      continue;
    }
    if (open !== undefined && open.entries.size === 0) return fail(`header field ${JSON.stringify(open.key)} is empty`);
    open = undefined;
    const field = FIELD.exec(line);
    if (field === null) return fail(`header line ${JSON.stringify(line)} is not \`name: value\``);
    const key = field[1]!;
    const value = (field[2] ?? "").trim();
    if (!allowed.includes(key)) return fail(`header field ${JSON.stringify(key)} is not one tmb reads (${allowed.join(", ")})`);
    if (fields.has(key) || mapFields.has(key)) return fail(`header field ${JSON.stringify(key)} is given twice`);
    if (maps.includes(key)) {
      if (value !== "") return fail(`header field ${JSON.stringify(key)} must hold a map: indented \`key: value\` lines under it, with nothing after the colon`);
      open = { key, entries: new Map() };
      mapFields.set(key, open.entries);
      continue;
    }
    if (value === "" && !LIST_FIELDS.has(key)) return fail(`header field ${JSON.stringify(key)} is empty`);
    fields.set(key, value);
  }
  if (open !== undefined && open.entries.size === 0) return fail(`header field ${JSON.stringify(open.key)} is empty`);
  return { fields, maps: mapFields, body: text.slice(header[0].length), fail };
}

/** The name and description from a header's fields, and the body, checked. */
function namingOf(
  fields: Map<string, string>,
  body: string,
  fail: Fail,
  expected: { name: string; description: boolean },
  nameRule: { pattern: RegExp; max?: number; rule: string } = { pattern: NAME, rule: "lowercase letters, digits and hyphens" },
): PromptFile {
  const name = fields.get("name");
  if (name === undefined) return fail("header has no name");
  if (!nameRule.pattern.test(name) || name.length > (nameRule.max ?? Infinity)) return fail(`name ${JSON.stringify(name)} must be ${nameRule.rule}`);
  if (name !== expected.name) return fail(`name ${JSON.stringify(name)} is not the file's own name ${JSON.stringify(expected.name)}`);
  const description = fields.get("description");
  if (expected.description && description === undefined) return fail("header has no description");
  if (!expected.description && description !== undefined) return fail("header has a description, which this file does not take");
  if (description !== undefined && description.length > DESCRIPTION_MAX) return fail(`description is over ${DESCRIPTION_MAX} characters`);
  if (body.trim() === "") return fail("has no body after its header");
  return description === undefined ? { name, body } : { name, description, body };
}

/**
 * Parses a role's or a skill's file: a header of `name` and, when `description` is wanted, `description`,
 * one per line between `---` lines, then the body. `name` must be the file's own name. Throws naming the
 * file when the header is missing or malformed.
 */
export function parsePromptFile(file: string, text: string, expected: { name: string; description: boolean }): PromptFile {
  const { fields, body, fail } = readHeader(file, text, NAMING_FIELDS);
  return namingOf(fields, body, fail, expected);
}

/** A list field's items: comma-separated, each trimmed; none when the field is empty. Throws on an empty item or one given twice. */
function listOf(key: string, value: string, fail: Fail): string[] {
  if (value === "") return [];
  const items = value.split(",").map((item) => item.trim());
  if (items.some((item) => item === "")) return fail(`header field ${JSON.stringify(key)} has an empty item: list them separated by commas`);
  const twice = items.find((item, at) => items.indexOf(item) !== at);
  if (twice !== undefined) return fail(`header field ${JSON.stringify(key)} names ${JSON.stringify(twice)} twice`);
  return items;
}

/** A subagent role's header beyond its name and description, checked; `skills` are the skills a role may name. */
function roleHeaderOf(fields: Map<string, string>, fail: Fail, skills: readonly string[]): RoleHeader {
  const missing = ROLE_HEADER_FIELDS.filter((key) => !fields.has(key));
  if (missing.length > 0) return fail(`header has no ${missing.join(", ")}: a subagent role's header holds ${ROLE_HEADER_FIELDS.join(", ")}`);
  const tools = listOf("tools", fields.get("tools")!, fail);
  const unknownTool = tools.find((tool) => !(CAPABILITIES as readonly string[]).includes(tool));
  if (unknownTool !== undefined) return fail(`tools names ${JSON.stringify(unknownTool)}, which is not one of ${CAPABILITIES.join(", ")}`);
  const named = listOf("skills", fields.get("skills")!, fail);
  const unknownSkill = named.find((skill) => !skills.includes(skill));
  if (unknownSkill !== undefined) return fail(`skills names ${JSON.stringify(unknownSkill)}, which is not one of tmb's skills (${skills.join(", ")})`);
  const model = fields.get("model")!;
  if (!MODEL_NAME.test(model)) return fail(`model ${JSON.stringify(model)} is not a model's name`);
  const effort = fields.get("effort")!;
  if (!EFFORT_NAME.test(effort)) return fail(`effort ${JSON.stringify(effort)} must be lowercase letters and hyphens`);
  const turns = fields.get("max-turns")!;
  if (!/^[1-9][0-9]*$/.test(turns)) return fail(`max-turns ${JSON.stringify(turns)} must be a whole number above 0`);
  const cacheTtl = fields.get("cache-ttl")!;
  if (!DURATION.test(cacheTtl)) return fail(`cache-ttl ${JSON.stringify(cacheTtl)} must be a whole number then s, m or h, such as 5m or 1h`);
  return { tools: tools as Capability[], skills: named, model, effort, maxTurns: Number(turns), cacheTtl };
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

/**
 * A role from its folder: ROLE.md, parsed, and the reference files beside it. A subagent role's header has
 * a description and the role header's fields, its skills among `skills` (tmb's own unless given); the
 * planner's has its name alone, since it runs as the host's main session, which the Human starts.
 */
export function parseRoleFolder(
  name: string,
  main: string,
  options: { subagent: boolean; skills?: readonly string[] },
  references: Readonly<Record<string, string>> = {},
): RoleFile {
  const file = mainFileOf("roles", name);
  const { fields, body, fail } = readHeader(file, main, options.subagent ? [...NAMING_FIELDS, ...ROLE_HEADER_FIELDS] : NAMING_FIELDS);
  const naming = namingOf(fields, body, fail, { name, description: options.subagent });
  const header = options.subagent ? { header: roleHeaderOf(fields, fail, options.skills ?? SKILL_SOURCES.map((source) => source.name)) } : {};
  return { ...naming, ...header, references: referencesOf("roles", name, references) };
}

/**
 * A skill from its folder: the main file, parsed, and the reference files beside it, by their paths inside
 * the folder. The header follows the Agent Skills spec (https://agentskills.io/specification): `name` and
 * `description`, then optionally `license`, `compatibility`, `metadata` and `allowed-tools`.
 */
export function parseSkillFolder(name: string, main: string, references: Readonly<Record<string, string>> = {}): SkillFile {
  const { fields, maps, body, fail } = readHeader(mainFileOf("skills", name), main, SKILL_FIELDS, SKILL_MAP_FIELDS);
  const naming = namingOf(fields, body, fail, { name, description: true }, SKILL_NAME);
  const compatibility = fields.get("compatibility");
  if (compatibility !== undefined && compatibility.length > COMPATIBILITY_MAX) return fail(`compatibility is over ${COMPATIBILITY_MAX} characters`);
  const license = fields.get("license");
  const metadata = maps.get("metadata");
  const allowedTools = fields.get("allowed-tools");
  return {
    name: naming.name,
    description: naming.description!,
    ...(license === undefined ? {} : { license }),
    ...(compatibility === undefined ? {} : { compatibility }),
    ...(metadata === undefined ? {} : { metadata: Object.fromEntries(metadata) }),
    ...(allowedTools === undefined ? {} : { allowedTools }),
    body: naming.body,
    references: referencesOf("skills", name, references),
  };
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
  { name: "tmb-programming", main: programming, references: {} },
];

/** The rule bodies, in file order. */
export const RULES: readonly string[] = RULE_SOURCES.map((source) => parseRuleFolder(source.name, source.main, source.references).body);

/** The prompt with every rule appended under its heading: how every role gets the rules at its start. */
export function withRules(prompt: string): string {
  return `${prompt.trimEnd()}\n\n${rulesSection(RULES)}`;
}

const roleOf = (source: FolderSource, subagent: boolean) => parseRoleFolder(source.name, source.main, { subagent }, source.references);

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
