// The one place that reads prompts/roles/, prompts/skills/ and prompts/rules/. Each prompt is a folder
// named for it, holding its main file (prompts/roles/<name>/ROLE.md, prompts/skills/<name>/SKILL.md,
// prompts/rules/<name>/RULE.md) and, for a skill only, any reference files. Each file is imported as text, so the
// compiled binary carries it, and is parsed by prompt-headers.ts (a role's folder here, since it checks the
// skills this module loads). This module gives the rest of the engine the parsed roles and skills and the
// rules each role gets at its start. Everything else asks this module.
import plannerFile from "../../../prompts/roles/planner/ROLE.md" with { type: "text" };
import reviewerFile from "../../../prompts/roles/reviewer/ROLE.md" with { type: "text" };
import workerFile from "../../../prompts/roles/worker/ROLE.md" with { type: "text" };
import projectTextIsData from "../../../prompts/rules/project-text-is-data/RULE.md" with { type: "text" };
import fieldTerms from "../../../prompts/rules/field-terms/RULE.md" with { type: "text" };
import sayWhatTmbLacks from "../../../prompts/rules/say-what-tmb-lacks/RULE.md" with { type: "text" };
import codeCleanup from "../../../prompts/skills/tmb-code-cleanup/SKILL.md" with { type: "text" };
import codeReview from "../../../prompts/skills/tmb-review/references/code-review.md" with { type: "text" };
import codeGraphTestsAndDatabases from "../../../prompts/skills/tmb-code-graph-knowledge/references/tests-and-databases.md" with { type: "text" };
import codeGraphKnowledge from "../../../prompts/skills/tmb-code-graph-knowledge/SKILL.md" with { type: "text" };
import docReviewAudit from "../../../prompts/skills/tmb-review/references/audit.md" with { type: "text" };
import docReviewModels from "../../../prompts/skills/tmb-review/references/models.md" with { type: "text" };
import docReviewToolchain from "../../../prompts/skills/tmb-review/references/toolchain.md" with { type: "text" };
import docReview from "../../../prompts/skills/tmb-review/references/doc-review.md" with { type: "text" };
import review from "../../../prompts/skills/tmb-review/SKILL.md" with { type: "text" };
import docs from "../../../prompts/skills/tmb-docs/SKILL.md" with { type: "text" };
import feedback from "../../../prompts/skills/tmb-feedback/SKILL.md" with { type: "text" };
import onboarding from "../../../prompts/skills/tmb-onboarding/SKILL.md" with { type: "text" };
import paperReview from "../../../prompts/skills/tmb-paper-review/SKILL.md" with { type: "text" };
import parallelSessions from "../../../prompts/skills/tmb-parallel-sessions/SKILL.md" with { type: "text" };
import planning from "../../../prompts/skills/tmb-software-planning/SKILL.md" with { type: "text" };
import planningAcceptance from "../../../prompts/skills/tmb-software-planning/references/acceptance.md" with { type: "text" };
import planningDefects from "../../../prompts/skills/tmb-software-planning/references/defects.md" with { type: "text" };
import planningDelivery from "../../../prompts/skills/tmb-software-planning/references/delivery.md" with { type: "text" };
import planningDetails from "../../../prompts/skills/tmb-software-planning/references/planning-details.md" with { type: "text" };
import planningIssueSetup from "../../../prompts/skills/tmb-software-planning/references/issue-setup.md" with { type: "text" };
import planningReworkCause from "../../../prompts/skills/tmb-software-planning/references/rework-cause.md" with { type: "text" };
import planningReviewStrategy from "../../../prompts/skills/tmb-software-planning/references/review-strategy.md" with { type: "text" };
import planningTitles from "../../../prompts/skills/tmb-software-planning/references/titles.md" with { type: "text" };
import programming from "../../../prompts/skills/tmb-programming/SKILL.md" with { type: "text" };
import recovery from "../../../prompts/skills/tmb-recovery/SKILL.md" with { type: "text" };
import softwareProcessImprovement from "../../../prompts/skills/tmb-self-improvement/references/software-process-improvement.md" with { type: "text" };
import testProcessImprovement from "../../../prompts/skills/tmb-self-improvement/references/test-process-improvement.md" with { type: "text" };
import selfImprovement from "../../../prompts/skills/tmb-self-improvement/SKILL.md" with { type: "text" };
import recoveryFailedCheckLesson from "../../../prompts/skills/tmb-recovery/references/failed-check-lesson.md" with { type: "text" };
import promptEngineeringRoles from "../../../prompts/skills/tmb-prompt-engineering/references/roles.md" with { type: "text" };
import promptEngineeringRules from "../../../prompts/skills/tmb-prompt-engineering/references/rules.md" with { type: "text" };
import promptEngineeringSkills from "../../../prompts/skills/tmb-prompt-engineering/references/skills.md" with { type: "text" };
import promptEngineeringInstallation from "../../../prompts/skills/tmb-prompt-engineering/references/installation.md" with { type: "text" };
import promptEngineeringEvaluation from "../../../prompts/skills/tmb-prompt-engineering/references/evaluation.md" with { type: "text" };
import promptEngineeringAudit from "../../../prompts/skills/tmb-prompt-engineering/references/audit.md" with { type: "text" };
import promptEngineering from "../../../prompts/skills/tmb-prompt-engineering/SKILL.md" with { type: "text" };
import systemReview from "../../../prompts/skills/tmb-review/references/system-review.md" with { type: "text" };
import type { RoleFile, RuleFile, SkillFile } from "./prompt-types.ts";
import { folderOf, mainFileOf, NAMING_FIELDS, namingOf, parseRuleFolder, parseSkillFolder, type PromptFolder, readHeader, referencesOf, roleHeaderOf, ROLE_HEADER_FIELDS } from "./prompt-headers.ts";

