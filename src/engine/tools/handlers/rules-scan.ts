// rules_scan: the mechanical part of the rules-check audit, in code. Reads the pages in scope at one
// commit through git, writes the scan's files to its out folder and returns the summary.
import type { Actor, Store } from "../../record/index.ts";
import { type RecordEntry, type RulesRecord, type RulesScanSummary, scanRules, writeRulesScan } from "../../rules/index.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { servedCodeGraphToolNames } from "./code-graph-passthrough.ts";
import type { OperationContext } from "./common.ts";
import { knownBase, noBaseBranch } from "./feature-branches.ts";
import { inputFieldsOf, isToolName, OPERATIONS } from "./operation-table.ts";

// --- rules_scan ---------------------------------------------------------------------------------

export const rulesScanSchema: InputSchema = {
  type: "object",
  properties: {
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
    out: { type: "string", description: "Folder to write to, from the repo; default .tmb/rules-check/<commit's first 8>/.", pattern: NOT_BLANK },
  },
  required: [],
  additionalProperties: false,
};

/** Tool-name prefixes, as the prompt lint reads them: a backticked name with one that is not a tool is reported. */
const TOOL_PREFIXES = ["graph_", "code_graph_", "task_", "feature_", "issue_", "settings_", "run_", "team_role_", "skill_eval", "feedback_", "check_dry_run", "branching_strategy_", "rules_"];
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

export function rulesScan(store: Store, _actor: Actor, input: unknown, context: OperationContext): RulesScanSummary {
  const named = validateInput<{ commit?: string; paths?: string[]; vocabulary?: string; out?: string }>("rules_scan", rulesScanSchema, input);
  const target = resolveRepo(store, context.projectDir, undefined);
  let commit = named.commit;
  if (commit === undefined) {
    if (target.baseBranch === null) throw new HandlerError("refused", noBaseBranch(target.name));
    commit = knownBase(target.dir, target.baseBranch, "the rules scan");
  }
  const names = [...Object.keys(OPERATIONS), ...servedCodeGraphToolNames()];
  const tools = { isToolName, prefixes: TOOL_PREFIXES, inputFields: new Set(names.flatMap(inputFieldsOf)) };
  const result = scanRules({ dir: target.dir, commit, paths: named.paths, vocabulary: named.vocabulary, out: named.out, tools, record: recordOf(store) });
  writeRulesScan(target.dir, result);
  return result.summary;
}
