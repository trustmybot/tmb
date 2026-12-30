// `tmb issue`: list and show issues. The planner records and changes them, with its tools.
import { type Comment, type IssueDetail, type IssueList, type IssueProgress, isPullRequestDetail, type PullRequest, type PullRequestDetail, type PullRequestReview, runningName, type Shown, type ShownIssue, type ShownSummary, type Store } from "../../engine/index.ts";
import { count, listed, only, parseWithJson, UsageError } from "../program/index.ts";
import { displayTitle, issueReference, JSON_NOTE, RecordCommand, type RecordRequest, who } from "./record.ts";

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
  tmb issue show <id>       Show an issue with its notes and decisions, or a pull
                            request the record holds with its reviews and comments;
                            <id> is a record ID or owner/repo#N
                            Find local IDs with ${runningName()} issue list --json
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
        return { operation: "issue_get", input: { id: only(positionals, "issue or pull request id") }, json: values.json === true, format: formatDetail };
      }
      default:
        throw this.actionError(action);
    }
  }
}

/** What stands in place of a stranger's words: who wrote them, that account's role and the link. */
export function leftOut(what: "title" | "text", { remoteAuthor, authorAssociation }: { remoteAuthor?: string | null; authorAssociation?: string | null }, link: string | null | undefined): string {
  return `(${what} left out: written by ${remoteAuthor ?? "an unnamed account"}, ${authorAssociation ?? "unknown"}${link ? `, ${link}` : ""})`;
}

function issueLine(issue: ShownSummary | ShownIssue): string {
  const title = issue.textWithheld === undefined ? displayTitle(issue.title, "Untitled issue") : leftOut("title", issue, null);
  const address = issue.remoteUrl ?? issue.ref;
  return `${title}  ${issue.status ?? issue.state}${issue.milestone ? `  [${displayTitle(issue.milestone, "Untitled milestone")}]` : ""}${address ? `  ${address}` : ""}`;
}

function formatList({ issues, total, nextOffset }: IssueList): string {
  const lines = issues.length === 0 ? ["No issues."] : issues.map(issueLine);
  if (nextOffset !== undefined) lines.push(`…and ${total - nextOffset} more; run it again with --offset ${nextOffset} for the next ones.`);
  return lines.join("\n");
}

/** A comment's writer: the remote account and its role there for one mirrored from the remote, else who recorded it. */
function commentLine(comment: Shown<Comment>): string {
  const by = comment.remoteAuthor === null && comment.textWithheld === undefined ? who(comment.createdBy) : `${remoteWriter(comment.remoteAuthor, comment.authorAssociation)} on the remote`;
  return `- ${comment.createdAt} ${comment.kind} by ${by}${comment.author === undefined ? "" : `, author ${comment.author}`}${comment.url && comment.textWithheld === undefined ? ` (${comment.url})` : ""}:\n  ${(comment.textWithheld === undefined ? comment.body : leftOut("text", comment, comment.url)).replace(/\n/g, "\n  ")}`;
}

/** A remote account with its role there; `an unnamed account` when the remote names none. */
function remoteWriter(login: string | null | undefined, role: string | null | undefined): string {
  return `${login ?? "an unnamed account"}${role ? ` (${role})` : ""}`;
}

function formatDetail(detail: IssueDetail | PullRequestDetail, store: Store): string {
  if (isPullRequestDetail(detail)) return formatPullRequestDetail(detail);
  const { issue, comments, newestDecision, intent, progress, pullRequests = [], pullRequestReviews = [] } = detail;
  const lines = [issueLine(issue), `Created by ${who(issue.createdBy)} at ${issue.createdAt}; updated ${issue.updatedAt}.`, ...(issue.author === undefined ? [] : [`Author: ${issue.author}.`]), ...remoteIssueLines(issue, store)];
  if (issue.textWithheld !== undefined) lines.push("", issue.textWithheld);
  if (issue.body.trim() !== "") lines.push("", issue.body.trimEnd());
  if (intent.parents.length > 0) lines.push("", "Parents, nearest first:", ...intent.parents.flatMap(parentLines));
  lines.push("", ...progressLines(progress));
  if (pullRequests.length > 0) lines.push("", "Pull requests, newest first:", ...pullRequests.flatMap((each) => pullRequestLines(each, pullRequestReviews)));
  if (newestDecision) lines.push("", `Newest decision${newestDecision.author === undefined ? "" : ` by ${newestDecision.author}`}: ${newestDecision.body}`);
  if (comments.length > 0) lines.push("", "Comments, oldest first:", ...comments.map(commentLine));
  return lines.join("\n");
}

/** What the remote says of a mirrored issue, one line per fact it gave; none for a local issue. */
function remoteIssueLines(issue: ShownIssue, store: Store): string[] {
  const lines: string[] = [];
  if (issue.remoteAuthor !== undefined) lines.push(`Opened by ${remoteWriter(issue.remoteAuthor, issue.authorAssociation)} on the remote.`);
  if (issue.pinned === true) lines.push("Pinned.");
  if (issue.pinnedComment === true) lines.push("A comment is pinned on it.");
  if (issue.locked === true) lines.push(issue.lockReason === undefined ? "Locked." : `Locked: ${issue.lockReason}.`);
  const duplicateOf = issue.links.filter((link) => link.kind === "duplicate_of" && link.issueId === issue.id).map((link) => issueReference(store, link.targetId));
  if (duplicateOf.length > 0) lines.push(`Duplicate of ${duplicateOf.join(", ")}.`);
  if (issue.linkedBranches !== undefined) lines.push(`Linked branches: ${issue.linkedBranches.join(", ")}.`);
  if (issue.reactions !== undefined) lines.push(`Reactions: ${reactionsText(issue.reactions)}.`);
  return lines;
}

