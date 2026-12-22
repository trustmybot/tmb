// `tmb issue`: list and show issues, and publish a local one to its repo's remote, or a note or a
// decision as a comment on its published issue. The planner records and changes them, with its
// tools; publishing is the Human's own step, with no tool (trustmybot/tmb#409).
import { bareIdRefusal, type Comment, findBareIds, type Issue, type IssueDetail, type IssueList, type IssueProgress, type IssueSummary, issueRemoteOf, issueRepoOf, OPEN_ISSUE_STATUSES, openProjectStore, projectRootOf, readSettings, repoDirOf, type Store } from "../../engine/index.ts";
import { type Ask, askThroughGh, createComment, createIssue, type Send, sendThroughGh, writeIssue } from "../../syncer/index.ts";
import { HUMAN, listed, only, parseWithJson, UsageError } from "../program/index.ts";
import { cannotOpenLine, JSON_NOTE, RecordCommand, type RecordContext, type RecordRequest, who } from "./record.ts";

/** The way to a repo's remote through `gh`, run in the repo's folder; tests pass their own. */
export type GhFor = (dir: string) => { ask: Ask; send: Send };

const ghThroughUser: GhFor = (dir) => ({ ask: askThroughGh(dir), send: sendThroughGh(dir) });

export class IssueCommand extends RecordCommand {
  readonly name = "issue";
  readonly summary = "List, show and publish issues";
  readonly listing = listed("Work");
  override readonly actions = ["list", "show", "publish"] as const;

  constructor(
    context: RecordContext,
    private readonly ghFor: GhFor = ghThroughUser,
  ) {
    super(context);
  }

  usage(): string {
    return `  tmb issue list [--state open|closed|all] [--limit <n>] [--offset <n>] [--repo <name>] [--milestone <title>]
                            List issues, newest first: the open ones unless --state
                            names others, one page at a time; --repo keeps one repo's,
                            --milestone those in the milestone of that title
  tmb issue show <id>       Show an issue with its notes and decisions
  tmb issue publish <id>    Publish a local issue to its repo's remote and print its address
                            (the Human only, on a terminal)
  tmb issue publish --note <id>
                            Publish a note or a decision as a comment on its published issue
                            and print the comment's address (the Human only, on a terminal)
${JSON_NOTE}`;
  }

  /** `publish` writes to the remote, so it runs here rather than as one of the tools' operations. */
  override async run(args: readonly string[]): Promise<number> {
    if (args[0] !== "publish") return super.run(args);
    const { values, positionals } = parseWithJson(args.slice(1), { note: { type: "string" } });
    const json = values.json === true;
    if (values.note === undefined) return this.publish((store, projectDir) => publishIssueAnswer(store, projectDir, only(positionals, "issue id"), this.ghFor, json));
    if (positionals.length > 0) throw new UsageError("tmb issue publish takes an issue id or --note <id>, not both");
    const noteId = values.note;
    return this.publish((store, projectDir) => publishNoteAnswer(store, projectDir, noteId, this.ghFor, json));
  }

