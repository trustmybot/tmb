// `tmb issue`: list and show issues. The planner records and changes them, with its tools.
import type { Comment, Issue, IssueDetail, IssueList, IssueProgress, IssueSummary } from "../../engine/index.ts";
import { listed, only, parseWithJson, UsageError } from "../program/index.ts";
import { JSON_NOTE, RecordCommand, type RecordRequest, who } from "./record.ts";

export class IssueCommand extends RecordCommand {
  readonly name = "issue";
  readonly summary = "List and show issues";
  readonly listing = listed("Work");
  override readonly actions = ["list", "show"] as const;

  usage(): string {
    return `  tmb issue list [--state open|closed|all] [--limit <n>] [--offset <n>] [--repo <name>] [--milestone <title>]
                            List issues, newest first: the open ones unless --state
                            names others, one page at a time; --repo keeps one repo's,
                            --milestone those in the milestone of that title
  tmb issue show <id>       Show an issue with its notes and decisions
${JSON_NOTE}`;
  }

  protected parse(args: readonly string[]): RecordRequest {
    const [action, ...rest] = args;
    switch (action) {
      case "list": {
        const { values, positionals } = parseWithJson(rest, {
          state: { type: "string" },
          limit: { type: "string" },
          offset: { type: "string" },
          repo: { type: "string" },
          milestone: { type: "string" },
        });
        if (positionals.length > 0) throw new UsageError(`issue list takes no arguments, got ${positionals.join(" ")}`);
        const input = { state: values.state, limit: count(values.limit, "--limit"), offset: count(values.offset, "--offset"), repo: values.repo, milestone: values.milestone };
        return { operation: "issue_list", input, json: values.json === true, format: formatList };
      }
      case "show": {
        const { values, positionals } = parseWithJson(rest, {});
        return { operation: "issue_get", input: { id: only(positionals, "issue id") }, json: values.json === true, format: formatDetail };
      }
      default:
        throw this.actionError(action);
    }
  }
}

function issueLine(issue: IssueSummary | Issue): string {
  return `${issue.id}  ${(issue.status ?? issue.state).padEnd(11)}  ${issue.title}${issue.milestone ? `  [${issue.milestone}]` : ""}`;
}

function count(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new UsageError(`${flag} takes a whole number, got ${value}`);
  return Number(value);
}

function formatList({ issues, total, nextOffset }: IssueList): string {
  const lines = issues.length === 0 ? ["No issues."] : issues.map(issueLine);
  if (nextOffset !== undefined) lines.push(`…and ${total - nextOffset} more; run it again with --offset ${nextOffset} for the next ones.`);
  return lines.join("\n");
}

function commentLine(comment: Comment): string {
  return `- ${comment.createdAt} ${comment.kind} by ${who(comment.createdBy)} (${comment.id}):\n  ${comment.body.replace(/\n/g, "\n  ")}`;
}

function formatDetail({ issue, comments, newestDecision, intent, progress }: IssueDetail): string {
  const lines = [issueLine(issue), `Created by ${who(issue.createdBy)} at ${issue.createdAt}; updated ${issue.updatedAt}.`];
  if (issue.body.trim() !== "") lines.push("", issue.body.trimEnd());
  if (intent.parents.length > 0) lines.push("", "Parents, nearest first:", ...intent.parents.flatMap(parentLines));
  lines.push("", ...progressLines(progress));
  if (newestDecision) lines.push("", `Newest decision: ${newestDecision.body}`);
  if (comments.length > 0) lines.push("", "Comments, oldest first:", ...comments.map(commentLine));
  return lines.join("\n");
}

/** A parent's title, the first line of its body, and the first line of each of its decisions, oldest first: an earlier decision holds until a later one replaces it. */
function parentLines({ id, ref, title, state, body, decisions }: IssueDetail["intent"]["parents"][number]): string[] {
  const lines = [`- ${title} (${ref ?? id}, ${state})`];
  const constraint = firstLine(body);
  if (constraint !== "") lines.push(`  ${constraint}`);
  if (decisions.length === 0) return [...lines, "  No decisions."];
  return [...lines, "  Decisions, oldest first:", ...decisions.map((decision) => `  - ${firstLine(decision.body)}`)];
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/, 1)[0]!.trim();
}

/** The issue's delivery and its outcomes as two blocks, then its next action: a task count is never acceptance. */
function progressLines({ delivery, outcomes, ambiguity, acceptance, nextAction }: IssueProgress): string[] {
  const { done, inProgress, inReview, approved, failed, abandoned } = delivery.tasks;
  const counts = `Tasks: ${done} done, ${inProgress} in progress, ${inReview} in review, ${approved} approved, ${failed} failed, ${abandoned} abandoned.`;
  const merged = delivery.merged ? "Its work is merged into the base branch." : "Its work is not all merged into the base branch.";
  const items = (outcomes ?? []).map((outcome) => `- ${outcome.status}: ${outcome.evidence}`);
  const flagged = ambiguity === null ? [] : [`  Ambiguity: ${ambiguity}.`];
  return [
    "Delivery:",
    `  ${counts}`,
    `  ${merged}`,
    "",
    "Outcomes, as recorded in the issue body (not verified acceptance):",
    `  ${capitalized(acceptance)}.`,
    ...flagged,
    ...items.map((item) => `  ${item}`),
    "",
    `Next action: ${nextAction}.`,
  ];
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
