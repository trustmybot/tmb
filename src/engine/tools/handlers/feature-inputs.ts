// The input schemas and result types of the feature branch operations: start, update, list and drop.
import type { PushOutcome } from "./fold.ts";
import { type InputSchema, NOT_BLANK } from "../input.ts";

export type FeatureSummary = {
  id: string;
  name: string;
  baseBranch: string;
  baseCommit: string;
  state: string;
  /** The repo it was cut in, by its name in the workspace; null in a single-repo project. */
  repo: string | null;
  /** The ids of the tasks started on it, oldest first. */
  tasks: string[];
  /** Why it was abandoned; null unless it is. */
  abandonReason: string | null;
  /** The code graph area it belongs to; null for none. */
  area: string | null;
};

/** feature_start's answer: the branch, and a warning when a Feature branch repo had no areas to give it. */
export type FeatureStartResult = FeatureSummary & { warning?: string };

// --- schemas --------------------------------------------------------------------------------

export const featureStartSchema: InputSchema = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "A new git branch name, such as feat/dark-mode.",
      pattern: NOT_BLANK,
    },
    repo: {
      type: "string",
      description: "The repo to cut it in, only in a workspace.",
      pattern: NOT_BLANK,
    },
    // No pattern: the handler checks it against the code graph's areas, which a blank never matches.
    area: { type: "string", description: "Its code graph area." },
  },
  required: ["name"],
  additionalProperties: false,
};

export const featureUpdateSchema: InputSchema = {
  type: "object",
  properties: {
    feature: { type: "string", description: "As feature_list names it.", pattern: NOT_BLANK },
  },
  required: ["feature"],
  additionalProperties: false,
};

export const featureListSchema: InputSchema = {
  type: "object",
  properties: {
    order: { type: "boolean", description: "True for the integration order of the open branches instead." },
    repo: { type: "string", description: "Only branches cut in this repo, by its workspace name; left out, every repo's.", pattern: NOT_BLANK },
  },
  required: [],
  additionalProperties: false,
};

export const featureDropSchema: InputSchema = {
  type: "object",
  properties: {
    feature: { type: "string", description: "As feature_list names it.", pattern: NOT_BLANK },
    reason: {
      type: "string",
      description: "Why: nobody will merge it, or where its work reached the base.",
      pattern: NOT_BLANK,
    },
  },
  required: ["feature", "reason"],
  additionalProperties: false,
};

export type FeatureUpdateResult = {
  feature: string;
  baseBranch: string;
  /** The base branch's commit taken in: origin's, fetched first, unless the local one is ahead of it. */
  base: string;
  /** The feature branch's tip before the step. */
  from: string;
  /** Its tip after: a merge commit, the base itself when the branch had no commit of its own, or `from` when it held the base already. */
  to: string;
  /** `merged`, `fast_forward`, `moved_to_base` when a reopen moved a merged branch with no unmerged work to the base tip, or `none` when the branch held the base already. */
  how: "merged" | "fast_forward" | "moved_to_base" | "none";
  /** The backup push of the moved branch; null when nothing moved. */
  push: PushOutcome | null;
};

export type FeatureDropResult = {
  feature: FeatureSummary;
  /** The branch, kept, with how to delete it; null when git no longer has it. */
  keptBranch: string | null;
};