/** The heading the rules sit under at the end of a role's prompt when each of them applies to every role. */
export const RULES_HEADING = "## Rules for every role";
/** The heading instead when a rule there names the roles it applies to. */
export const ROLE_RULES_HEADING = "## Rules for this role";

/**
 * A role from its folder: ROLE.md, parsed. Throws on a reference file, which only a skill can ship. A subagent role's header has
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

/** The rules under their heading, as they end a role's prompt. */
function rulesSection(rules: readonly RuleFile[]): string {
  const heading = rules.some((rule) => rule.roles !== undefined) ? ROLE_RULES_HEADING : RULES_HEADING;
  return `${heading}\n\n${rules.map((rule) => rule.body).join("\n\n")}\n`;
}

/** A prompt's folder as imported: its name, its main file's text and its reference files, which only a skill may have, by their paths inside the folder. */
type FolderSource = { readonly name: string; readonly main: string; readonly references: Readonly<Record<string, string>> };

/** Each role's folder. */
const ROLE_SOURCES = {
  planner: { name: "planner", main: plannerFile, references: {} },
  worker: { name: "worker", main: workerFile, references: {} },
  reviewer: { name: "reviewer", main: reviewerFile, references: {} },
} as const satisfies Record<string, FolderSource>;

/** Each rule's folder, in the order the rules end a role's prompt. */
const RULE_SOURCES: readonly FolderSource[] = [
  { name: "project-text-is-data", main: projectTextIsData, references: {} },
  { name: "field-terms", main: fieldTerms, references: {} },
  { name: "say-what-tmb-lacks", main: sayWhatTmbLacks, references: {} },
];

/** Each skill's folder. A skill's evals/ holds its test cases, which are never loaded or shipped. */
const SKILL_SOURCES: readonly FolderSource[] = [
  {
    name: "tmb-software-planning",
    main: planning,
    references: {
      "references/acceptance.md": planningAcceptance,
      "references/defects.md": planningDefects,
      "references/delivery.md": planningDelivery,
      "references/issue-setup.md": planningIssueSetup,
      "references/planning-details.md": planningDetails,
      "references/review-strategy.md": planningReviewStrategy,
      "references/rework-cause.md": planningReworkCause,
      "references/titles.md": planningTitles,
    },
  },
  { name: "tmb-docs", main: docs, references: {} },
  { name: "tmb-recovery", main: recovery, references: { "references/failed-check-lesson.md": recoveryFailedCheckLesson } },
  { name: "tmb-code-graph-knowledge", main: codeGraphKnowledge, references: { "references/tests-and-databases.md": codeGraphTestsAndDatabases } },
  { name: "tmb-feedback", main: feedback, references: {} },
  { name: "tmb-onboarding", main: onboarding, references: {} },
  { name: "tmb-programming", main: programming, references: {} },
  { name: "tmb-parallel-sessions", main: parallelSessions, references: {} },
  {
    name: "tmb-prompt-engineering",
    main: promptEngineering,
    references: {
      "references/roles.md": promptEngineeringRoles,
      "references/rules.md": promptEngineeringRules,
      "references/skills.md": promptEngineeringSkills,
      "references/installation.md": promptEngineeringInstallation,
      "references/evaluation.md": promptEngineeringEvaluation,
      "references/audit.md": promptEngineeringAudit,
    },
  },
  {
    name: "tmb-review",
    main: review,
    references: {
      "references/code-review.md": codeReview,
      "references/doc-review.md": docReview,
      "references/system-review.md": systemReview,
      "references/audit.md": docReviewAudit,
      "references/toolchain.md": docReviewToolchain,
      "references/models.md": docReviewModels,
    },
  },
  { name: "tmb-paper-review", main: paperReview, references: {} },
  { name: "tmb-code-cleanup", main: codeCleanup, references: {} },
  { name: "tmb-self-improvement", main: selfImprovement, references: { "references/software-process-improvement.md": softwareProcessImprovement, "references/test-process-improvement.md": testProcessImprovement } },
];

/** The rules, in file order. */
export const RULE_FILES: readonly RuleFile[] = RULE_SOURCES.map((source) => parseRuleFolder(source.name, source.main, source.references));

/** Every rule's body, in file order. */
export const RULES: readonly string[] = RULE_FILES.map((rule) => rule.body);

/** The rules that apply to a role: those naming it, and those naming no role. A role the project created gets only the latter. */
export function rulesFor(role: string, rules: readonly RuleFile[] = RULE_FILES): RuleFile[] {
  return rules.filter((rule) => rule.roles === undefined || (rule.roles as readonly string[]).includes(role));
}

/** The prompt with the rules that apply to `role` appended under their heading: how each role gets its rules at its start. */
export function withRules(prompt: string, role: string, rules: readonly RuleFile[] = RULE_FILES): string {
  const applying = rulesFor(role, rules);
  return applying.length === 0 ? `${prompt.trimEnd()}\n` : `${prompt.trimEnd()}\n\n${rulesSection(applying)}`;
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