  /** Runs one publish on the project's record and prints its answer, or its refusal on stderr. */
  private async publish(work: (store: Store, projectDir: string) => Promise<{ ok: true; text: string } | { ok: false; why: string }>): Promise<number> {
    const { output } = this.context;
    const projectDir = projectRootOf(this.context.cwd());
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) {
      output.err(cannotOpenLine(projectDir, opened.error));
      return 1;
    }
    try {
      const result = await work(opened.store, projectDir);
      if (!result.ok) {
        output.err(`tmb issue publish: ${result.why}`);
        return 1;
      }
      output.out(result.text);
      return 0;
    } finally {
      opened.store.close();
    }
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

/**
 * A publish: the issue as the record holds it after, and what of it the remote does not show - the
 * title of a milestone left off, its type, which is never sent, its status when GitHub did not take it, and each label or assignee sent that
 * the remote's answer does not show; or why nothing was published.
 */
export type PublishResult =
  | { ok: true; issue: Issue; milestoneLeftOff: string | null; typeLeftOff: string | null; statusLeftOff: string | null; labelsLeftOff: string[]; assigneesLeftOff: string[] }
  | { ok: false; why: string };

/** Each of `sent` that `shown` lacks; GitHub matches label names and logins whatever their case. */
function missingFrom(sent: string[], shown: string[]): string[] {
  const held = new Set(shown.map((name) => name.toLowerCase()));
  return sent.filter((name) => !held.has(name.toLowerCase()));
}

/** The workspace path of the repo an issue names, from the event that made its row; `.`, the project folder, when it names none. */
function repoPathOf(store: Store, repoId: string | null): string {
  if (repoId === null) return ".";
  const paths = store.history(repoId).map((event) => event.data.path);
  const path = paths.findLast((value) => typeof value === "string");
  return typeof path === "string" ? path : ".";
}

/**
 * Publishes local issue `id` to the remote its repo's issues come from (its issue_remote, else origin), as the Human: creates it
 * there through gh, then records its remote, remote id and address once, so the syncer follows it.
 * A refusal changes nothing on the remote or in the record, except when gh created the issue and
 * the record then could not take it: the refusal says so, with the issue's address.
 */
export async function publishIssue(store: Store, projectDir: string, id: string, ghFor: GhFor): Promise<PublishResult> {
  const issue = store.getIssue(id);
  if (issue === null) return { ok: false, why: `no issue ${id} in the record; \`tmb issue list\` shows the ids` };
  const row = store.mirror.rowOf("issue", id)!;
  if (row.remote_id !== null) return { ok: false, why: `issue ${id} is published already, as ${row.remote_url ?? row.remote_id}: an issue is published once` };
  const bareIds = findBareIds(`${issue.title}\n${issue.body}`);
  if (bareIds.length > 0) return { ok: false, why: `${bareIdRefusal(`issue ${id}'s title or body`, bareIds)}. Edit the issue first, then publish it again.` };
  const repoPath = repoPathOf(store, issue.repoId);
  const dir = repoDirOf(projectDir, repoPath === "." ? null : repoPath);
  const issueRemote = issueRemoteOf(readSettings(store), repoPath === "." ? null : repoPath);
  const repo = issueRepoOf(dir, issueRemote);
  const named = issueRemote === null ? "origin" : `issue_remote ${issueRemote}`;
  if (repo === null) return { ok: false, why: `${named} in ${dir} names no GitHub repository, so issue ${id} has no remote to be published to` };
  const remote = `${repo.host}/${repo.owner}/${repo.name}`;

  // The milestone goes along only when the record mirrors it from this remote, found by its title as
  // issue_update finds one; a local one is left off.
  let milestone: { remoteId: string } | null = null;
  let milestoneLeftOff: string | null = null;
  if (issue.milestone !== null) {
    const held = store.mirror.milestoneTitled(remote, issue.milestone);
    if (held !== null) milestone = { remoteId: String(held.remote_id) };
    else milestoneLeftOff = issue.milestone;
  }

  const { ask, send } = ghFor(dir);
  // The type stays behind: a type the repository does not define makes GitHub refuse the whole create.
  const created = await createIssue({ ask, send, repo, issue: { title: issue.title, body: issue.body, milestone, labels: issue.labels, assignees: issue.assignees } });
  if (!created.ok) return { ok: false, why: `issue ${id} was not published: ${created.why}. Nothing changed on the remote or in the record.` };
  const { remoteUrl } = created.published;
  try {
    store.transaction(() => {
      // The remote's row names the issue's repo, as a poll of that repo would.
      store.mirror.remoteOf(HUMAN, remote, repoPath);
      store.publishIssue(HUMAN, id, { remote, remoteId: created.published.remoteId, remoteUrl });
    });
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      why: `gh created the issue at ${remoteUrl}, but the record could not take it (${said}), so the record still holds issue ${id} as local. Publishing again would create a second issue; tie the two by hand, or close the one on the remote.`,
    };
  }
  return {
    ok: true,
    issue: store.getIssue(id)!,
    milestoneLeftOff,
    typeLeftOff: issue.type,
    statusLeftOff: await setStatusOnRemote({ ask, send }, remote, remoteUrl, issue.status),
    labelsLeftOff: missingFrom(issue.labels, created.published.labels),
    assigneesLeftOff: missingFrom(issue.assignees, created.published.assignees),
  };
}

/**
 * Sets an open issue's status, other than backlog, which a new issue has already, on the issue just published, as the Human.
 * Returns the status when GitHub did not take it, and null when it did or there was none to set; a failure never fails the publish.
 */
async function setStatusOnRemote(gh: { ask: Ask; send: Send }, remote: string, url: string, status: string | null): Promise<string | null> {
  if (status === null || status === "backlog" || !(OPEN_ISSUE_STATUSES as readonly string[]).includes(status)) return null;
  const wanted = status as (typeof OPEN_ISSUE_STATUSES)[number];
  try {
    const answer = await writeIssue({ ...gh, target: { remote, url, remoteUpdatedAt: null }, edit: { status: wanted } });
    return answer.ok && answer.issue.status === wanted ? null : status;
  } catch {
    return status;
  }
}

/** A publish of an issue as the command prints it: its address, or with --json the issue. */
async function publishIssueAnswer(store: Store, projectDir: string, id: string, ghFor: GhFor, json: boolean): Promise<{ ok: true; text: string } | { ok: false; why: string }> {
  const result = await publishIssue(store, projectDir, id, ghFor);
  if (!result.ok) return result;
  const lines = [`Published issue ${id} as ${result.issue.remoteUrl}`];
  if (result.milestoneLeftOff !== null) lines.push(`Its milestone ${result.milestoneLeftOff} is not on the remote, so the issue there has none.`);
  if (result.typeLeftOff !== null) lines.push(`Its type ${result.typeLeftOff} is not sent, so the issue on the remote has no type.`);
  if (result.statusLeftOff !== null) lines.push(`Its status ${result.statusLeftOff} is not on the remote, so the issue there shows none: GitHub did not take it.`);
  const leftOff = [...result.labelsLeftOff.map((label) => `label ${label}`), ...result.assigneesLeftOff.map((login) => `assignee ${login}`)];
  if (leftOff.length > 0) lines.push(`The remote does not show its ${leftOff.join(", ")}, so the issue there lacks them.`);
  return { ok: true, text: json ? JSON.stringify(result.issue, null, 2) : lines.join("\n") };
}

/** A publish of a note or a decision as the command prints it: the comment's address, or with --json the comment. */
async function publishNoteAnswer(store: Store, projectDir: string, id: string, ghFor: GhFor, json: boolean): Promise<{ ok: true; text: string } | { ok: false; why: string }> {
  const result = await publishComment(store, projectDir, id, ghFor);
  if (!result.ok) return result;
  const { comment } = result;
  return { ok: true, text: json ? JSON.stringify(comment, null, 2) : `Published ${comment.kind} ${id} as ${comment.remoteUrl}` };
}

/** A note or a decision as the record holds it once published: with its remote, its remote id and the comment's address. */
export type PublishedComment = Comment & { remote: string; remoteId: string; remoteUrl: string };

/** A publish of a note or a decision: the comment as the record holds it after; or why nothing was published. */
export type PublishCommentResult = { ok: true; comment: PublishedComment } | { ok: false; why: string };

/**
 * Publishes note or decision `id` as a comment on its published issue, as the Human: gh posts its
 * body unchanged, then the record takes the comment's remote, remote id and address once and keeps
 * its kind, so the record's text stands. A refusal changes nothing on the remote or in the record,
 * except when gh created the comment and the record then could not take it: the refusal says so,
 * with the comment's address.
 */
export async function publishComment(store: Store, projectDir: string, id: string, ghFor: GhFor): Promise<PublishCommentResult> {
  const row = store.mirror.rowOf("comment", id);
  if (row === null) return { ok: false, why: `no note or decision ${id} in the record; \`tmb issue show <issue id>\` lists an issue's notes and decisions with their ids` };
  if (row.kind === "comment") return { ok: false, why: `${id} is a comment mirrored from the remote, so it is on the remote already: only a note or a decision is published` };
  if (row.remote_id !== null) return { ok: false, why: `the ${row.kind} ${id} is published already, as ${store.mirror.commentUrl(id) ?? row.remote_id}: it is published once` };
  if (row.issue_id === null) return { ok: false, why: `the ${row.kind} ${id} is on a pull request: only a note or a decision on an issue is published` };
  const bareIds = findBareIds(String(row.body));
  if (bareIds.length > 0) return { ok: false, why: `${bareIdRefusal(`the ${row.kind} ${id}`, bareIds)}. Edit the ${row.kind} first, then publish it again.` };
  const issueId = String(row.issue_id);
  const issueRow = store.mirror.rowOf("issue", issueId)!;
  if (issueRow.remote_id === null || issueRow.remote === null) {
    return { ok: false, why: `the ${row.kind} ${id} is on issue ${issueId}, which is local: run \`tmb issue publish ${issueId}\` first` };
  }
  const repoPath = repoPathOf(store, issueRow.repo_id === null ? null : String(issueRow.repo_id));
  const dir = repoDirOf(projectDir, repoPath === "." ? null : repoPath);
  const { send } = ghFor(dir);
  const remoteUrlOfIssue = issueRow.remote_url === null ? null : String(issueRow.remote_url);
  const created = await createComment({ send, target: { remote: String(issueRow.remote), url: remoteUrlOfIssue }, body: String(row.body) });
  if (!created.ok) return { ok: false, why: `the ${row.kind} ${id} was not published: ${created.why}. Nothing changed on the remote or in the record.` };
  const { remote, remoteId, remoteUrl } = created.published;
  try {
    store.publishComment(HUMAN, id, { remote, remoteId, remoteUrl });
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      why: `gh created the comment at ${remoteUrl}, but the record could not take it (${said}), so the record still holds the ${row.kind} ${id} as local. Publishing again would post a second comment; delete the one on the remote first.`,
    };
  }
  const comment = store.listComments(issueId).find((held) => held.id === id)!;
  return { ok: true, comment: { ...comment, remote, remoteId, remoteUrl } };
}
