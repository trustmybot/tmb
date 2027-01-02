import { SPAWN_ALIAS_FIELD } from "./spawn-name.ts";
// The input schemas and result types of the feature branch review operations, and summaryOf,
// which turns a recorded review into the summary a result shows.
import { type Actor, type FeatureDependency, PANEL_REPORT, type Review } from "../../record/index.ts";
import type { Finding as DocFinding } from "../../rules/index.ts";
import { ASKED_REVIEWS, type AskedReview, type LocalMerge, PR_OPEN, type ReviewPick, type ReviewStrategy, type TaskDoc } from "./common.ts";
import type { MarkResult } from "./marks.ts";
import type { QuestionView, TaskAnswers } from "./questions.ts";
import type { ReviewImpactEvidence } from "./graph-evidence.ts";
import type { StartOn } from "./start-on.ts";
import type { BuildsOn, CheckCommandResult, PlacedRun } from "../../gates/index.ts";
import { type InputSchema, NOT_BLANK } from "../input.ts";

/** What a reviewer settles a branch with, and all feature_review takes; a review row may also hold PANEL_REPORT, one panel reviewer's report or answer. */
export const VERDICTS = ["pass", "fail"] as const;
export type Verdict = (typeof VERDICTS)[number];
export { PANEL_REPORT };

/** The state of a feature branch once its pull request is linked. */
export { PR_OPEN };

/** A finding of a panel's report or answer: `by`, the host and the model that found it, and its text. */
export type ReportedFinding = { by: string; text: string };

/**
 * One finding of a verdict; `undone` marks one made from a checklist item a fail left undone, which the next round's checklist
 * carries, and `reported` is the panel's finding such an item could show neither to hold nor not to hold. In a panel's answer,
 * `answers` is what its host said of the finding `reported`: the report that holds it, and the note.
 */
export type Finding = { text: string; blocking: boolean; undone?: true; reported?: ReportedFinding; answers?: { review: string; note: string } };

export type ReviewSummary = {
  id: string;
  verdict: string;
  commit: string | null;
  findings: Finding[];
  by: Actor;
  at: string;
};

/** A waiver of a feature branch's review; `by` is who waived it: the Human, as only the Human waives. */
export type Waiver = { id: string; feature: string; commit: string; reason: string; by: Actor; at: string };

/** One task's commits on the feature branch, the group a reviewer judges it in; `doc` is the design doc the task names, absent when it names none, and `questions` what its runs asked and were answered, absent when nothing was. */
export type ReviewGroup = { task: string; title: string; kind: string | null; from: string; to: string; doc?: TaskDoc; questions?: TaskAnswers; impactEvidence?: ReviewImpactEvidence };

/**
 * The commits a review judges, from..to, as tmb fixes them from the record:
 * a first review reads from where the work leaves its base, a later one the commits since the
 * last recorded verdict, and what a carried checklist item names over its own range. `why` says which rule applied.
 */
export type ReviewRange = { from: string; to: string; round: "first" | "later"; why: string };

/** A merge of the base branch into the feature branch inside a review range: the merge commit and the base commit it brought in. */
export type BaseMerge = { commit: string; base: string };

/**
 * A feature branch's review range. The branch's own change inside it is what both from..to and
 * mergeBase..to change: a base commit a merge brought in shows in the first and not in the second.
 * `baseMerges` are the merges of the base branch on the branch's first-parent line in from..to,
 * empty when none; `files` are the paths both diffs change.
 */
export type FeatureReviewRange = ReviewRange & { baseMerges: BaseMerge[]; files: string[] };

/** What a reviewer does in a panel: `report` its own findings, or `answer` those the other hosts reported. */
export type PanelPart = "report" | "answer";

/** One host's report or answer as the planner sees it; `model` is null while its host has named none. */
export type PanelReportCount = { host: string; model: string | null; blocking: number };
/** A host of the panel with no report, or no answer, at the tip, and why. */
export type MissingReport = { host: string; why: string };
/** A finding of a report or an answer that does not block, with what each other host answered. */
export type PanelNote = ReportedFinding & { answers: string[] };
/** One start of the panel: on another host its command, on the caller's own host the line its subagent's prompt carries. */
export type PanelStart = { part: PanelPart; startOn: StartOn } | { part: PanelPart; host: string; startLine: string; spawnName?: string };

/** The start that takes the place of `runs`, open runs of a host that owes a report or an answer; `when` says it is only for dead ones. */
export type PanelReplacement = PanelStart & { runs: string[]; when: string };

