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
  /** Why it was dropped; null unless it is. */
  dropReason: string | null;
};

// --- schemas --------------------------------------------------------------------------------

export const featureStartSchema: InputSchema = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "The feature branch's name, a valid git branch name that no branch has yet, such as feat/dark-mode.",
      pattern: NOT_BLANK,
    },
    repo: {
      type: "string",
      description: "In a workspace of several repos, the repo to cut it in, by its name in the workspace (settings_get lists them). Omit it in a project of one repo.",
      pattern: NOT_BLANK,
    },
  },
  required: ["name"],
  additionalProperties: false,
};

export const featureUpdateSchema: InputSchema = {
  type: "object",
  properties: {
    feature: { type: "string", description: "The feature branch's name, as feature_list shows it.", pattern: NOT_BLANK },
  },
  required: ["feature"],
  additionalProperties: false,
};

export const featureListSchema: InputSchema = { type: "object", properties: {}, required: [], additionalProperties: false };

export const featureDropSchema: InputSchema = {
  type: "object",
  properties: {
    feature: { type: "string", description: "The feature branch's name, as feature_list shows it.", pattern: NOT_BLANK },
    reason: {
      type: "string",
      description: "Why the feature branch is dropped: nobody will merge it, or its work reached the base branch another way (say where).",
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
  /** `merged`, `fast_forward`, or `none` when the branch held the base already. */
  how: "merged" | "fast_forward" | "none";
  /** The backup push of the moved branch; null when nothing moved. */
  push: PushOutcome | null;
};

export type FeatureDropResult = {
  feature: FeatureSummary;
  /** The branch, kept, with how to delete it; null when git no longer has it. */
  keptBranch: string | null;
};
