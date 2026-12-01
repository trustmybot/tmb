// The input schemas and result types of the feature branch review operations, and summaryOf,
// which turns a recorded review into the summary a result shows.
import type { Actor, Review } from "../../record/index.ts";
import { type LocalMerge, PR_OPEN } from "./common.ts";
import type { MarkResult } from "./marks.ts";
import { type InputSchema, NOT_BLANK } from "../input.ts";

export const VERDICTS = ["pass", "fail"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** The state of a feature branch once the engine has opened its pull request. */
export { PR_OPEN };

export type Finding = { text: string; blocking: boolean };

export type ReviewSummary = {
  id: string;
  verdict: string;
  commit: string | null;
  findings: Finding[];
  by: Actor;
  at: string;
};

/** A waiver of a feature branch's review; `by` is who waived it: the Human, or the planner on the Human's ask. */
export type Waiver = { id: string; feature: string; commit: string; reason: string; by: Actor; at: string };

/** One task's commits on the feature branch, the group a reviewer judges it in. */
export type ReviewGroup = { task: string; title: string; kind: string | null; from: string; to: string };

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
  /** The base branch's commit as tmb last fetched it (the local one when that is ahead), and whether the tip holds it; feature_update brings it in. */
  base: string | null;
  holdsBase: boolean;
  /** Each closed task's commits on the branch, in the order they landed. */
  groups: ReviewGroup[];
  reviews: ReviewSummary[];
  waivers: Waiver[];
  /** Whether a pass or a waiver covers the tip, so the pull request may open. */
  covered: boolean;
  coveredBy: "review" | "waiver" | null;
  prUrl: string | null;
  /** The line a reviewer's start prompt carries. */
  reviewLine: string;
};

export type ReviewRecordResult = { review: ReviewSummary; feature: string; covered: boolean; next: string; mark: MarkResult };
/** A waiver as feature_waive records it, with what became of its mark on GitHub. */
export type WaiveResult = Waiver & { mark: MarkResult };
export type FeaturePrResult = {
  feature: string;
  /** The pull request's address; null in a repo with no remote, where none opens. */
  url: string | null;
  /** Set in a repo with no remote: the branch is ready, and the Human merges it locally with these commands, in `dir`. */
  localMerge: LocalMerge | null;
  base: string;
  tip: string;
  coveredBy: "review" | "waiver";
  push: string;
  /** Whether the base branch's protection requires the mark; null when not known or origin is no GitHub repository. */
  markRequired: boolean | null;
};

function findingsOf(review: Review): Finding[] {
  return review.findings.filter((item): item is Finding => typeof item === "object" && item !== null && typeof (item as Finding).text === "string");
}

export function summaryOf(review: Review): ReviewSummary {
  return { id: review.id, verdict: review.verdict, commit: review.commitSha, findings: findingsOf(review), by: review.createdBy, at: review.createdAt };
}

const FEATURE_FIELD = { type: "string", description: "The feature branch's name, as feature_list shows it.", pattern: NOT_BLANK } as const;

// --- feature_brief ------------------------------------------------------------------------

export const featureBriefSchema: InputSchema = {
  type: "object",
  properties: { feature: FEATURE_FIELD },
  required: ["feature"],
  additionalProperties: false,
};

// --- review_feature ------------------------------------------------------------------------

const FINDING_ITEM = { type: "string", pattern: NOT_BLANK } as const;

export const reviewRecordSchema: InputSchema = {
  type: "object",
  properties: {
    feature: FEATURE_FIELD,
    commit: {
      type: "string",
      description: "The commit you reviewed the branch at: the tip feature_brief showed. A review counts only for that commit.",
      pattern: "^[0-9a-fA-F]{7,64}$",
    },
    verdict: { type: "string", description: "pass when no finding blocks, fail when one does.", enum: VERDICTS },
    blocking: {
      type: "array",
      description: "Each blocking finding: file and line, the concrete failure scenario, and the task it belongs to. A fail names at least one; a pass names none.",
      items: FINDING_ITEM,
    },
    notes: {
      type: "array",
      description: "Each finding that does not block, or that was already on the base, in the same form.",
      items: FINDING_ITEM,
    },
  },
  required: ["feature", "commit", "verdict"],
  additionalProperties: false,
};

export type ReviewRecordInput = { feature: string; commit: string; verdict: Verdict; blocking?: string[]; notes?: string[] };

// --- feature_waive ------------------------------------------------------------------------

export const featureWaiveSchema: InputSchema = {
  type: "object",
  properties: {
    feature: FEATURE_FIELD,
    reason: { type: "string", description: "Why the review is waived, kept in the record.", pattern: NOT_BLANK },
  },
  required: ["feature", "reason"],
  additionalProperties: false,
};

// --- feature_pr ---------------------------------------------------------------------------

export const featurePrSchema: InputSchema = {
  type: "object",
  properties: {
    feature: FEATURE_FIELD,
    title: { type: "string", description: "The pull request's title.", pattern: NOT_BLANK },
    body: { type: "string", description: "The pull request's description; tmb adds how the review went." },
  },
  required: ["feature", "title"],
  additionalProperties: false,
};
