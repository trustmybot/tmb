// `tmb issue`: list and show issues, and publish a local one to its repo's remote. The planner
// records and changes them, with its tools; publishing is the Human's own step, with no tool
// (trustmybot/tmb#409).
import { type Discussion, githubRepoOf, type Issue, type IssueDetail, type IssueList, type IssueSummary, openProjectStore, projectRootOf, repoDirOf, type Store } from "../../engine/index.ts";
import { type Ask, askThroughGh, createIssue, type Send, sendThroughGh } from "../../syncer/index.ts";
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
    return `  tmb issue list [--state open|closed|all] [--limit <n>] [--offset <n>]
                            List issues, newest first: the open ones unless --state
                            names others, one page at a time
  tmb issue show <id>       Show an issue with its notes and decisions
  tmb issue publish <id>    Publish a local issue to its repo's remote and print its address
                            (the Human only, on a terminal)
${JSON_NOTE}`;
  }

  /** `publish` writes to the remote, so it runs here rather than as one of the tools' operations. */
  override async run(args: readonly string[]): Promise<number> {
    if (args[0] !== "publish") return super.run(args);
    const { values, positionals } = parseWithJson(args.slice(1), {});
    return this.publish(only(positionals, "issue id"), values.json === true);
  }

  private async publish(id: string, json: boolean): Promise<number> {
    const { output } = this.context;
    const projectDir = projectRootOf(this.context.cwd());
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) {
      output.err(cannotOpenLine(projectDir, opened.error));
      return 1;
    }
    try {
      const result = await publishIssue(opened.store, projectDir, id, this.ghFor);
      if (!result.ok) {
        output.err(`tmb issue publish: ${result.why}`);
        return 1;
      }
      const lines = [`Published issue ${id} as ${result.issue.remoteUrl}`];
      if (result.milestoneLeftOff !== null) lines.push(`Its milestone ${result.milestoneLeftOff} is not on the remote, so the issue there has none.`);
      output.out(json ? JSON.stringify(result.issue, null, 2) : lines.join("\n"));
      return 0;
    } finally {
      opened.store.close();
    }
  }

  protected parse(args: readonly string[]): RecordRequest {
    const [action, ...rest] = args;
    switch (action) {
      case "list": {
        const { values, positionals } = parseWithJson(rest, { state: { type: "string" }, limit: { type: "string" }, offset: { type: "string" } });
        if (positionals.length > 0) throw new UsageError(`issue list takes no arguments, got ${positionals.join(" ")}`);
        const input = { state: values.state, limit: count(values.limit, "--limit"), offset: count(values.offset, "--offset") };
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
  return `${issue.id}  ${issue.state.padEnd(6)}  ${issue.title}${issue.milestone ? `  [${issue.milestone}]` : ""}`;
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

function discussionLine(discussion: Discussion): string {
  return `- ${discussion.createdAt} ${discussion.kind} by ${who(discussion.createdBy)} (${discussion.id}):\n  ${discussion.body.replace(/\n/g, "\n  ")}`;
}

function formatDetail({ issue, discussions, newestDecision }: IssueDetail): string {
  const lines = [issueLine(issue), `Created by ${who(issue.createdBy)} at ${issue.createdAt}; updated ${issue.updatedAt}.`];
  if (issue.body.trim() !== "") lines.push("", issue.body.trimEnd());
  if (newestDecision) lines.push("", `Decision in force: ${newestDecision.body}`);
  if (discussions.length > 0) lines.push("", "Discussion, oldest first:", ...discussions.map(discussionLine));
  return lines.join("\n");
}

/** A publish: the issue as the record holds it after, and the title of a milestone left off the remote; or why nothing was published. */
export type PublishResult = { ok: true; issue: Issue; milestoneLeftOff: string | null } | { ok: false; why: string };

/** The workspace path of the repo an issue names, from the event that made its row; `.`, the project folder, when it names none. */
function repoPathOf(store: Store, repoId: string | null): string {
  if (repoId === null) return ".";
  const paths = store.history(repoId).map((event) => event.data.path);
  const path = paths.findLast((value) => typeof value === "string");
  return typeof path === "string" ? path : ".";
}

/**
 * Publishes local issue `id` to the remote that its repo's origin names, as the Human: creates it
 * there through gh, then records its remote, remote id and address once, so the syncer follows it.
 * A refusal changes nothing on the remote or in the record, except when gh created the issue and
 * the record then could not take it: the refusal says so, with the issue's address.
 */
export async function publishIssue(store: Store, projectDir: string, id: string, ghFor: GhFor): Promise<PublishResult> {
  const issue = store.getIssue(id);
  if (issue === null) return { ok: false, why: `no issue ${id} in the record; \`tmb issue list\` shows the ids` };
  const row = store.mirror.rowOf("issue", id)!;
  if (row.remote_id !== null) return { ok: false, why: `issue ${id} is published already, as ${row.remote_url ?? row.remote_id}: an issue is published once` };
  const repoPath = repoPathOf(store, issue.repoId);
  const dir = repoDirOf(projectDir, repoPath === "." ? null : repoPath);
  const repo = githubRepoOf(dir);
  if (repo === null) return { ok: false, why: `origin in ${dir} names no GitHub repository, so issue ${id} has no remote to be published to` };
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
  const created = await createIssue({ ask, send, repo, issue: { title: issue.title, body: issue.body, milestone } });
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
  return { ok: true, issue: store.getIssue(id)!, milestoneLeftOff };
}
