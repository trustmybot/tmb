// settings_workflow_scan: reads one repo's branching facts and recommends a workflow preset, the
// built preset it maps to and the review mode that one stores, for onboarding's workflow card.
import type { Actor, Store } from "../../record/index.ts";
import { resolveRepo, scanWorkflow, type WorkflowEvidence, type WorkflowRecommendation } from "../../workspace/index.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";

// --- settings_workflow_scan --------------------------------------------------------------------

export const workflowScanSchema: InputSchema = {
  type: "object",
  properties: {
    repo: {
      type: "string",
      description: "In a workspace of several repos, the repo to scan, by its name in the workspace (settings_get lists them); required there. Omit it in a project of one repo.",
      pattern: NOT_BLANK,
    },
  },
  required: [],
  additionalProperties: false,
};

export type WorkflowScanResult = { repo: string; evidence: WorkflowEvidence } & WorkflowRecommendation;

export function workflowScan(store: Store, _actor: Actor, input: unknown, context: OperationContext): WorkflowScanResult {
  const { repo } = validateInput<{ repo?: string }>("settings_workflow_scan", workflowScanSchema, input);
  const target = resolveRepo(store, context.projectDir, repo);
  return { repo: target.name ?? ".", ...scanWorkflow(target.dir) };
}
