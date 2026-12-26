// A queued local issue, opened on the remote once, and what the local row and the queue take of it. The fold ties the row to the remote's
// issue (Folder.issue), whether the answer to the send names it or a later read finds it.
import { dirname } from "node:path";
import { bareIdRefusal, changeField, type FieldValue, findBareIds, isSameBody, keptRemoteLists, listsSource, type MirroredRow, type PendingPost, priorityIn, readSettings, type RemoteIssueField, sentBody, type StateWithStatus, type Store, SYNCER } from "../engine/index.ts";
import { type Repo, remoteName, toIssue } from "./github.ts";
import { claimPost, CLOSED_FIRST, type Heard, hear, heldBack, isBySender, isSameRemote, recognised, releaseUnanswered, type Senders, type SentPost, type SentRound, sendWaiting } from "./posts.ts";
import { keyOf } from "./remote-values.ts";
import type { Send } from "./transport.ts";
import type { RemoteIssue } from "./types.ts";

/** What an issue's row keeps of what was sent; the milestone by its remote id. */
type SentIssue = SentPost & { title: string; body: string; labels: string[]; assignees: string[]; type: string | null; milestone: string | null };

const namesIn = (stored: unknown): string[] => (typeof stored === "string" ? (JSON.parse(stored) as string[]) : []);
const textOrNull = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** The issue as GitHub can take it in one request. A milestone or a type GitHub is not known to have is left out, and follows as a pending change. */
function draftOf(store: Store, row: MirroredRow, remote: string): { content: Omit<SentIssue, keyof SentPost>; milestone: number | null } {
  const milestone = row.milestone_id === null ? null : store.mirror.rowOf("milestone", String(row.milestone_id));
  const isThere = milestone !== null && milestone.remote_id !== null && milestone.remote_gone_at === null && typeof milestone.number === "number" && isSameRemote(String(milestone.remote), remote);
  const type = textOrNull(row.type)?.toLowerCase();
  return {
    content: {
      title: String(row.title),
      body: sentBody(store, row, String(row.body ?? "")),
      labels: namesIn(row.labels),
      assignees: namesIn(row.assignees),
      type: keptRemoteLists(store, remote)?.lists.types?.find(({ name }) => name.toLowerCase() === type)?.name ?? null,
      milestone: isThere ? String(milestone.remote_id) : null,
    },
    milestone: isThere ? Number(milestone.number) : null,
  };
}

/** The queued issues, with the remote each one's repo takes its issues from. */
function queuedIssues(store: Store): { post: PendingPost; issueId: string; repo: string | null; remote: string | null }[] {
  const posts = store.pendingPosts.live().filter((post) => post.issueId !== null);
  if (posts.length === 0) return [];
  const settings = readSettings(store);
  const remotes = new Map<string | null, string | null>();
  return posts.map((post) => {
    const repo = store.repoNameById(store.getIssue(post.issueId!)!.repoId);
    if (!remotes.has(repo)) remotes.set(repo, listsSource(dirname(store.folder), settings, repo).remote);
    return { post, issueId: post.issueId!, repo, remote: remotes.get(repo)! };
  });
}

/** Says on each waiting issue that no sync may open now why that is, also where no sync reads its remote. */
export function explainHeldIssues(store: Store): void {
  for (const { post, repo, remote } of queuedIssues(store)) {
    if (post.state !== "waiting") continue;
    const why = remote === null ? "its repo takes its issues from no GitHub repository, so there is nowhere to post it" : heldBack(store, repo, remote, "issues");
    if (why !== null) store.pendingPosts.update(SYNCER, post.id, { why });
  }
}

/** Whether a send of an issue to this remote has no recorded answer, so that a read must bring in the closed issues too. */
export const awaitsIssue = (store: Store, remote: string): boolean => store.pendingPosts.live().some(({ state, issueId, sent }) => state === "sending" && issueId !== null && isSameRemote(String(sent?.remote), remote));

/** The queued issue each of these remote issues, none of which the record holds, was opened for. `remote` is the one they were read from, whose name they no longer carry once it was renamed. */
export function issuesPosted(store: Store, issues: readonly RemoteIssue[], remote: string | null, senders: Senders): ReadonlyMap<string, PendingPost> {
  const posts = store.pendingPosts.live().filter(({ state, issueId }) => state === "sending" && issueId !== null);
  if (posts.length === 0) return new Map();
  const unheld = issues.filter(({ remoteId }) => store.mirror.findMirrored("issue", remoteId) === null);
  return recognised(posts, unheld, (sent, issue) => {
    const { title, body, remote: on } = sent as SentIssue;
    return (isSameRemote(on, issue.remote) || (remote !== null && isSameRemote(on, remote))) && isBySender(store, remote ?? issue.remote, issue.author, senders) && keyOf("title", title) === keyOf("title", issue.title) && keyOf("body", body) === keyOf("body", issue.body);
  });
}

