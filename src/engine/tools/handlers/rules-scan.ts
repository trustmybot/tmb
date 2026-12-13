// rules_scan: the mechanical part of the rules-check audit, in code. Reads the pages in scope at one
// commit through git, writes the scan's files to its out folder and returns the summary.
import path from "node:path";
import type { Actor, Store } from "../../record/index.ts";
import { mergeRules, type RecordEntry, type RulesMergeSummary, type RulesRecord, type RulesScanSummary, scanRules, type ToolCatalog, writeRulesScan } from "../../rules/index.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { servedCodeGraphToolNames } from "./code-graph-passthrough.ts";
import type { OperationContext } from "./common.ts";
import { knownBase, noBaseBranch } from "./feature-branches.ts";
import { inputFieldsOf, isToolName, OPERATIONS } from "./operation-table.ts";
import { provideDocReviewSources } from "./task-close.ts";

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

/** Tool-name prefixes, as the prompt lint reads them, plus the former ones no current tool shares (docs/reference/README.md's former names), so a retired tool name such as discussion_append is reported. */
const TOOL_PREFIXES = ["graph_", "code_graph_", "task_", "feature_", "issue_", "settings_", "run_", "team_role_", "skill_eval", "feedback_", "check_", "branching_strategy_", "rules_", "discussion_", "onboard_"];
const REFERENCE = /^(?:([\w.-]+\/[\w.-]+))?#(\d+)$/;

/** The record as the scan reads it: issues by the references pages cite, their state at a time, and their decisions and notes. */
function recordOf(store: Store): RulesRecord {
  return {
    issueOf(ref) {
      const found = REFERENCE.exec(ref);
      if (found === null) return null;
      const wanted = found[1] === undefined ? null : `${found[1]}#${found[2]}`.toLowerCase();
      const ids = new Set(
        store.mirror
          .issuesNumbered(Number(found[2]))
          .filter((row) => {
            const held = store.getIssue(row.id)?.ref ?? null;
            return held !== null && (wanted === null || held.toLowerCase() === wanted);
          })
          .map((row) => row.id),
      );
      return ids.size === 1 ? [...ids][0]! : null;
    },
    refOf: (issueId) => store.getIssue(issueId)?.ref ?? null,
    closedAt(issueId, at) {
      const cutoff = Date.parse(at);
      let closedAt: string | null = null;
      for (const event of store.history(issueId)) {
        if (event.recordId !== issueId || Date.parse(event.at) > cutoff) continue;
        if (event.data.state === "closed") closedAt = event.at;
        else if (event.data.state === "open") closedAt = null;
      }
      return closedAt;
    },
    entries: (issueId) =>
      store
        .listComments(issueId)
        .filter((comment): comment is typeof comment & { kind: RecordEntry["kind"] } => comment.kind === "decision" || comment.kind === "note")
        .map((comment) => ({ id: comment.id, kind: comment.kind, body: comment.body, createdAt: comment.createdAt })),
  };
}

/** tmb's tools as the scan's unknown-tool check reads them: every tool's name and input field. */
function toolCatalog(): ToolCatalog {
  const names = [...Object.keys(OPERATIONS), ...servedCodeGraphToolNames()];
  return { isToolName, prefixes: TOOL_PREFIXES, inputFields: new Set(names.flatMap(inputFieldsOf)) };
}

provideDocReviewSources((store) => ({ tools: toolCatalog(), record: recordOf(store) }));

/** The base branch's tip, the commit both tools read when none is named. */
function baseTip(target: ReturnType<typeof resolveRepo>, cutting: string): string {
  if (target.baseBranch === null) throw new HandlerError("refused", noBaseBranch(target.name));
  return knownBase(target.dir, target.baseBranch, cutting);
}

export function rulesScan(store: Store, _actor: Actor, input: unknown, context: OperationContext): RulesScanSummary {
  const named = validateInput<{ repo?: string; commit?: string; paths?: string[]; vocabulary?: string; examples?: string[]; out?: string }>("rules_scan", rulesScanSchema, input);
  const target = resolveRepo(store, context.projectDir, named.repo);
  const commit = named.commit ?? baseTip(target, "the rules scan");
  const result = scanRules({ dir: target.dir, commit, paths: named.paths, vocabulary: named.vocabulary, examples: named.examples, out: named.out, tools: toolCatalog(), record: recordOf(store) });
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
