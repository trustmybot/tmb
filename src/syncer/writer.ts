// A change to a mirrored issue, written to its remote before the record takes it (trustmybot/tmb#70).
// The engine asks for it whoever holds the issue permission, the Human on the dashboard or the planner
// through its tool. The answer is what the remote holds afterwards, or why it did not take the
// change, in plain words. The Human's `tmb issue publish` also creates a local issue on its repo's
// remote here, or a note or a decision as a comment on its published issue, before the record takes
// its address (trustmybot/tmb#409); nothing else sends a note or a decision.
import type { RemoteIssueAnswer, RemoteIssueEdit, RemoteIssueState, RemoteIssueTarget, RemoteIssueWriter } from "../engine/index.ts";
import { numberInUrl } from "./fold.ts";
import { githubStatusName, type Repo, remoteName, toIssue } from "./github.ts";
import { type Answer, type Ask, askThroughGh, nextPage, type Send, sendThroughGh, waitAsked } from "./transport.ts";

type Sent = Extract<Answer, { sent: true }>;

/** The remote repository a mirrored row names, as host/owner/name; null when it names none. */
function repoOf(remote: string): Repo | null {
  const [host, owner, name, ...rest] = remote.split("/");
  return host && owner && name && rest.length === 0 ? { host, owner, name } : null;
}

const messageOf = (body: string): string => {
  try {
    const said = (JSON.parse(body) as { message?: unknown }).message;
    return typeof said === "string" ? said : "";
  } catch {
    return "";
  }
};

/** Why the remote did not take the change, in plain words; null when it did. */
export function refusalOf(answer: Answer, repo: Repo, now: Date): string | null {
  if (!answer.sent) {
    switch (answer.why) {
      case "no_client":
        return "gh, GitHub's command line, is not installed; install it and run `gh auth login`";
      case "no_sign_in":
        return "gh is not signed in to GitHub; run `gh auth login`";
      case "no_network":
        return "GitHub could not be reached; check the network and try again";
      case "failed":
        return `gh failed: ${answer.said}`;
    }
  }
  const { status } = answer;
  if (status >= 200 && status < 300) return null;
  const said = messageOf(answer.body);
  const wait = waitAsked(answer, now);
  if (wait !== null) return `GitHub's rate limit is reached; try again after ${wait}`;
  if (status === 401) return "GitHub refused gh's sign-in; run `gh auth login` again";
  if (status === 403) return `your GitHub account may not change issues in ${repo.owner}/${repo.name}: it has no write access there`;
  if (status === 404) return "GitHub does not show this issue to your account: it was deleted, or your account cannot see it";
  if (status === 410) return "the issue was deleted on GitHub";
  if (status === 301 || status === 307) return "the issue moved on GitHub; the next sync finds where it is now, then try again";
  if (status === 422) return `GitHub refused the change${said === "" ? "" : `: ${said}`}`;
  return `GitHub answered ${status}${said === "" ? "" : `: ${said}`}`;
}

/** The milestone's number on the remote, found by its id in the remote's list of milestones. */
async function milestoneNumber(ask: Ask, repo: Repo, remoteId: string, now: Date): Promise<{ number: number } | { why: string }> {
  let path: string | null = `repos/${repo.owner}/${repo.name}/milestones?state=all&per_page=100`;
  while (path !== null) {
    const answer = await ask({ host: repo.host, path });
    const refused = refusalOf(answer, repo, now);
    if (refused !== null) return { why: refused };
    const page = answer as Sent;
    let list: unknown;
    try {
      list = JSON.parse(page.body);
    } catch {
      return { why: "GitHub's list of milestones could not be read" };
    }
    const found = Array.isArray(list) ? list.find((milestone) => milestone?.node_id === remoteId) : undefined;
    if (found !== undefined) return { number: Number(found.number) };
    path = nextPage(page.headers);
  }
  return { why: "the milestone is gone from GitHub; the next sync brings that in" };
}

/** What the remote holds of an issue, in the columns the syncer folds. */
const stateOf = (issue: ReturnType<typeof toIssue>): RemoteIssueState => ({
  title: issue.title,
  body: issue.body,
  state: issue.state,
  stateReason: issue.stateReason,
  status: issue.status,
  milestoneRemoteId: issue.milestoneRemoteId,
  remoteUpdatedAt: issue.remoteUpdatedAt,
});

