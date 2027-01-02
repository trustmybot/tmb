// The subagent roles, written once in host-neutral form; each host adapter writes them in
// its host's own format.
import path from "node:path";
import { type Permission, effectivePermissions } from "../gates/index.ts";
import { namingProgram } from "../platform/index.ts";
import { openProjectStore } from "../workspace/index.ts";
import { type HostRoleModels, hostTakesEffort, readSettings } from "../workspace/index.ts";
import { type ProjectRole, type RoleChange, SHIPPED_ROLES, type Store } from "../record/index.ts";
import { projectSkillsOf } from "./project-skills.ts";
import { REVIEWER_FILE, WORKER_FILE, withRules } from "./prompt-files.ts";
import { CAPABILITIES, type Capability, type RoleFile } from "./prompt-types.ts";
import { rewriteRoleLinks } from "./role-links.ts";
import { isSessionModel, SESSION_MODEL, startsByCommand } from "./role-models.ts";
import { FORMER_CREATOR, keptReferences, keptFormerCreatorFile, keptSkillFiles, REVIEW_CONFLICT, reviewFallback, reviewerFallback, unescapeMarkdown } from "./role-skills.ts";
import { FORMER_SKILLS } from "./skills.ts";

export { CAPABILITIES, type Capability };

export type SubagentRole = {
  /** The role's name, which is also its file name: lowercase letters, digits and hyphens. */
  name: string;
  /** When the host should start this role, in one line. */
  description: string;
  /** The role's prompt, ending with the rules that apply to it, naming the running program in its commands. */
  prompt: string;
  capabilities: readonly Capability[];
  /** The host starts the role in a worktree of its own, which tmb adopts as the task's. */
  ownWorktree?: boolean;
  /**
   * The model the host runs the role on: the project's when it set one, else the role header's. The
   * session word, or no model, runs it on the session's model and effort.
   */
  model?: string;
  configuredModel?: true;
  resolvedModel?: true;
  /** The effort: the project's when it set one, else the role header's when the model is the header's too; absent, the host's own choice. */
  effort?: string;
  /** The skills the role starts with, by name; absent or empty, none. */
  skills?: readonly string[];
  /** The most turns the role takes before the host stops it; absent, the host's own limit. */
  maxTurns?: number;
  /** How long the host keeps the role's prompt cached, such as 5m or 1h; absent, the host's own choice. */
  cacheTtl?: string;
  /**
   * The tmb permissions the role holds in the project: its defaults with the grants and revokes the
   * project recorded, as the call-time gate reads them. Absent, the role's defaults.
   */
  permissions?: readonly Permission[];
};

/** A shipped role from its folder: its header supplies what it may do, its skills, its default model and effort, its turns and its cache time. */
function shippedRole(file: RoleFile, extra: { ownWorktree?: boolean } = {}): SubagentRole {
  const header = file.header!;
  return {
    name: file.name,
    description: file.description!,
    // Read when the role is written and when its written file is compared, so both name the running program.
    get prompt() {
      return namingProgram(withRules(file.body, file.name));
    },
    capabilities: header.tools,
    ...extra,
    model: header.model,
    effort: header.effort,
    skills: header.skills,
    maxTurns: header.maxTurns,
    cacheTtl: header.cacheTtl,
  };
}

/** The planner is the host's main agent, not a subagent, so it is not listed here. */
export const SUBAGENT_ROLES: readonly SubagentRole[] = [shippedRole(WORKER_FILE, { ownWorktree: true }), shippedRole(REVIEWER_FILE)];

/** Each former tool name, with the name the tool has now. Re-exported by src/engine/tools/former-names.ts. */
export const FORMER_TOOLS: Readonly<Record<string, string>> = { team_role_change: "team_role_permission_set" };