/**
 * The panel as whoever is no reviewer reads it. `settled` says that the planner's ruling is recorded, null until then;
 * `waitsFor` what that ruling waits for, null once it waits for nothing and in a settled panel.
 * With only answers never started left, it says both ways on, and the ruling is open: the brief's checklist asks why each is missing.
 * `missingAnswers` is empty until the reports are in, and `notes` until the ruling is open. `baseMoved` says that the tip no longer
 * holds the base and what that asks before the pull request; it holds nothing in the panel up, and is absent when the tip holds it, when the review holds without it, or when git cannot read the base.
 */
export type PanelStatus = {
  hosts: string[];
  approval: string;
  at: string;
  reports: PanelReportCount[];
  missing: MissingReport[];
  answers: PanelReportCount[];
  missingAnswers: MissingReport[];
  notes: PanelNote[];
  settled: string | null;
  waitsFor: string | null;
  baseMoved?: string;
  starts: PanelStart[];
  replacements: PanelReplacement[];
};
/** The panel as a reviewer reads it: its part, and what that asks of it. */
export type PanelRole = { part: PanelPart; means: string };

/**
 * One suite's clean result, from the kept outcomes: `strategy` is the one that adds the suite, `command` the command as it
 * ran, and `base` the commit of the base branch the tip holds. `failingOnBoth` names, up to a cap, the tests that
 * fail on both, so are not the branch's; `failingSkippedOnBase`, when there are any, those that fail at the tip and were
 * skipped on the base. `noTest` when the report at the tip held no test, so the result shows nothing. `baseNotRun` when the
 * tests did not run on the base, because every test that ran at the tip passed and the command exited 0.
 * `buildsOn` when the run started from an earlier clean commit of the branch, not from the base: that commit, and how many tests passed in its own run,
 * with the same of the run the chain started with, from the base, as `start` when that is another commit. `flaky` names the tests that failed
 * first and passed when their files ran again at the tip.
 */
export type SuiteResult = { strategy: AskedReview; command: string; commit: string; base: string; passed: number; buildsOn?: BuildsOn; noTest?: true; baseNotRun?: true; failingOnBoth: string[]; failingOnBothLeftOut?: number; failingSkippedOnBase?: string[]; failingSkippedOnBaseLeftOut?: number; flaky?: string[]; flakyLeftOut?: number };
/** Why a suite's newest comparison at the tip refused, and when: up to a cap, the tests that failed and those missing from the tip's report, or the `problem` that left nothing to compare, such as the time limit. */
export type RefusedSuite = { strategy: AskedReview; at: string; failed?: string[]; failedLeftOut?: number; missing?: string[]; missingLeftOut?: number; problem?: string };
/** A run of the branch's tests that waits for a place on this machine: since when, and the runs in front of it. */
export type WaitingTests = { since: string; waitsFor: PlacedRun[] };
/**
 * The review's tests at the tip: each suite with a clean result there, whichever review ran it; in `noCleanResult` the
 * strategies whose own suite has none, since it did not run or failed; in `refused`, absent when empty, why those of them that
 * were compared there refused, which no gate reads; in `waiting`, absent when none does, the run that waits for a place on this machine; and in `noTestsSet` those up to the branch's
 * strategy that the setting gives no tests of their own. All are empty on a branch that changes only docs. `means` says what that asks.
 */
export type ReviewTests = { results: SuiteResult[]; noCleanResult: AskedReview[]; refused?: RefusedSuite[]; waiting?: WaitingTests; noTestsSet: AskedReview[]; means: string };

/**
 * How long a branch's newest review took, in whole minutes, from when its code was finished, or from the verdict before when that
 * is later, to its verdict, or to now while it has none. `tests` is the time a run of the review's suites was going, in `runs` runs,
 * `reviewer` the time a reviewer ran outside of them, and `other` the rest, which is waiting: the three add up to `total`.
 * They are absent when the record lacks the run that gave the kept outcomes, and `note` says so. `note` also names the largest part of a
 * review over an hour, and the runs, of the tests or the reviewer, with no recorded end.
 */
export type ReviewTook = { total: number; tests?: number; runs?: number; reviewer?: number; other?: number; note?: string };

