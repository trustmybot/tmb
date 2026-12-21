// branching_strategy_scan: reads one repo's branching facts and recommends a preset, the built preset
// that stands in for it and the axes it differs on; the planner stores the built one as branching_strategy with settings_set.
import { ghApi, githubGuardsOf, githubRepoOf } from "../../platform/index.ts";
import { MARK_CONTEXT } from "./marks.ts";
import type { Actor, Store } from "../../record/index.ts";
import { resolveRepo, scanWorkflow, type WorkflowEvidence, type WorkflowRecommendation } from "../../workspace/index.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";

// --- branching_strategy_scan --------------------------------------------------------------------

export const branchingStrategyScanSchema: InputSchema = {
  type: "object",
  properties: {
    repo: {
      type: "string",
      description: "The repo to scan by its workspace name (settings_get lists them); needed only in a workspace of several repos.",
      pattern: NOT_BLANK,
    },
  },
  required: [],
  additionalProperties: false,
};

type ReviewProtection = { status: "required" | "not required" } | { status: "unknown"; reason: string };

export type BranchingStrategyScanResult = { reviewProtection: ReviewProtection; repo: string; evidence: WorkflowEvidence } & WorkflowRecommendation;

export function branchingStrategyScan(store: Store, _actor: Actor, input: unknown, context: OperationContext): BranchingStrategyScanResult {
  const { repo } = validateInput<{ repo?: string }>("branching_strategy_scan", branchingStrategyScanSchema, input);
  const target = resolveRepo(store, context.projectDir, repo);
  let reviewProtection: ReviewProtection;
  const github = githubRepoOf(target.dir);
  if (github === null) reviewProtection = { status: "unknown", reason: "origin names no GitHub repository" };
  else if (target.baseBranch === null) reviewProtection = { status: "unknown", reason: "no base branch is set" };
  else {
    const answer = githubGuardsOf((dir, remote, endpoint) => ghApi(dir, remote, "GET", endpoint), target.dir, github, target.baseBranch, MARK_CONTEXT);
    reviewProtection = "unknown" in answer ? { status: "unknown", reason: answer.unknown }
      : answer.unknownStatus !== undefined ? { status: "unknown", reason: answer.unknownStatus }
      : { status: answer.guards.statusCheck ? "required" : "not required" };
  }
  return { repo: target.name ?? ".", ...scanWorkflow(target.dir), reviewProtection };
}