const FORMER_SKILL_REFERENCES: Readonly<Record<string, string>> = {
  SKILL: "SKILL.md",
  patterns: "references/skills.md",
  templates: "references/skills.md",
  checklist: "SKILL.md",
  evaluation: "references/evaluation.md",
};
const FORMER_SKILL_FRAGMENTS: Readonly<Record<string, string>> = {
  "SKILL#phase-1-create": "references/skills.md",
  "SKILL#step-1-decide-it-is-a-skill-at-all": "references/skills.md",
  "SKILL#step-2-write-the-use-cases": "references/skills.md",
  "SKILL#step-3-write-the-skill": "references/skills.md",
  "SKILL#one-text-for-every-host": "references/skills.md",
  "SKILL#a-published-skill-vet-it-draft-it-fit-it": "references/installation.md#published-skills",
  "SKILL#step-4-write-its-cases": "references/evaluation.md#skill-fixtures",
  "SKILL#phase-2-evaluate": "references/evaluation.md",
  "SKILL#step-5-start-a-run": "references/evaluation.md#run-and-diagnose",
  "SKILL#step-6-read-the-result": "references/evaluation.md#run-and-diagnose",
  "SKILL#step-7-improve-and-run-again": "references/evaluation.md#run-and-diagnose",
  "SKILL#phase-3-ship": "references/installation.md",
  "SKILL#step-8-walk-the-checklist": "references/skills.md#authoring-checks",
  "SKILL#step-9-hand-it-to-the-user": "references/installation.md#install-and-verify",
  "checklist#authoring-checks": "references/skills.md#authoring-checks",
  "checklist#a-before-you-write": "references/skills.md#authoring-checks",
  "checklist#b-folder-and-file": "references/skills.md#authoring-checks",
  "checklist#c-frontmatter": "references/skills.md#authoring-checks",
  "checklist#d-description": "references/skills.md#authoring-checks",
  "checklist#e-tool-steps": "references/skills.md#authoring-checks",
  "checklist#f-body-and-wording": "references/skills.md#authoring-checks",
  "checklist#published-skills": "references/installation.md#published-skills",
  "checklist#after-installation": "references/installation.md#install-and-verify",
  "checklist#prompt-audit": "references/audit.md#prompt-audit",
  "checklist#i-evaluation": "references/evaluation.md",
  "checklist#j-after-shipping": "references/installation.md#rollout-and-rollback",
  "evaluation#evaluate-skill-behavior": "references/evaluation.md#evaluate-prompt-behavior",
  "evaluation#minimal-fixture": "references/evaluation.md#skill-fixtures",
  "evaluation#run-and-interpret": "references/evaluation.md#run-and-diagnose",
  "evaluation#run-and-diagnose": "references/evaluation.md#run-and-diagnose",
  "evaluation#a-skills-cases": "references/evaluation.md#skill-fixtures",
  "evaluation#1-the-folder": "references/evaluation.md#skill-fixtures",
  "evaluation#2-promptmd": "references/evaluation.md#skill-fixtures",
  "evaluation#3-caseyaml": "references/evaluation.md#skill-fixtures",
  "evaluation#4-a-grader": "references/evaluation.md#skill-fixtures",
  "evaluation#5-a-load-case-and-a-near-miss": "references/evaluation.md#skill-fixtures",
  "evaluation#6-input-files": "references/evaluation.md#skill-fixtures",
  "evaluation#7-when-it-misfires": "references/evaluation.md#run-and-diagnose",
};
const CURRENT_SKILL_NAME = FORMER_SKILLS[FORMER_CREATOR];
const CURRENT_SKILL_PATH = String.raw`${CURRENT_SKILL_NAME}/[^\s<>()\[\]\x60"']*`;
const FORMER_SKILL_FILES = String.raw`(SKILL|references/(?:patterns|templates|checklist|evaluation))`;
const FORMER_SKILL_PATH = String.raw`${FORMER_CREATOR}/${FORMER_SKILL_FILES}\.md(?![A-Za-z0-9_/-]|\.[A-Za-z0-9_.-])(\?[^#\s<>()\[\]\x60"'|;]*)?(?:#([\p{L}\p{N}_%./:-]*[\p{L}\p{N}_%/-]|))?`;
const FORMER_CREATOR_DESTINATION = new RegExp(String.raw`^(\/?)${FORMER_CREATOR}/${FORMER_SKILL_FILES}\\?\.md(\?[^#]*)?(?:#([\s\S]*))?$`, "u");
const CREATOR_DIRECTORY = new RegExp(`(?:^|/)(${CURRENT_SKILL_NAME}|${FORMER_CREATOR})/`, "u");
const FORMER_SKILL_DIRECTORY = new RegExp(`(^|/)(${Object.keys(FORMER_SKILLS).join("|")})(?=/|$)`, "u");

const FORMER_NAMES: Readonly<Record<string, string>> = { ...FORMER_SKILLS, ...FORMER_TOOLS };
const FORMER_NAMES_ALTERNATION = Object.keys(FORMER_NAMES)
  .sort((a, b) => b.length - a.length)
  .map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
  .join("|");