export type FeatureBrief = {
  name: string;
  state: string;
  /** The repo it was cut in, by its name in the workspace; null in a single-repo project. */
  repo: string | null;
  baseBranch: string;
  baseCommit: string;
  /** Where the feature branch leaves the base branch: the diff to review is from here to the tip. */
  mergeBase: string;
  tip: string;
  /** The base branch's commit as tmb last fetched it (the local one when that is ahead), and whether the tip holds it; a merge of the base branch brings it in. */
  base: string | null;
  holdsBase: boolean;
  /**
   * On a branch that takes a review and whose tip lacks the base's: whether a review of the tip holds all the same,
   * as with a merge queue on the base, or the base must be merged in first, and why. Absent otherwise.
   */
  lacksBase?: { reviewHolds: boolean; why: string };
  /**
   * The branch's review strategy: the stricter of `opened`, the ordinary review the planner last opened, absent before
   * the first, and the strictest picked for any task of the branch that is not abandoned; standard when there is
   * none. With each pick and its reason.
   */
  review: { value: ReviewStrategy; opened?: { value: ReviewStrategy; why: string }; tasks: ({ task: string } & ReviewPick)[] };
  /**
   * One row per distinct check command of the branch's closed tasks, the abandoned ones left out: its
   * newest ended run. Rows at the tip come first, then newest first.
   */
  checks: BriefCheck[];
  /** How many older rows checks leaves out past its cap; absent when none. */
  checksLeftOut?: number;
  /** Says that the commit under review is not a checked one; absent when a recorded run was at the tip. */
  uncheckedTip?: string;
  /** Each closed task's commits on the branch, in the order they landed. */
  groups: ReviewGroup[];
  reviews: ReviewSummary[];
  waivers: Waiver[];
  /** Whether a pass or a waiver covers the tip, so the pull request may open. */
  covered: boolean;
  coveredBy: "review" | "waiver" | null;
  prUrl: string | null;
  /** How long the newest review took and where the time went; absent before the branch has one, and in the brief of a panel's reviewer. */
  took?: ReviewTook;
  /** Why no review of this branch can start: its repo's code graph cannot be built. Absent otherwise. */
  blockedBy?: string;
  /** The line a reviewer's start prompt carries; absent while the review's tests have no clean result at the tip. */
  reviewLine?: string;
  /** Whether the branch changes only docs, prompts, skills or images at the tip, so its review is the doc review alone; absent otherwise. */
  docsOnly?: true;
  /** What such a review is, in one line; absent without docsOnly. */
  docsOnlyMeans?: string;
  /** The review's tests at the tip; absent where no feature_brief made the brief, and on a branch that takes no review. */
  tests?: ReviewTests;
  /** The same-host reviewer’s `task_name` on hosts that route by name. A planner may receive it for reading before the review opens. */
  spawnName?: string;
  spawnNameHelp?: string;
  reviewInstructions?: string;
  /** The command that starts the reviewer on another host, in place of a subagent; absent when the reviewer is the caller's own subagent. */
  startOn?: StartOn;
  /** The question that waits on the branch's review, or an answered one the newest run never saw; absent when there is none. */
  question?: QuestionView;
  /** One line for each issue its tasks serve, the abandoned ones left out, with texts of the user's that somebody else edited and that wait for the user's answer; absent when there is none. */
  openEdits?: string[];
  /**
   * The panel review open at the tip; absent when none is. A reviewer reads its own part of it; anyone else the
   * whole panel with the starts to make, in place of startOn and spawnName.
   */
  panel?: PanelStatus | PanelRole;
  /**
   * The open feature branches of the same repo and base branch it waits on, derived from issue links on
   * each read and never stored: one per blocked_by link, with its issues and stage (IP-13). An uncertain
   * stage is not leave to merge.
   */
  dependsOn: FeatureDependency[];
  /** What this review judges: from..to, the tip, less what merges of the base branch brought in. */
  reviewRange: FeatureReviewRange;
  /**
   * The doc review's mechanical findings on the lines reviewRange changed and mergeBase..tip changed too, as task_close's doc review
   * finds them; information for the reviewer, never a refusal. Empty when it finds none or the range
   * touches no doc or prompt page; absent where no feature_brief made the brief.
   */
  docFindings?: DocFinding[];
  /** Why the doc review could not run over reviewRange; absent when it ran. */
  docReviewProblem?: string;
  /** The review's checklist, each item led by its number, for feature_review's marks; absent where no feature_brief made the brief. */
  checklist?: string[];
  /**
   * The worktree feature_brief hands the reviewer: detached at the tip, clean, its dependency folders
   * linked. Null on a branch that takes no review; absent where no feature_brief made the brief.
   */
  worktree?: string | null;
  /** The project's folder inside that worktree, where the reviewer reads the code and runs the tests. */
  projectFolder?: string | null;
  /** One line naming the shared folders left unlinked in the review worktree because a lockfile differs; absent when none. */
  notLinkedStale?: string;
};

/**
 * What feature_brief answers with `from`: the brief's own list from that entry on, its checklist and then the panel's notes,
 * each led by its number, as many whole ones as one answer holds; `next` is the entry to read on from, absent when none is left.
 */
export type BriefList = { feature: string; commit: string; list: string[]; next?: number };

/** A check command's newest run as the brief shows it: its result, never its output. */
export type BriefCheck = {
  command: string;
  result: CheckCommandResult["status"];
  commit: string;
  /** Whether that run's commit is the branch's tip. */
  atTip: boolean;
};