type Owed = { value: FieldValue; base: FieldValue };

/** What is still to be sent of one value: `mine` is the record's, `sent` what the request carried and `theirs` what GitHub holds. Over a value GitHub set otherwise since, the change keeps the one sent as its base, so the send asks first. */
function owedValue(field: RemoteIssueField, mine: FieldValue, sent: FieldValue, theirs: FieldValue): Owed | null {
  const isSame = (one: FieldValue, other: FieldValue) => (field === "body" ? isSameBody(String(one), String(other)) : keyOf(field, one) === keyOf(field, other));
  if (isSame(mine, theirs)) return null;
  if (theirs === null || isSame(theirs, sent)) return { value: mine, base: theirs };
  return isSame(mine, sent) ? null : { value: mine, base: sent };
}

/** As `owedValue`, name by name: what GitHub added stays. */
function owedNames(mine: readonly string[], sent: readonly string[], theirs: readonly string[]): Owed | null {
  const has = (names: readonly string[], name: string) => names.some((each) => each.toLowerCase() === name.toLowerCase());
  const added = mine.filter((name) => !has(theirs, name));
  const kept = theirs.filter((name) => has(mine, name) || !has(sent, name));
  return added.length === 0 && kept.length === theirs.length ? null : { value: [...kept, ...added], base: theirs };
}

/** The status a state brings by itself, which nobody chose. */
const PLAIN_STATUS: Readonly<Record<string, string>> = { open: "backlog", closed: "done" };

/** As `owedValue`, for the state with its status, of an issue that was sent open. A status GitHub names none for stays in the record. */
function owedState(before: MirroredRow, issue: RemoteIssue): Owed | null {
  const state = String(before.state);
  const status = textOrNull(before.status);
  const isChosen = status !== null && status !== PLAIN_STATUS[state];
  if (state === "open" && issue.state === "closed") return null;
  if (state === issue.state && (!isChosen || issue.statusLeftOut === true || issue.status === status)) return null;
  const value: StateWithStatus = { state, ...(isChosen ? { status } : {}) };
  return { value, base: issue.state === "open" ? { state: issue.state, status: issue.status } : { state: "open", status: null } };
}

/** The row's milestone as a pending change names it: by its remote id, or by its record id while GitHub has none of that title. */
function milestoneNamed(store: Store, row: MirroredRow): string | null {
  return row.milestone_id === null ? null : (textOrNull(store.mirror.rowOf("milestone", String(row.milestone_id))?.remote_id) ?? String(row.milestone_id));
}

/**
 * Settles the post of a local issue the fold just tied to `issue`: `before` is the row as it was. What the record said of it and GitHub does not
 * hold, as GitHub left it out or it was edited meanwhile, waits from here on as a pending change, in the name of whoever wrote it.
 */
export function settlePosted(store: Store, post: PendingPost, before: MirroredRow, issue: RemoteIssue): void {
  const row = store.mirror.rowOf("issue", before.id)!;
  const sent = post.sent as SentIssue;
  store.pendingPosts.update(SYNCER, post.id, { state: "sent", why: null, sendingUntil: null });
  const priority = textOrNull(before.priority);
  const owed: Partial<Record<RemoteIssueField, Owed | null>> = {
    title: owedValue("title", String(before.title), sent.title, String(row.title)),
    body: owedValue("body", String(before.body ?? ""), sent.body, String(row.body ?? "")),
    state: owedState(before, issue),
    type: owedValue("type", textOrNull(before.type), sent.type, issue.type),
    milestone: owedValue("milestone", milestoneNamed(store, before), sent.milestone, issue.milestoneRemoteId),
    labels: owedNames(namesIn(before.labels), sent.labels, issue.labels),
    assignees: owedNames(namesIn(before.assignees), sent.assignees, issue.assignees),
    priority: priority === null ? null : owedValue("priority", priority, null, issue.fields === null ? null : priorityIn(issue.fields)),
  };
  const written = store.history(before.id).filter(({ data }) => !("remote_id" in data));
  for (const [field, change] of Object.entries(owed)) {
    if (change === null) continue;
    const columns = field === "milestone" ? ["milestone_id"] : field === "state" ? ["state", "status"] : [field];
    const by = written.findLast(({ data }) => columns.some((column) => column in data));
    store.pendingChanges.keep(by?.actor ?? post.askedBy, { issueId: before.id, field: changeField(field), ...change, baseUpdatedAt: issue.remoteUpdatedAt, askedAt: by?.at ?? post.askedAt, state: "waiting", why: "the issue was opened on GitHub without it", theirs: null });
  }
}

