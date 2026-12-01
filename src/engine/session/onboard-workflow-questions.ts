// Onboard's workflow card (docs/flows/2_ONBOARD.md, "The workflow card"): one option per preset
// with its meaning, the scan's recommendation first with the facts it cites, and a preset not
// built yet shown as planned with the built one it maps to. In a workspace of several repos, a
// card asks which repos take a workflow of their own, and each one named gets its own card.
import { type Question, type QuestionOption } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { shortList, tradeOff } from "./onboard-options.ts";
import {
  branchNames,
  builtPresetOf,
  recommendWorkflow,
  type ReviewMode,
  type WorkflowEvidence,
  WORKFLOW_PRESETS,
  type WorkflowPreset,
  type WorkflowPresetId,
  type WorkflowRecommendation,
  WORKSPACE_REVIEW_MODE,
} from "../workspace/index.ts";

/** One repo's scan: the facts it found and the preset they point to. */
export type WorkflowScan = { evidence: WorkflowEvidence } & WorkflowRecommendation;

/** A repo's scan, by its name in the workspace; null names the project of one repo. */
export type NamedScan = { repo: string | null; scan: WorkflowScan };

/** The planner's own recommendation for a card, in place of the scan's, with why. */
export type WorkflowOverride = { preset: WorkflowPresetId; why: string };

/** What each preset is good for, one short line, beside its meaning. */
const PRESET_BENEFITS: Readonly<Record<WorkflowPresetId, string>> = {
  "one-per-topic": "One review of each topic's whole branch, so it uses the fewest tokens.",
  "one-per-task": "Every task is reviewed and gets its own small pull request.",
  "github-flow": "Main stays ready to deploy, and each issue gets its own pull request.",
  "trunk-based": "Changes merge within a day or two, so branches rarely conflict.",
  gitflow: "Releases get ready on their own branch, apart from new work.",
  "gitlab-flow": "Each environment gets main's changes in a set order.",
  "release-branches": "Old versions keep getting fixes after a newer one ships.",
  forking: "You can work without write access to the main repo.",
  stacked: "A big change is reviewed in small pieces, one on top of the next.",
};

/** What each built preset costs; a preset not built costs its wait. */
const BUILT_COSTS: Readonly<Record<"one-per-topic" | "one-per-task", string>> = {
  "one-per-topic": "A topic's pull request is big, and waits until the whole topic is done.",
  "one-per-task": "A review for every task uses more tokens.",
};

const PRESET_IDS = Object.keys(WORKFLOW_PRESETS) as WorkflowPresetId[];

/** A repo with nothing to read: the scan's answer for no history. */
function emptyScan(): WorkflowScan {
  const evidence: WorkflowEvidence = { hasHistory: false, baseBranch: null, localBranches: [], remoteBranches: [], remotes: [], tags: [], tagCount: 0, environmentBranches: [], github: null, unread: [] };
  return { evidence, ...recommendWorkflow(evidence) };
}

function costOf(preset: WorkflowPreset): string {
  if (preset.id === "one-per-topic" || preset.id === "one-per-task") return BUILT_COSTS[preset.id];
  return `Planned: until it is built, tmb works as ${WORKFLOW_PRESETS[builtPresetOf(preset.id).builtPreset].name}.`;
}

function presetOption(preset: WorkflowPreset): QuestionOption {
  const { benefit, cost } = tradeOff(PRESET_BENEFITS[preset.id], costOf(preset));
  return { value: preset.id, label: preset.built ? preset.name : `${preset.name} (planned)`, detail: `${preset.meaning} ${benefit} ${cost}`, benefit, cost };
}

/** The facts a scan cites for its preset, or why it cites none. */
function citedFacts(scan: WorkflowScan): string[] {
  return scan.matched[0]?.facts ?? ["no branch or pull request pattern that points to one workflow"];
}

/** The actual values a scan read, and the sources it could not read: one line each. */
function foundOf({ repo, scan }: NamedScan): string[] {
  const where = repo === null ? "" : `in ${repo}, `;
  const names = branchNames(scan.evidence);
  const found = names.length === 0 ? [] : [`${where}the branches ${shortList(names)}`];
  found.push(...citedFacts(scan).map((fact) => `${where}${fact}`));
  for (const unread of scan.evidence.unread) found.push(`${where}nothing read from ${unread.source === "git" ? "git" : "GitHub"}, as ${unread.why}`);
  return found;
}

/** Why the scan of one repo points to its preset, said with the preset's name. */
function pointedBecause(scan: WorkflowScan): string {
  const facts = scan.matched[0]?.facts;
  return facts === undefined ? `no branch or pull request pattern points to one workflow, so the scan starts from ${scan.preset.name}` : `${facts.join(", and ")}, which points to ${scan.preset.name}`;
}

/** The preset most scans point to, the first one on a tie, and why, said with its name; the scan's answer for no history with none. */
function pointedTo(scans: readonly NamedScan[]): { preset: WorkflowPreset; reason: string } {
  if (scans.length <= 1) {
    const scan = scans[0]?.scan ?? emptyScan();
    return { preset: scan.preset, reason: pointedBecause(scan) };
  }
  const counts = new Map<WorkflowPresetId, number>();
  for (const { scan } of scans) counts.set(scan.preset.id, (counts.get(scan.preset.id) ?? 0) + 1);
  let best = scans[0]!.scan.preset.id;
  for (const { scan } of scans) if (counts.get(scan.preset.id)! > counts.get(best)!) best = scan.preset.id;
  return { preset: WORKFLOW_PRESETS[best], reason: `${counts.get(best)} of the ${scans.length} repos point to ${WORKFLOW_PRESETS[best].name}` };
}

