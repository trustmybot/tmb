// Truest mode's tool inputs and answers: the input schemas and result types of task_review,
// task_waive.
import type { LocalMerge } from "./common.ts";
import { type InputSchema, NOT_BLANK, RECORD_ID } from "../input.ts";
import type { MarkResult } from "./marks.ts";
import type { ReviewSummary, Verdict } from "./review-inputs.ts";
import type { TaskWaiver } from "./truest-coverage.ts";

// --- task_review --------------------------------------------------------------------------

const FINDING_ITEM = { type: "string", pattern: NOT_BLANK } as const;

export const taskReviewSchema: InputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The task's id, from your prompt's review_task=<id> line.", pattern: RECORD_ID },
    commit: {
      type: "string",
      description: "The commit you reviewed, as its brief shows it.",
      pattern: "^[0-9a-fA-F]{7,64}$",
    },
    verdict: { type: "string", description: "pass when no finding blocks, fail when one does.", enum: ["pass", "fail"] },
    blocking: {
      type: "array",
      description: "Each blocking finding: file and line and the concrete failure. A fail names one or more; a pass none.",
      items: FINDING_ITEM,
    },
    notes: { type: "array", description: "Each finding that does not block or was on the base already.", items: FINDING_ITEM },
  },
  required: ["id", "commit", "verdict"],
  additionalProperties: false,
};

export type TaskReviewResult = { review: ReviewSummary; task: string; state: string; covered: boolean; next: string; localMerge: LocalMerge | null; mark: MarkResult };
/** A waiver as task_waive records it, with what became of its mark on GitHub. */
export type TaskWaiveResult = TaskWaiver & { mark: MarkResult; next: string; localMerge: LocalMerge | null };

export type TaskReviewInput = { id: string; commit: string; verdict: Verdict; blocking?: string[]; notes?: string[] };

// --- task_waive ---------------------------------------------------------------------------

export const taskWaiveSchema: InputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The task's id.", pattern: RECORD_ID },
    reason: { type: "string", description: "Why the review is waived.", pattern: NOT_BLANK },
  },
  required: ["id", "reason"],
  additionalProperties: false,
};
