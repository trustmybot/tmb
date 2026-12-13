// rules_scan: the mechanical part of the rules-check audit, in code. Reads the pages in scope at one
// commit through git, writes the scan's files to its out folder and returns the summary.
import path from "node:path";
import type { Actor, Store } from "../../record/index.ts";
import { mergeRules, type RulesMergeSummary, type RulesScanSummary, scanRules, writeRulesScan } from "../../rules/index.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";
import { knownBase, noBaseBranch } from "./feature-branches.ts";
import { rulesRecordOf, toolCatalogOf } from "./rules-record.ts";

// --- rules_scan ---------------------------------------------------------------------------------

export const rulesScanSchema: InputSchema = {
  type: "object",
  properties: {
    repo: {
      type: "string",
      description: "The repo to scan by its workspace name (settings_get lists them); needed only in a workspace of several repos.",
      pattern: NOT_BLANK,
    },
    commit: { type: "string", description: "The commit, branch or tag to read; default the base branch's tip.", pattern: NOT_BLANK },
    paths: {
      type: "array",
      description: "Path globs of the pages to scan; ** crosses folders, * stays in one. Default every tracked .md file but CHANGELOG*.",
      items: { type: "string", pattern: NOT_BLANK },
    },
    vocabulary: {
      type: "string",
      description:
        "Repo path of the keys file, read at commit: a markdown table headed | key | aliases | retired |, one key per row, aliases and retired names comma-separated. Each maps to its key.",
      pattern: NOT_BLANK,
    },
    examples: {
      type: "array",
      description: "Globs of the pages whose backticked paths are examples: there only markdown links are checked. Default prompts/**, **/SKILL.md, **/ROLE.md, **/references/**.",
      items: { type: "string", pattern: NOT_BLANK },
    },
    out: { type: "string", description: "Folder to write to, from the repo; default .tmb/rules-check/<commit's first 8>/.", pattern: NOT_BLANK },
  },
  required: [],
  additionalProperties: false,
};

/** The base branch's tip, the commit both tools read when none is named. */
function baseTip(target: ReturnType<typeof resolveRepo>, cutting: string): string {
  if (target.baseBranch === null) throw new HandlerError("refused", noBaseBranch(target.name));
  return knownBase(target.dir, target.baseBranch, cutting);
}

export function rulesScan(store: Store, _actor: Actor, input: unknown, context: OperationContext): RulesScanSummary {
  const named = validateInput<{ repo?: string; commit?: string; paths?: string[]; vocabulary?: string; examples?: string[]; out?: string }>("rules_scan", rulesScanSchema, input);
  const target = resolveRepo(store, context.projectDir, named.repo);
  const commit = named.commit ?? baseTip(target, "the rules scan");
  const result = scanRules({ dir: target.dir, commit, paths: named.paths, vocabulary: named.vocabulary, examples: named.examples, out: named.out, tools: toolCatalogOf(context, "rules_scan"), record: rulesRecordOf(store) });
  writeRulesScan(target.dir, result);
  return result.summary;
}

// --- rules_merge --------------------------------------------------------------------------------

export const rulesMergeSchema: InputSchema = {
  type: "object",
  properties: {
    repo: {
      type: "string",
      description: "The repo to scan by its workspace name (settings_get lists them); needed only in a workspace of several repos.",
      pattern: NOT_BLANK,
    },
    out: { type: "string", description: "The rules_scan out folder, from the repo; default .tmb/rules-check/<base branch tip's first 8>/.", pattern: NOT_BLANK },
  },
  required: [],
  additionalProperties: false,
};

export function rulesMerge(store: Store, _actor: Actor, input: unknown, context: OperationContext): RulesMergeSummary {
  const named = validateInput<{ repo?: string; out?: string }>("rules_merge", rulesMergeSchema, input);
  const target = resolveRepo(store, context.projectDir, named.repo);
  const out = named.out ?? path.posix.join(".tmb", "rules-check", baseTip(target, "the rules merge").slice(0, 8));
  if (path.resolve(target.dir, out) === path.resolve(target.dir)) throw new HandlerError("invalid_input", "out must be the rules_scan out folder, not the repo itself");
  return mergeRules(target.dir, out);
}
