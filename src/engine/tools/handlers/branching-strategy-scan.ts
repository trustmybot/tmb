// branching_strategy_scan: reads one repo's branching facts and recommends a preset, the built preset
// that stands in for it and the axes it differs on; the planner stores the built one as branching_strategy with settings_set.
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

export type BranchingStrategyScanResult = { repo: string; evidence: WorkflowEvidence } & WorkflowRecommendation;

export function branchingStrategyScan(store: Store, _actor: Actor, input: unknown, context: OperationContext): BranchingStrategyScanResult {
  const { repo } = validateInput<{ repo?: string }>("branching_strategy_scan", branchingStrategyScanSchema, input);
  const target = resolveRepo(store, context.projectDir, repo);
  return { repo: target.name ?? ".", ...scanWorkflow(target.dir) };
}