export type ReviewRecordResult = {
  review: ReviewSummary;
  feature: string;
  covered: boolean;
  next: string;
  mark: MarkResult;
  /** The brief's `took`, for this verdict; absent on a panel reviewer's report or answer, which is no verdict. */
  took?: ReviewTook;
  /** Why the review worktree could not be removed once the verdict was recorded; absent when it was. */
  cleanupProblem?: string;
  /** The local merge the Human makes, once a pass approved the branch of a repo with no remote. */
  localMerge: LocalMerge | null;
};
/** A waiver as feature_waive records it, with what became of its mark on GitHub. */
export type WaiveResult = Waiver & { mark: MarkResult; next: string; localMerge: LocalMerge | null };

export function findingsOf(review: Review): Finding[] {
  return review.findings.filter((item): item is Finding => typeof item === "object" && item !== null && typeof (item as Finding).text === "string");
}

export function summaryOf(review: Review): ReviewSummary {
  return { id: review.id, verdict: review.verdict, commit: review.commitSha, findings: findingsOf(review), by: review.createdBy, at: review.createdAt };
}

const FEATURE_FIELD = { type: "string", description: "As feature_list names it.", pattern: NOT_BLANK } as const;

// --- feature_brief ------------------------------------------------------------------------

export const featureBriefSchema: InputSchema = {
  type: "object",
  properties: {
    feature: FEATURE_FIELD,
    spawn_alias: SPAWN_ALIAS_FIELD,
    review: { type: "string", enum: ASKED_REVIEWS, description: "The planner's: opens this review at the tip, after its tests; the brief's pick unless you changed it. standard or deep holds at later tips too, until you open the other. standard or deep ends a panel. Left out, the brief is only read." },
    approval: { type: "string", description: "With panel: the user's yes to it, in one line. Ask the user first. Ignored with any other review." },
    from: { type: "integer", description: "Reads on in a list too long for one answer, as answer_cut says: returns only the checklist's items, then panel.notes numbered on, from this entry; next is the from after it. With feature alone.", minimum: 1, maximum: 100_000 },
  },
  required: ["feature"],
  additionalProperties: false,
};

// --- feature_review ------------------------------------------------------------------------

const FINDING_ITEM = { type: "string", pattern: NOT_BLANK } as const;

export const reviewRecordSchema: InputSchema = {
  type: "object",
  properties: {
    feature: FEATURE_FIELD,
    commit: {
      type: "string",
      description: "The tip you reviewed, as feature_brief showed it.",
      pattern: "^[0-9a-fA-F]{7,64}$",
    },
    verdict: { type: "string", description: "pass when no finding blocks, fail when one does. In a panel's answer only a new fault blocks, never a finding that holds.", enum: VERDICTS },
    blocking: {
      type: "array",
      description: "Each blocking finding: file and line, the concrete failure and its task. A fail names one or more, a pass none. In the verdict that settles a panel's findings, tmb adds each one the checklist marks as holding, and one of those is enough for a fail. In a panel's answer, name only new faults: a finding that holds changes neither this nor the verdict.",
      items: FINDING_ITEM,
    },
    notes: {
      type: "array",
      description: "Each finding that does not block or was on the base already. In the verdict that settles a panel's blocking findings, tmb adds each one the checklist does not mark as holding.",
      items: FINDING_ITEM,
    },
    checklist: {
      type: "array",
      description: "One entry per item of the brief's checklist: item, its number from 1; done, true also when it does not apply; note, one line, required when not done: why, and for a finding a panel reported: what you ran. In the verdict that settles one, a done note opens with holds or does not hold, and one shown neither way is not done; in a panel's answer each is done, its note opening with holds, does not hold or not shown. A pass needs every item done, except as a panel's report or answer.",
      items: {
        type: "object",
        properties: { item: { type: "integer", minimum: 1 }, done: { type: "boolean" }, note: { type: "string", pattern: NOT_BLANK } },
        required: ["item", "done"],
        additionalProperties: false,
      },
    },
  },
  required: ["feature", "commit", "verdict"],
  additionalProperties: false,
};

/** What the reviewer says of one item of the review's checklist: `item` is its number, from 1; `note` says why it is not done. */
export type ReviewItemMark = { item: number; done: boolean; note?: string };

export type ReviewRecordInput = { feature: string; commit: string; verdict: Verdict; blocking?: string[]; notes?: string[]; checklist?: ReviewItemMark[] };

// --- feature_waive ------------------------------------------------------------------------

export const featureWaiveSchema: InputSchema = {
  type: "object",
  properties: {
    feature: FEATURE_FIELD,
    reason: { type: "string", description: "Why the review is waived.", pattern: NOT_BLANK },
  },
  required: ["feature", "reason"],
  additionalProperties: false,
};