/** Writes one change to a mirrored issue on its remote. With `onlyFrom` it writes nothing for an issue that is closed or shows another status, and answers what the remote holds. Never throws. */
export async function writeIssue(options: { ask: Ask; send: Send; target: RemoteIssueTarget; edit: RemoteIssueEdit; now?: Date }): Promise<RemoteIssueAnswer> {
  const { ask, send, target, edit } = options;
  const now = options.now ?? new Date();
  const repo = repoOf(target.remote);
  const number = numberInUrl(target.url);
  if (repo === null || number === null) return { ok: false, why: "the record holds no address for it on the remote" };
  const fields: Record<string, unknown> = {};
  if (edit.title !== undefined) fields.title = edit.title;
  if (edit.body !== undefined) fields.body = edit.body;
  if (edit.state !== undefined) fields.state = edit.state;
  if (edit.milestone === null) fields.milestone = null;
  else if (edit.milestone !== undefined) {
    const found = await milestoneNumber(ask, repo, edit.milestone.remoteId, now);
    if ("why" in found) return { ok: false, why: found.why };
    fields.milestone = found.number;
  }
  if (edit.status !== undefined) fields.status = githubStatusName(edit.status);
  const path = `repos/${repo.owner}/${repo.name}/issues/${number}`;
  let remoteUpdatedAtBeforeWrite: RemoteIssueState["remoteUpdatedAt"] | undefined;
  if (target.remoteUpdatedAt !== null || edit.onlyFrom !== undefined) {
    const current = await ask({ host: repo.host, path });
    const unread = refusalOf(current, repo, now);
    if (unread !== null) return { ok: false, why: unread };
    let held: Record<string, unknown>;
    try {
      held = JSON.parse((current as Sent).body) as Record<string, unknown>;
    } catch {
      return { ok: false, why: "GitHub's answer could not be read, so it is not known whether the issue changed there; try again" };
    }
    if (edit.onlyFrom !== undefined) {
      const remoteNow = toIssue(held, target.remote);
      remoteUpdatedAtBeforeWrite = remoteNow.remoteUpdatedAt;
      if (remoteNow.state === "closed" || !edit.onlyFrom.includes(remoteNow.status)) return { ok: true, issue: stateOf(remoteNow), remoteUpdatedAtBeforeWrite };
    }
    if (target.remoteUpdatedAt !== null && held.updated_at !== target.remoteUpdatedAt) {
      return { ok: false, why: "the issue changed on GitHub since the last sync; reload after the next sync, then make the change again" };
    }
  }
  let answer: Answer;
  try {
    answer = await send({ host: repo.host, path, method: "PATCH", fields });
  } catch (error) {
    return { ok: false, why: `gh failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  const refused = refusalOf(answer, repo, now);
  if (refused !== null) return { ok: false, why: refused };
  try {
    const issue = toIssue(JSON.parse((answer as Sent).body), target.remote);
    return { ok: true, issue: stateOf(issue), remoteUpdatedAtBeforeWrite };
  } catch {
    return { ok: false, why: "GitHub's answer could not be read; the change may have reached GitHub, and the next sync brings in what it holds" };
  }
}

/**
 * A local issue as it is created on the remote: its milestone by the remote's own id, only when that
 * milestone is mirrored; its labels by name and its assignees by login.
 */
export type IssueToCreate = { title: string; body: string; milestone: { remoteId: string } | null; labels: string[]; assignees: string[] };

/**
 * The issue the remote created, as the record keeps its address, with the label names and assignee
 * logins the remote's answer shows on it; or why none was created, in plain words.
 */
export type CreateIssueAnswer =
  | { ok: true; published: { remote: string; remoteId: string; remoteUrl: string; number: number; labels: string[]; assignees: string[] } }
  | { ok: false; why: string };

/** The strings at `key` in each object of `list`, such as each label's name; nothing when the answer holds no list. */
function namesIn(list: unknown, key: string): string[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const value = item !== null && typeof item === "object" ? (item as Record<string, unknown>)[key] : undefined;
    return typeof value === "string" ? [value] : [];
  });
}

/**
 * Creates `issue` on `repo` with its title, body and milestone, and its labels and assignees when it
 * has any; never a type, since a type the repository does not define makes GitHub refuse the whole
 * create. GitHub makes a missing label for an account with push access and drops an assignee it
 * cannot assign, so the answer carries the labels and assignees the created issue shows, for the
 * caller to compare with what it sent.
 * Never throws. A refusal names what failed; an answer gh got but could not read says the issue may
 * be on the remote already, so the Human looks before trying again.
 */
export async function createIssue(options: { ask: Ask; send: Send; repo: Repo; issue: IssueToCreate; now?: Date }): Promise<CreateIssueAnswer> {
  const { ask, send, repo, issue } = options;
  const now = options.now ?? new Date();
  const fields: Record<string, unknown> = { title: issue.title, body: issue.body };
  if (issue.milestone !== null) {
    const found = await milestoneNumber(ask, repo, issue.milestone.remoteId, now);
    if ("why" in found) return { ok: false, why: found.why };
    fields.milestone = found.number;
  }
  if (issue.labels.length > 0) fields.labels = issue.labels;
  if (issue.assignees.length > 0) fields.assignees = issue.assignees;
  let answer: Answer;
  try {
    answer = await send({ host: repo.host, path: `repos/${repo.owner}/${repo.name}/issues`, method: "POST", fields });
  } catch (error) {
    return { ok: false, why: `gh failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (answer.sent && answer.status === 404) return { ok: false, why: `GitHub does not show ${repo.owner}/${repo.name} to your account: the repository is gone, or your account cannot see it` };
  if (answer.sent && answer.status === 410) return { ok: false, why: `issues are turned off in ${repo.owner}/${repo.name} on GitHub` };
  const refused = refusalOf(answer, repo, now);
  if (refused !== null) return { ok: false, why: refused };
  try {
    const created = JSON.parse((answer as Sent).body) as { node_id?: unknown; html_url?: unknown; number?: unknown; labels?: unknown; assignees?: unknown };
    if (typeof created.node_id !== "string" || typeof created.html_url !== "string" || typeof created.number !== "number") throw new Error("no issue in the answer");
    const published = { remote: remoteName(repo), remoteId: created.node_id, remoteUrl: created.html_url, number: created.number };
    return { ok: true, published: { ...published, labels: namesIn(created.labels, "name"), assignees: namesIn(created.assignees, "login") } };
  } catch {
    return { ok: false, why: `GitHub's answer could not be read; the issue may have been created on ${repo.owner}/${repo.name}, so look there before publishing again` };
  }
}

/** The comment the remote created, as the record keeps its address; or why none was created, in plain words. */
export type CreateCommentAnswer = { ok: true; published: { remote: string; remoteId: string; remoteUrl: string } } | { ok: false; why: string };

/**
 * Posts `body`, unchanged, as a comment on the published issue `target`, for a note or a decision
 * the Human publishes (trustmybot/tmb#409). Never throws. A refusal names what failed; an answer gh
 * got but could not read says the comment may be on the remote already, so the Human looks before
 * trying again.
 */
export async function createComment(options: { send: Send; target: { remote: string; url: string | null }; body: string; now?: Date }): Promise<CreateCommentAnswer> {
  const { send, target, body } = options;
  const now = options.now ?? new Date();
  const repo = repoOf(target.remote);
  const number = numberInUrl(target.url);
  if (repo === null || number === null) return { ok: false, why: "the record holds no address for its issue on the remote" };
  let answer: Answer;
  try {
    answer = await send({ host: repo.host, path: `repos/${repo.owner}/${repo.name}/issues/${number}/comments`, method: "POST", fields: { body } });
  } catch (error) {
    return { ok: false, why: `gh failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  const refused = refusalOf(answer, repo, now);
  if (refused !== null) return { ok: false, why: refused };
  try {
    const created = JSON.parse((answer as Sent).body) as { node_id?: unknown; html_url?: unknown };
    if (typeof created.node_id !== "string" || typeof created.html_url !== "string") throw new Error("no comment in the answer");
    return { ok: true, published: { remote: remoteName(repo), remoteId: created.node_id, remoteUrl: created.html_url } };
  } catch {
    return { ok: false, why: `GitHub's answer could not be read; the comment may have been created on ${repo.owner}/${repo.name}#${number}, so look there before publishing again` };
  }
}

/** Writes a change to one of the project's mirrored issues through the user's own `gh`. */
export function remoteIssueWriter(projectDir: string): RemoteIssueWriter {
  return (target, edit) => writeIssue({ ask: askThroughGh(projectDir), send: sendThroughGh(projectDir), target, edit });
}