/** Stored first, then the recommended option, then the preset the scan pointed to, then the rest in the presets' order. */
function ordered(options: QuestionOption[], pointed: WorkflowPresetId): QuestionOption[] {
  const rank = (option: QuestionOption) => (option.stored ? 0 : option.recommended ? 1 : option.value === pointed ? 2 : 3);
  return options.map((option, at) => ({ option, at })).sort((a, b) => rank(a.option) - rank(b.option) || a.at - b.at).map(({ option }) => option);
}

/** The options of a workflow card: one per preset, the recommended one marked with why. */
function presetOptions(scans: readonly NamedScan[], override: WorkflowOverride | undefined, storedMode: ReviewMode | null): { options: QuestionOption[]; pointed: WorkflowPresetId } {
  const pointed = pointedTo(scans);
  let recommended: WorkflowPresetId;
  let reason: string;
  if (override !== undefined) {
    recommended = override.preset;
    reason = override.why === "" ? "your agent judged it fits this repo best" : override.why;
    if (override.preset !== pointed.preset.id) reason += `; the scan of the branches pointed to ${pointed.preset.name}`;
  } else if (pointed.preset.built) {
    recommended = pointed.preset.id;
    reason = pointed.reason;
  } else {
    recommended = builtPresetOf(pointed.preset.id).builtPreset;
    reason = `${pointed.reason}; ${pointed.preset.name} is planned, and ${WORKFLOW_PRESETS[recommended].name} is the built workflow nearest it`;
  }
  const options = PRESET_IDS.map((id) => {
    const preset = WORKFLOW_PRESETS[id];
    const option = presetOption(preset);
    if (id === recommended) Object.assign(option, { recommended: true as const, reason });
    if (storedMode !== null && preset.built && builtPresetOf(id).reviewMode === storedMode) option.stored = true;
    return option;
  });
  return { options, pointed: pointed.preset.id };
}

/**
 * The workflow card for the project, or the workspace: from the scan of each repo tmb works in.
 * `stored` is the review mode in force; `override` the planner's own recommendation.
 */
export function workflowQuestion(scans: readonly NamedScan[], stored: ReviewMode | null, override?: WorkflowOverride): Question {
  const { options, pointed } = presetOptions(scans, override, stored);
  return {
    id: onboardQuestionId("workflow"),
    topic: "Workflow",
    leadIn:
      "tmb splits your work into tasks, and a second agent reviews the code before it merges. How tmb groups tasks into branches and pull requests, and how often it reviews them, is what tmb calls the workflow.",
    question: "Which workflow should tmb follow?",
    kind: "pick_one",
    options: ordered(options, pointed),
    found: scans.flatMap(foundOf),
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}

/** A repo's own workflow card, from that repo's scan: the workspace's, or a preset of its own. `stored` is the repo's own mode, undefined while it follows the workspace's. */
export function repoWorkflowQuestion(named: NamedScan & { repo: string }, stored: ReviewMode | undefined, override?: WorkflowOverride): Question {
  const { options, pointed } = presetOptions([named], override, stored ?? null);
  const same = tradeOff("One workflow for every repo is the simplest to follow.", "This repo follows it, even where it works differently.");
  const workspace: QuestionOption = { value: WORKSPACE_REVIEW_MODE, label: "Same as the workspace", ...same, ...(stored === undefined ? { stored: true as const } : {}) };
  return {
    id: onboardQuestionId("workflow", named.repo),
    topic: `${named.repo} workflow`,
    leadIn: `tmb can give a repo a workflow of its own: how it groups that repo's tasks into branches and pull requests, and how often it reviews them. This question is about the repo ${named.repo}.`,
    question: `Which workflow should tmb follow in ${named.repo}?`,
    kind: "pick_one",
    options: ordered([workspace, ...options], pointed),
    found: foundOf(named),
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}

/** The word for "no repo takes a workflow of its own" on the repos card. */
export const NO_OWN_WORKFLOW = "none";

/**
 * The one card in a workspace of several repos, asked after the workspace's: which repos take a
 * workflow of their own. Each repo named gets its own card; a repo not named follows the workspace's.
 */
export function repoWorkflowsQuestion(working: readonly string[], own: ReadonlySet<string>): Question {
  const repoOption = (repo: string): QuestionOption => ({
    value: repo,
    label: repo,
    ...tradeOff("It gets a workflow that fits how it works.", "You answer one more question, for that repo."),
    ...(own.has(repo) ? { stored: true as const } : {}),
  });
  return {
    id: onboardQuestionId("repo_modes"),
    topic: "Repo workflows",
    leadIn: "tmb follows one workflow, its way of grouping tasks into branches and pull requests, for every repo in this workspace, and a repo can have one of its own.",
    question: "Which repos should have a workflow of their own?",
    kind: "pick_several",
    options: [
      {
        value: NO_OWN_WORKFLOW,
        label: "None, all follow the workspace",
        ...tradeOff("One workflow for every repo is the simplest to follow.", "A repo that has one of its own now gives it up."),
        recommended: true as const,
        reason: "one workflow for every repo is the simplest to follow",
        clears: true as const,
        ...(own.size === 0 ? { stored: true as const } : {}),
      },
      ...working.map(repoOption),
    ].sort((a, b) => Number(b.stored === true) - Number(a.stored === true)),
    found: [`the repos ${shortList([...working])}`],
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}

/** The review mode a workflow answer stores: the built preset's, or the word for the workspace's on a repo's card. */
export function reviewModeOfWorkflow(answer: string): ReviewMode | typeof WORKSPACE_REVIEW_MODE {
  if (answer === WORKSPACE_REVIEW_MODE) return WORKSPACE_REVIEW_MODE;
  return builtPresetOf(answer as WorkflowPresetId).reviewMode;
}