const reactionsText = (reactions: Record<string, number>): string => Object.entries(reactions).map(([name, count]) => `${name} ${count}`).join(", ");

/** A pull request's lines: its address, state and title, then each fact the remote gave, then its reviews among `reviews`, in the order given. */
function pullRequestLines(pullRequest: Shown<PullRequest>, reviews: readonly Shown<PullRequestReview>[], withText = false): string[] {
  const { url, state, draft, title, commits, additions, deletions, changedFiles, mergeAsLastRead, checks, reactions } = pullRequest;
  const lines = [`- ${url}  ${state}${draft ? ", draft" : ""}${pullRequest.textWithheld !== undefined ? `  ${leftOut("title", pullRequest, null)}` : title === undefined ? "" : `  ${displayTitle(title, "Untitled pull request")}`}`];
  if (pullRequest.remoteAuthor !== undefined) lines.push(`  Opened by ${remoteWriter(pullRequest.remoteAuthor, pullRequest.authorAssociation)} on the remote.`);
  const size = [
    ...(commits === undefined ? [] : [`${commits} commits`]),
    ...(additions === undefined ? [] : [`${additions} additions`]),
    ...(deletions === undefined ? [] : [`${deletions} deletions`]),
    ...(changedFiles === undefined ? [] : [`${changedFiles} changed files`]),
  ];
  if (size.length > 0) lines.push(`  Size: ${size.join(", ")}.`);
  if (mergeAsLastRead !== undefined) lines.push(`  Merge state as last read: ${[mergeAsLastRead.mergeable, mergeAsLastRead.state].filter((word) => word !== undefined).join(", ")}.`);
  if (checks !== undefined) lines.push(`  Checks: ${checks}.`);
  if (pullRequest.locked === true) lines.push(pullRequest.lockReason === undefined ? "  Locked." : `  Locked: ${pullRequest.lockReason}.`);
  if (reactions !== undefined) lines.push(`  Reactions: ${reactionsText(reactions)}.`);
  const own = reviews.filter((review) => review.pullRequestId === pullRequest.id);
  if (own.length > 0) lines.push("  Reviews, newest first:", ...own.flatMap((review) => reviewLine(review, withText)));
  return lines;
}

/** A review's reviewer, role, verdict and time; with `withText`, its text below. */
function reviewLine({ remoteAuthor, authorAssociation, state, submittedAt, body, url, textWithheld }: Shown<PullRequestReview>, withText: boolean): string[] {
  const line = `  - ${remoteWriter(remoteAuthor, authorAssociation)}: ${state}${submittedAt === undefined ? ", not submitted" : ` at ${submittedAt}`}${url && textWithheld === undefined ? ` (${url})` : ""}`;
  if (withText && textWithheld !== undefined) return [`${line}:`, `    ${leftOut("text", { remoteAuthor, authorAssociation }, url)}`];
  return withText && body !== undefined ? [`${line}:`, `    ${body.trimEnd().replace(/\n/g, "\n    ")}`] : [line];
}

/** A pull request read by itself: the notice for text written on the remote, its facts and reviews, its text, its commits and its comments. */
function formatPullRequestDetail({ pullRequest, pullRequestCommits = [], pullRequestReviews = [], pullRequestComments = [], untrusted }: PullRequestDetail): string {
  const lines = ["Pull request:", ...pullRequestLines(pullRequest, pullRequestReviews, true)];
  if (pullRequest.textWithheld !== undefined) lines.push("", pullRequest.textWithheld);
  if (pullRequest.body !== undefined && pullRequest.body.trim() !== "") lines.push("", pullRequest.body.trimEnd());
  const commits = pullRequestCommits.flatMap((each) => each.commits);
  if (commits.length > 0) lines.push("", "Commits, oldest first:", ...commits.map((commit) => `- ${commit}`));
  if (pullRequestComments.length > 0) lines.push("", "Comments, newest first:", ...pullRequestComments.map(commentLine));
  if (untrusted !== undefined) lines.push("", untrusted);
  return lines.join("\n");
}

/** A parent's title, the first line of its body, and the first line of each of its decisions, oldest first: an earlier decision holds until a later one replaces it. */
function parentLines(parent: IssueDetail["intent"]["parents"][number]): string[] {
  const { ref, title, state, body, decisions } = parent;
  const lines = [`- ${parent.textWithheld === undefined ? displayTitle(title, "Untitled issue") : leftOut("title", parent, null)} (${ref ? `${ref}, ` : ""}${state})${parent.remoteUrl ? `  ${parent.remoteUrl}` : ""}`];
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
  const items = (outcomes ?? []).map((outcome) => `- ${outcome.status}${outcome.evidence === "" ? "" : `: ${outcome.evidence}`}`);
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