type Claimed = { until: string; sent: SentIssue; milestone: number | null };

/** Marks one waiting issue as being sent, if it may be sent now; null when it may not, and its row says why. */
function claimIssue(store: Store, { post, issueId, repo }: { post: PendingPost; issueId: string; repo: string | null }, remote: string, since: string, now: Date): Claimed | null {
  return store.transaction(() => {
    if (store.pendingPosts.get(post.id)?.state !== "waiting") return null;
    const hold = (update: Parameters<Store["pendingPosts"]["update"]>[2]) => void store.pendingPosts.update(SYNCER, post.id, update);
    const row = store.mirror.rowOf("issue", issueId)!;
    if (row.remote_id !== null) return hold({ state: "sent", why: "the issue is on GitHub already" }), null;
    if (row.state === "closed") return store.pendingPosts.dropIssue(SYNCER, issueId, CLOSED_FIRST), null;
    const why = heldBack(store, repo, remote, "issues");
    if (why !== null) return hold({ why }), null;
    const { content, milestone } = draftOf(store, row, remote);
    const bareIds = findBareIds(`${content.title}\n${content.body}`);
    if (bareIds.length > 0) return hold({ state: "refused", why: bareIdRefusal("its title or body", bareIds) }), null;
    const sent: SentIssue = { remote, since, ...content };
    const until = claimPost(store, post.id, sent, now);
    return until === null ? null : { until, sent, milestone };
  });
}

/** Whether the issue still says what was sent, so that a refusal of that is one of the issue as it is. */
function isAsSent(store: Store, issueId: string, { remote, since: _, ...content }: SentIssue): boolean {
  return JSON.stringify(draftOf(store, store.mirror.rowOf("issue", issueId)!, remote).content) === JSON.stringify(content);
}

/**
 * Opens the issues queued for `repo`'s remote, one at a time in the queue's order, after a whole read of its issues that began at `readBegan` was
 * folded. `take` folds an issue GitHub answered into its row, and `since` gives the remote's time. Asks the remote nothing when none is queued,
 * and never throws.
 */
export async function postIssues(options: { store: Store; repo: Repo; send: Send; readBegan: number; clock: () => Date; since: (now: Date) => string; take: (post: PendingPost, issue: RemoteIssue) => void }): Promise<SentRound> {
  const { store, repo, send, clock, since, take } = options;
  const remote = remoteName(repo);
  const live = store.pendingPosts.live().filter(({ issueId }) => issueId !== null);
  releaseUnanswered(store, live.filter(({ sent }) => isSameRemote(String(sent?.remote), remote)), options.readBegan, clock());
  const queued = new Map((live.length === 0 ? [] : queuedIssues(store)).filter((each) => each.post.state === "waiting" && isSameRemote(each.remote, remote)).map((each) => [each.post.id, each]));
  return sendWaiting({
    store,
    posts: [...queued.values()].map(({ post }) => post),
    clock,
    claim: ({ id }, now) => claimIssue(store, queued.get(id)!, remote, since(now), now),
    send: (claimed: Claimed) => sendIssue(send, repo, claimed, clock),
    take,
    isAsSent: ({ issueId }, { sent }) => isAsSent(store, issueId!, sent),
  });
}

async function sendIssue(send: Send, repo: Repo, { sent, milestone }: Claimed, clock: () => Date): Promise<Heard<RemoteIssue>> {
  const { title, body, labels, assignees, type } = sent;
  const fields = { title, body, ...(labels.length === 0 ? {} : { labels }), ...(assignees.length === 0 ? {} : { assignees }), ...(type === null ? {} : { type }), ...(milestone === null ? {} : { milestone }) };
  const answer = await send({ host: repo.host, path: `repos/${repo.owner}/${repo.name}/issues`, method: "POST", fields }).catch((error: unknown) => ({ sent: false as const, why: "failed" as const, said: String(error) }));
  return hear(answer, clock(), (raw) => {
    const issue = toIssue(raw, remoteName(repo));
    return issue.remoteId === "" || issue.url === "" || issue.title === "" ? null : issue;
  });
}