const FORMER_NAME_WORD = String.raw`(?<![A-Za-z0-9_-])(?:${FORMER_NAMES_ALTERNATION})(?![A-Za-z0-9_-])`;
const EMPHASIZED_IMPROVEMENT = String.raw`(?<=(?<![A-Za-z0-9_-])_{1,3})(?=tmb-self-improving/)`;
const HAS_FORMER_NAME = new RegExp(`${FORMER_NAME_WORD}|${EMPHASIZED_IMPROVEMENT}`, "u");
const IMPROVEMENT_PATHS = new Map([
  ["", ""],
  ["SKILL.md", "SKILL.md"],
  ["references/code-review.md", "references/software-process-improvement.md"],
  ["references/tests.md", "references/test-process-improvement.md"],
]);
// Only former shipped headings are obsolete. Custom fragments may still be useful.
const OBSOLETE_IMPROVEMENT_HEADINGS = new Set([
  "learning-from-what-keeps-going-wrong", "instructions", "phase-1-while-you-work",
  "step-1-note-what-tmb-does-not-record", "phase-2-look-back", "step-2-choose-the-kind-and-the-two-periods",
  "step-3-read-the-first-part", "step-4-name-the-causes-and-one-change-for-each",
  "step-5-try-each-change-on-the-second-part", "phase-3-change-it-and-look-again",
  "step-6-report-and-confirm-any-changes", "step-7-make-the-change", "step-8-record-it",
  "step-9-judge-the-earlier-changes", "examples", "troubleshooting",
  "learning-from-slow-flaky-and-missing-tests", "learning-from-failed-reviews",
  "where-the-evidence-is", "what-usually-lies-behind-it", "how-to-try-a-change", "do-not-learn-the-wrong-thing",
]);
const RETIRED_DIRECTORY = /(?:^|(?<=\/))(tmb-(?:(?:code|doc|system)-review|self-improving))\//u;
const RETIRED_PATH = String.raw`tmb-(?:(?:code|doc|system)-review|self-improving)/[^\s<>()\[\]\x60"']*`;
const PROMPT_NAME_PATTERN = new RegExp(
  String.raw`(?:(?<![A-Za-z0-9_-])|${EMPHASIZED_IMPROVEMENT})(?:${RETIRED_PATH}|${CURRENT_SKILL_PATH}|${FORMER_SKILL_PATH}|(${FORMER_NAMES_ALTERNATION})(?![A-Za-z0-9_-]))`,
  "gu",
);

function currentCreatorPath(formerPath: string, query = "", fragment?: string): string {
  const file = path.posix.basename(formerPath);
  const destination = FORMER_SKILL_FRAGMENTS[`${file}#${fragment?.toLowerCase()}`] ?? FORMER_SKILL_REFERENCES[file];
  const [filename, anchor] = destination!.split("#");
  return `${CURRENT_SKILL_NAME}/${filename}${query}${anchor === undefined ? "" : `#${anchor}`}`;
}

