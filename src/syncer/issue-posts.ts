// A queued local issue, opened on the remote once, and what the local row and the queue take of it. The fold ties the row to the remote's
// issue (Folder.issue), whether the answer to the send names it or a later read finds it.
import { dirname } from "node:path";
import { askedSinceLeft, bareIdRefusal, changeField, type FieldValue, findBareIds, isSameBody, issuesLeft, keptRemoteLists, listsSource, type MirroredRow, OPENED_WITHOUT, type PendingPost, priorityIn, readSettings, type RemoteIssueField, sentBody, type StateWithStatus, type Store, SYNCER, writtenOut } from "../engine/index.ts";
import { type Repo, remoteName, repoNamed, toIssue } from "./github.ts";
import { claimPost, CLOSED_FIRST, type Heard, hear, heldBack, isAccessRefusal, isBySender, isLost, isReadPast, isSameRemote, recognised, releaseLost, remotesRead, SENDER_UNKNOWN, type SentPost, type SentRound, sendWaiting, type SignedIn } from "./posts.ts";
import { isSameRepository } from "./reader.ts";
import { keyOf } from "./remote-values.ts";
import type { Ask, Send } from "./transport.ts";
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

/** The queued issues, those in `state` alone when it is given, with the remote each one's repo takes its issues from. */
function queuedIssues(store: Store, state?: PendingPost["state"]): { post: PendingPost; issueId: string; repo: string | null; remote: string | null }[] {
  const posts = store.pendingPosts.live().filter((post) => post.issueId !== null && (state === undefined || post.state === state));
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

/** The issues whose send, with no recorded answer, a read of `remote` may find: sent there, or under another name its repo took its issues from before, as a renamed repository has. */
const awaitedOn = (store: Store, remote: string | null): PendingPost[] =>
  queuedIssues(store, "sending").flatMap(({ post, remote: source }) => (remote !== null && (isSameRemote(String(post.sent?.remote), remote) || isSameRemote(source, remote)) ? [post] : []));

/** Whether a read of this remote may find an issue whose send has no recorded answer, so that it must bring in the closed issues too. */
export const awaitsIssue = (store: Store, remote: string): boolean => awaitedOn(store, remote).length > 0;

/** From when a read of this remote must bring in all changed issues: the start of the first send with no recorded answer that the last whole read, begun at `lastRead`, came too soon to tell of; null with none. */
export const readBackTo = (store: Store, remote: string, lastRead: string | null): string | null =>
  awaitedOn(store, remote).filter((post) => !isReadPast(post, lastRead)).map(({ sent }) => String(sent!.since)).sort()[0] ?? null;

/** The queued issue each of these remote issues, none of which the record holds, was opened for. `remote` is the one they were read from, whose name they no longer carry once it was renamed. */
export function issuesPosted(store: Store, issues: readonly RemoteIssue[], remote: string | null): ReadonlyMap<string, PendingPost> {
  if (issues.length === 0) return new Map();
  const posts = awaitedOn(store, remote);
  if (posts.length === 0) return new Map();
  const unheld = issues.filter(({ remoteId }) => store.mirror.findMirrored("issue", remoteId) === null);
  return recognised(posts, unheld, (sent, issue) => {
    const { title, body } = sent as SentIssue;
    return isBySender(sent, issue.author) && keyOf("title", title) === keyOf("title", issue.title) && keyOf("body", body) === keyOf("body", issue.body);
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
 * hold, as GitHub left it out or it was edited meanwhile, waits from here on as a pending change, in the name of whoever wrote it;
 * for the user's answer where the issue was written to while the setting did not name issues, or where it does not name them now.
 */
export function settlePosted(store: Store, post: PendingPost, before: MirroredRow, issue: RemoteIssue): void {
  const row = store.mirror.rowOf("issue", before.id)!;
  const sent = post.sent as SentIssue;
  const [out, left] = [writtenOut(store.pendingPosts.get(post.id)!), issuesLeft(store, String(before.repo_id))];
  const wait =
    out !== null
      ? ({ state: "conflict", why: `the issue is on GitHub, and it was changed here while issues had left the setting, so this is sent only as you answer: ${out}` } as const)
      : left !== null
        ? ({ state: "conflict", why: askedSinceLeft(left) } as const)
        : ({ state: "waiting", why: OPENED_WITHOUT } as const);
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
    store.pendingChanges.keep(by?.actor ?? post.askedBy, { issueId: before.id, field: changeField(field), ...change, baseUpdatedAt: issue.remoteUpdatedAt, askedAt: by?.at ?? post.askedAt, ...wait, theirs: null });
  }
}

type Claimed = { until: string; sent: SentIssue; milestone: number | null };

/** Marks one waiting issue as being sent, if it may be sent now; null when it may not, and its row says why. */
function claimIssue(store: Store, { post, issueId, repo }: { post: PendingPost; issueId: string; repo: string | null }, remote: string, since: string, now: Date, sender: string | null | undefined): Claimed | typeof SENDER_UNKNOWN | null {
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
    if (sender === undefined) return SENDER_UNKNOWN;
    const sent: SentIssue = { remote, since, sender, ...content };
    const until = claimPost(store, post.id, sent, now);
    return until === null ? null : { until, sent, milestone };
  });
}

/** Whether the issue still says what was sent, so that a refusal of that is one of the issue as it is. */
function isAsSent(store: Store, issueId: string, { remote, since: _, sender: __, ...content }: SentIssue): boolean {
  return JSON.stringify(draftOf(store, store.mirror.rowOf("issue", issueId)!, remote).content) === JSON.stringify(content);
}

/**
 * Settles the issues sent under a name of which no sync reads the issues any more, where their repo takes its issues from this remote now and
 * a whole read of it did not find them: sent again once GitHub says both names lead to one repository, else each says where it may be.
 */
async function settleRenamed(store: Store, repo: Repo, ask: Ask, isOver: (post: PendingPost) => boolean): Promise<void> {
  const remote = remoteName(repo);
  const elsewhere = queuedIssues(store, "sending").filter(({ post, remote: source }) => isSameRemote(source, remote) && !isSameRemote(String(post.sent?.remote), remote) && isOver(post));
  if (elsewhere.length === 0) return;
  const read = remotesRead(store);
  const byName = Map.groupBy(elsewhere.map(({ post }) => post), ({ sent }) => String(sent?.remote));
  for (const [name, posts] of byName) {
    if (read.has(name.toLowerCase())) continue;
    if (await isSameRepository(ask, repoNamed(name), repo)) releaseLost(store, posts);
    else for (const { id } of posts) store.pendingPosts.update(SYNCER, id, { why: `it was sent to ${name}, from which no repo here takes its issues any more, and no answer came, so it may be there; it is not sent to ${remote} as long as GitHub does not say that both are one repository` });
  }
}

/**
 * Opens the issues queued for `repo`'s remote, one at a time, those never tried first, after a whole read of its issues that began at `readBegan` was
 * folded. `signedIn` says who sends them, `take` folds an issue GitHub answered into its row, and `since` gives the remote's time. Asks the remote nothing when none is queued,
 * and never throws.
 */
export async function postIssues(options: { store: Store; repo: Repo; ask: Ask; send: Send; signedIn: () => Promise<SignedIn>; readBegan: number; clock: () => Date; since: (now: Date) => string; take: (post: PendingPost, issue: RemoteIssue) => void }): Promise<SentRound> {
  const { store, repo, ask, send, signedIn, clock, since, take } = options;
  const remote = remoteName(repo);
  const live = store.pendingPosts.live().filter(({ issueId }) => issueId !== null);
  const isOver = (post: PendingPost) => isLost(post, options.readBegan, clock());
  releaseLost(store, live.filter((post) => isSameRemote(String(post.sent?.remote), remote) && isOver(post)));
  await settleRenamed(store, repo, ask, isOver);
  const queued = new Map((live.length === 0 ? [] : queuedIssues(store)).filter((each) => each.post.state === "waiting" && isSameRemote(each.remote, remote)).map((each) => [each.post.id, each]));
  return sendWaiting({
    store,
    posts: [...queued.values()].map(({ post }) => post),
    clock,
    signedIn,
    claim: ({ id }, now, sender) => claimIssue(store, queued.get(id)!, remote, since(now), now, sender),
    issueOf: ({ issueId }) => issueId!,
    mayGo: ({ id }) => heldBack(store, queued.get(id)!.repo, remote, "issues") === null,
    send: (claimed: Claimed) => sendIssue(send, repo, claimed, clock),
    take,
    isAsSent: ({ issueId }, { sent }) => isAsSent(store, issueId!, sent),
  });
}

async function sendIssue(send: Send, repo: Repo, { sent, milestone }: Claimed, clock: () => Date): Promise<Heard<RemoteIssue>> {
  const { title, body, labels, assignees, type } = sent;
  const fields = { title, body, ...(labels.length === 0 ? {} : { labels }), ...(assignees.length === 0 ? {} : { assignees }), ...(type === null ? {} : { type }), ...(milestone === null ? {} : { milestone }) };
  const answer = await send({ host: repo.host, path: `repos/${repo.owner}/${repo.name}/issues`, method: "POST", fields }).catch((error: unknown) => ({ sent: false as const, why: "failed" as const, said: String(error) }));
  const heard = hear(answer, clock(), (raw) => {
    const issue = toIssue(raw, remoteName(repo));
    return issue.remoteId === "" || issue.url === "" || issue.title === "" ? null : issue;
  });
  // The account may be free to comment where it may not open an issue.
  return isAccessRefusal(answer) && heard.kind === "waits" && heard.waitUntil === null ? { ...heard, holds: "kind" } : heard;
}
