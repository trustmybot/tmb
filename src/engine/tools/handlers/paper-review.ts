// paper_scan and paper_evaluate: the paper review's tools (docs/architecture/PAPER_REVIEW.md section 7).
// Each reads the paper, its registry and its data at one commit through git, writes its files to its
// out folder and returns the summary; no model is called.
import type { Actor, Store } from "../../record/index.ts";
import { evaluatePaper, type PaperEvaluateSummary, type PaperScanSummary, scanPaper, writePaperReview } from "../../paper/index.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";
import { knownBase, noBaseBranch } from "./feature-branches.ts";

const COMMON_PROPERTIES = {
  repo: {
    type: "string",
    description: "The repo of the paper by its workspace name (settings_get lists them); needed only in a workspace of several repos.",
    pattern: NOT_BLANK,
  },
  commit: { type: "string", description: "The commit, branch or tag to read; default the base branch's tip.", pattern: NOT_BLANK },
  paper: { type: "string", description: "Repo path of the paper's Markdown file, read at commit.", pattern: NOT_BLANK },
  registry: { type: "string", description: "Repo path of the claim registry, read at commit; default claims.json in the paper's folder.", pattern: NOT_BLANK },
  vocabulary: {
    type: "string",
    description: "Repo path of a keys file, as rules_scan's: a markdown table headed | key | aliases | retired |. With it, retired names in the paper are findings.",
    pattern: NOT_BLANK,
  },
  out: { type: "string", description: "Folder to write to, from the repo; default .tmb/paper-review/<commit's first 8>/.", pattern: NOT_BLANK },
} as const;

export const paperScanSchema: InputSchema = {
  type: "object",
  properties: { ...COMMON_PROPERTIES },
  required: ["paper"],
  additionalProperties: false,
};

export const paperEvaluateSchema: InputSchema = {
  type: "object",
  properties: {
    ...COMMON_PROPERTIES,
    since: { type: "string", description: "The out folder of an earlier paper_evaluate, from the repo: the summary and report list the claims changed, added or removed since.", pattern: NOT_BLANK },
  },
  required: ["paper"],
  additionalProperties: false,
};

type Named = { repo?: string; commit?: string; paper: string; registry?: string; vocabulary?: string; out?: string; since?: string };

function targetOf(store: Store, context: OperationContext, named: Named, cutting: string): { dir: string; commit: string } {
  const target = resolveRepo(store, context.projectDir, named.repo);
  if (named.commit !== undefined) return { dir: target.dir, commit: named.commit };
  if (target.baseBranch === null) throw new HandlerError("refused", noBaseBranch(target.name));
  return { dir: target.dir, commit: knownBase(target.dir, target.baseBranch, cutting) };
}

export function paperScan(store: Store, _actor: Actor, input: unknown, context: OperationContext): PaperScanSummary {
  const named = validateInput<Named>("paper_scan", paperScanSchema, input);
  const { dir, commit } = targetOf(store, context, named, "the paper scan");
  const result = scanPaper({ dir, commit, paper: named.paper, registry: named.registry, vocabulary: named.vocabulary, out: named.out });
  writePaperReview(dir, result);
  return result.summary;
}

export function paperEvaluate(store: Store, _actor: Actor, input: unknown, context: OperationContext): PaperEvaluateSummary {
  const named = validateInput<Named>("paper_evaluate", paperEvaluateSchema, input);
  const { dir, commit } = targetOf(store, context, named, "the paper evaluation");
  const result = evaluatePaper({ dir, commit, paper: named.paper, registry: named.registry, vocabulary: named.vocabulary, out: named.out, since: named.since });
  writePaperReview(dir, result);
  return result.summary;
}