function currentNamesIn(text: string, target?: { projectDir: string; host: string }): string {
  const names = unescapeMarkdown(text);
  if (!HAS_FORMER_NAME.test(names)) return text;

  const keptSkills = target ? keptSkillFiles(target.projectDir, target.host, names) : new Map<string, string>();
  const keptRefs = new Map<string, string[]>();
  for (const name of ["tmb-doc-review", "tmb-self-improving"]) {
    if (target && names.includes(name + "/")) keptRefs.set(name, keptReferences(target.projectDir, target.host, name));
  }
  const keepFormerCreator = target !== undefined && keptFormerCreatorFile(target.projectDir, target.host, text) !== undefined;
  let migratesReview = false;
  const retiredPath = (value: string, name: string, context: "prose" | "markdown" | "code") => {
    if (keptSkills.has(name)) return value;
    const rest = value.slice(value.indexOf("/") + 1);
    const pathText = context === "prose" && name === "tmb-self-improving" ? rest.replace(/[.,;:!*_~]+$/u, "") : rest;
    const file = pathText.split(context === "markdown" ? /\\?[?#]/u : /[?#]/u, 1)[0]!;
    const bare = context === "prose" ? file.replace(/[.,;:!]+$/u, "") : file;
    const normalized = context === "markdown" ? unescapeMarkdown(bare) : bare.replace(/\\\./gu, ".");
    if (keptRefs.get(name)?.includes(normalized)) return value;
    if (name === "tmb-self-improving") {
      const current = IMPROVEMENT_PATHS.get(normalized);
      if (current === undefined) return value;
      const suffix = pathText.slice(bare.length).replace(/\\?#(.*)$/u, (match, fragment: string) =>
        OBSOLETE_IMPROVEMENT_HEADINGS.has(unescapeMarkdown(fragment).toLowerCase()) ? "" : match);
      return `tmb-self-improvement/${current}${suffix}${rest.slice(pathText.length)}`;
    }
    const doc = name === "tmb-doc-review" && /^references\/(audit|models|toolchain)\.md$/u.test(normalized);
    if (!doc && normalized !== "SKILL.md") return value;
    migratesReview = true;
    return doc ? `tmb-review/${rest}` : `tmb-review/references/${name.slice(4)}.md${rest.slice(bare.length)}`;
  };
  const prose = (value: string) => value.replace(PROMPT_NAME_PATTERN, (match, formerPath: string | undefined, query: string | undefined, fragment: string | undefined, name: string | undefined) => {
    const retired = RETIRED_DIRECTORY.exec(match);
    if (retired) return retiredPath(match, retired[1]!, "prose");
    if (name && keptSkills.has(name)) return match;
    if (name && FORMER_SKILLS[name] === "tmb-review") {
      migratesReview = true;
      return `tmb-review (references/${name.slice(4)}.md)`;
    }
    if (formerPath !== undefined && !keepFormerCreator) return currentCreatorPath(formerPath, query, fragment);
    return name === undefined || (keepFormerCreator && name === FORMER_CREATOR) ? match : FORMER_NAMES[name]!;
  });
  const destination = (value: string, context: "markdown" | "code" = "markdown") => {
    const suffix = value.search(/[?#]/u);
    const file = suffix === -1 ? value : value.slice(0, suffix);
    // Match decoded directories but keep offsets in the original destination.
    let start = 0;
    for (let slash = file.indexOf("/"); slash !== -1; slash = file.indexOf("/", start)) {
      const segment = file.slice(start, slash + 1);
      const retired = RETIRED_DIRECTORY.exec(context === "markdown" ? unescapeMarkdown(segment) : segment);
      if (retired) return value.slice(0, start) + retiredPath(value.slice(start), retired[1]!, context);
      start = slash + 1;
    }
    const creator = CREATOR_DIRECTORY.exec(file);
    if (creator !== null) {
      if (creator[1] !== FORMER_CREATOR || keepFormerCreator) return value;
      return value.slice(0, creator.index) + value.slice(creator.index).replace(FORMER_CREATOR_DESTINATION, (_match, separator: string, formerPath: string, query: string | undefined, fragment: string | undefined) =>
        separator + currentCreatorPath(formerPath, query, fragment && unescapeMarkdown(fragment)));
    }
    return file.replace(FORMER_SKILL_DIRECTORY, (match, separator: string, name: string) => {
      if (keptSkills.has(name) || (keepFormerCreator && name === FORMER_CREATOR)) return match;
      if (FORMER_SKILLS[name] === "tmb-review") migratesReview = true;
      return separator + FORMER_SKILLS[name]!;
    }) + (suffix === -1 ? "" : value.slice(suffix));
  };
  const migratedPrompt = rewriteRoleLinks(text, prose, destination, (value) => {
    const trimmed = value.trim();
    const creator = CREATOR_DIRECTORY.exec(trimmed);
    if (creator !== null && !/[\s"'|;&<>]/u.test(trimmed.slice(0, creator.index))) {
      return value.replace(trimmed, () => destination(trimmed, "code"));
    }
    return value.replace(/"(?:\\.|[^"\\])*"|'[^']*'|(?:\\.|[^\s"'|;&<>\\])+/gu, (word) => {
      const quote = /^["']/u.test(word) ? word[0]! : "";
      const argument = quote === "" ? word : word.slice(1, -1);
      const migrated = argument.includes("/") ? destination(argument, "code") : prose(argument);
      return quote + migrated + quote;
    });
  });
  if (migratesReview && target && reviewFallback(target.projectDir, target.host)) return REVIEW_CONFLICT;
  return migratedPrompt;
}

/**
 * A role the project created, as its agent file is written: the prompt the planner wrote (with any
 * former skill references and skill or tool names updated), then the one line every tmb role carries, so
 * its tool calls name it, then the rules that apply to every role. It keeps every host tool: a role
 * file takes away only what the role must never use.
 */
export function createdSubagentRole(role: ProjectRole, target?: { projectDir: string; host: string }): SubagentRole {
  return {
    name: role.name,
    description: role.purpose,
    prompt: withRules(`${currentNamesIn(role.prompt.trimEnd(), target)}\n\nPass \`role: "${role.name}"\` on every call to tmb's tools.\n\nMidway, ask with \`question_ask\` only what your instructions, the record and the code do not settle, and only when a wrong guess would waste the work.\n`, role.name),
    capabilities: CAPABILITIES,
  };
}

/**
 * Each role with the model and effort `host`'s map in `models` sets for it, which win over the pair in the role's
 * header: the session's pair runs it on the session's model and effort; a model with no effort takes
 * no effort, the host's default for that model, so the header's effort never meets a model that may
 * not take it. A pair with a local server or the API's billing is left out, since a subagent runs on its
 * session's own server and sign-in; the role's agent file is written as if the pair were not set. A role `models` leaves out
 * keeps its header's pair.
 */
export function withRoleModels(roles: readonly SubagentRole[], models: HostRoleModels | null, host: string): SubagentRole[] {
  return roles.map((role) => {
    // Spread reads each getter once, so the prompt names the program running now.
    const own = { ...role, prompt: role.prompt };
    const pair = models?.[host]?.[role.name];
    if (pair === undefined || startsByCommand(pair)) return own;
    const { effort: _header, ...withoutEffort } = own;
    if (isSessionModel(pair)) return { ...withoutEffort, model: SESSION_MODEL };
    return { ...withoutEffort, model: pair.model, configuredModel: true, ...(pair.effort === undefined ? {} : { effort: pair.effort }) };
  });
}

/**
 * A role's skills: its own, then each installed project skill attached to it, each once. Nothing
 * when it has none, so a role with no skill is written as before.
 */
function skillsOf(store: Store, role: SubagentRole): { skills?: readonly string[] } {
  const skills = [...new Set([...(role.skills ?? []), ...projectSkillsOf(store, role.name)])];
  return skills.length === 0 ? {} : { skills };
}

function shippedRolesFor(target?: { projectDir: string; host: string }): SubagentRole[] {
  return SUBAGENT_ROLES.map((role) => {
    const fallback = target && reviewerFallback(target.projectDir, target.host, role);
    return fallback ? { ...role, prompt: fallback.prompt, skills: fallback.skills } : role;
  });
}

/** The roles tmb ships, then the ones the project created, as they are before the project's settings. */
function rolesOf(store: Store, target?: { projectDir: string; host: string }): SubagentRole[] {
  return [...shippedRolesFor(target), ...store.listRoles().map((role) => createdSubagentRole(role, target))];
}

/** The effort a role runs at on `host`: the project's pair for it, else its header's; undefined when it runs on the session's, its pair names none, or the host takes none. */
export function roleEffort(store: Store, host: string, role: string): string | undefined {
  if (!hostTakesEffort(host)) return undefined;
  const own = rolesOf(store).filter((each) => each.name === role);
  return withRoleModels(own, readSettings(store).role_models, host)[0]?.effort;
}

/**
 * The grants and revokes in force: those of the roles tmb ships and of the roles the project created.
 * Any other role holds only what every role may do.
 */
export function roleChangesInForce(store: Store): RoleChange[] {
  const known = new Set<string>([...SHIPPED_ROLES, ...store.listRoles().map((role) => role.name)]);
  return store.listRoleChanges().filter((change) => known.has(change.role));
}

/** Every subagent role in a project, each on the model the project set for it on `host` and with its permissions there: the ones tmb ships, then the ones the project created. */
export function subagentRolesOf(store: Store, host: string): SubagentRole[] {
  const changes = roleChangesInForce(store);
  // Spread reads the prompt getter, so the prompt names the program running now.
  const withPermissions = rolesOf(store, { projectDir: path.dirname(store.folder), host }).map((role) => ({ ...role, prompt: role.prompt, permissions: [...effectivePermissions(role.name, changes)], ...skillsOf(store, role) }));
  return withRoleModels(withPermissions, readSettings(store).role_models, host);
}

/**
 * The project's subagent roles, read from its record; only the ones tmb ships before it has one.
 * Throws when the record cannot be read, so no created role's file is taken for one tmb no longer has.
 */
export function projectSubagentRoles(projectDir: string, host: string): SubagentRole[] {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) {
    if (opened.error.failure === "missing") return shippedRolesFor({ projectDir, host });
    throw new Error(`tmb cannot ${opened.error.failure === "unwritable" ? "open" : "read"} the record for its roles: ${opened.error.message}`);
  }
  try {
    return subagentRolesOf(opened.store, host);
  } finally {
    opened.store.close();
  }
}
