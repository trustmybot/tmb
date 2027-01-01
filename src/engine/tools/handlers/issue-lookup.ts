// An issue a tool names by owner/repo#N that the record lacks is brought in from its remote before
// the tool runs, so work on an issue just filed never waits for the next poll.
import { issueRepoOf, type GithubRepo } from "../../platform/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { issueRemoteOf, syncOf, readSettings, repoDirOf, reposByValue, settingsSynced, type SyncInForce, workingRepos, workspaceRepos } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";
import { decisionLinkRequest } from "./decision-link.ts";
import { type EntryLinkInput, linksNothing } from "./entry-links.ts";
import { discussionAppendSchema, historySchema, issueGetSchema, type IssueUpdateRequest, issueUpdateSchema, REFERENCE, resolveIssueRef, resolveReadTarget, UPDATABLE } from "./operations.ts";
import { startedIssueOf } from "./tasks.ts";

/** The tools whose input names an issue, so one the record lacks is brought in before they run. */
export const ISSUE_NAMING_TOOLS: readonly string[] = ["decision_link", "issue_get", "issue_history", "issue_note", "issue_update", "task_start"];

/** The issue references a call's input names, once the input passes its own checks; none when the call would be refused for it. */
function namedIssues(tool: string, store: Store, actor: Actor, input: unknown): string[] {
  switch (tool) {
    case "issue_get":
      return [validateInput<{ id: string }>(tool, issueGetSchema, input).id];
    case "issue_history":
      return [validateInput<{ id: string }>(tool, historySchema, input).id];
    case "issue_note": {
      const { issue_id, kind, links = [] } = validateInput<{ issue_id: string; kind: string; links?: EntryLinkInput[] }>(tool, discussionAppendSchema, input);
      if ((kind === "decision" || links.length > 0) && linksNothing(store, actor)) return [];
      return [issue_id, ...linkedIssues(store, links.map(({ target }) => target))];
    }
    case "decision_link": {
      const { target } = decisionLinkRequest(input);
      return linksNothing(store, actor) ? [] : linkedIssues(store, [target]);
    }
    case "issue_update": {
      const request = validateInput<IssueUpdateRequest>(tool, issueUpdateSchema, input);
      const links = request.link ?? [];
      if (!UPDATABLE.some((field) => request[field] !== undefined) || links.some((link) => link.stage !== undefined && link.kind !== "blocked_by")) return [];
      return [request.id, ...[...links, ...(request.unlink ?? [])].map((link) => link.target)];
    }
    case "task_start": {
      const id = startedIssueOf(store, input);
      return id === null ? [] : [id];
    }
    default:
      return [];
  }
}

/** Whether issue_get's `id` names a pull request the record holds and no issue; false when the call would be refused for it. */
function heldPullRequestNamed(store: Store, named: string): boolean {
  try {
    return "pullRequest" in resolveReadTarget(store, named);
  } catch (error) {
    if (error instanceof HandlerError) return false;
    throw error;
  }
}

/** The targets of decision links that may name an issue the record lacks: a record id, or a pull request it holds, is never asked for. */
const linkedIssues = (store: Store, targets: readonly string[]): string[] => targets.filter((target) => REFERENCE.test(target) && !heldPullRequestNamed(store, target));

/** The repos the record's issues come from, each with the remote repository its issue_remote names and what the `sync` it is read by says of issues; none where issues are off. */
function issueRemotes(store: Store, projectDir: string): { path: string; dir: string; remote: GithubRepo; issues: SyncInForce["issues"] }[] {
  const settings = readSettings(store);
  const inForce = settingsSynced(projectDir, settings);
  const policies = workspaceRepos(store);
  const repos = policies === null ? [{ path: ".", dir: projectDir }] : workingRepos(policies).map((path) => ({ path, dir: repoDirOf(projectDir, path) }));
  return repos.flatMap((repo) => {
    const name = policies === null ? null : repo.path;
    const { issues } = syncOf(inForce(name));
    const remote = issues.enabled ? issueRepoOf(repo.dir, issueRemoteOf(settings, name)) : null;
    return remote === null ? [] : [{ ...repo, remote, issues }];
  });
}

/**
 * Brings in from its remote each issue a call names as owner/repo#N that the record lacks, when that
 * repository is the issue remote of a registered repo that syncs issues. Nothing is asked when any other issue the call
 * names cannot be found, since the call would fail all the same. Returns why one was not brought in,
 * or null. The caller has checked the permission.
 */
export async function bringNamedIssues(tool: string, store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<string | null> {
  const { projectDir, readRemoteIssue } = context;
  if (readRemoteIssue === undefined) return null;
  if (!reposByValue(readSettings(store), (settings) => syncOf(settings).issues.enabled).has(true)) return null;
  const missing = new Map<string, { repo: string; number: number }>();
  for (const named of namedIssues(tool, store, actor, input)) {
    const [, repo, number] = REFERENCE.exec(named) ?? [];
    // issue_get also reads a pull request the record holds, which is never asked for on the remote.
    if (tool === "issue_get" && heldPullRequestNamed(store, named)) continue;
    try {
      const id = resolveIssueRef(store, named);
      // A record id the record lacks fails the call; issue_history's may name a comment.
      if (number === undefined && tool !== "issue_history" && store.getIssue(id) === null) return null;
    } catch (error) {
      if (!(error instanceof HandlerError) || error.code !== "not_found" || repo === undefined) return null;
      missing.set(`${repo}#${number}`.toLowerCase(), { repo: repo.toLowerCase(), number: Number(number) });
    }
  }
  if (missing.size === 0) return null;
  const remotes = issueRemotes(store, projectDir);
  const lookups = [...missing.values()].map(({ repo, number }) => {
    const found = remotes.find(({ remote }) => `${remote.owner}/${remote.name}`.toLowerCase() === repo);
    return found === undefined ? null : { repo: { path: found.path, dir: found.dir }, remote: found.remote, number, openOnly: found.issues.state === "open" };
  });
  if (lookups.includes(null)) return null;
  let why: string | null = null;
  for (const lookup of lookups) why = (await readRemoteIssue(store, lookup!)) ?? why;
  return why;
}
