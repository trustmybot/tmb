// A queued note or decision, posted on the remote once as a comment on its issue. The send leaves the record's text: the row takes only where the
// comment is, whether the answer to the send names it or a later read finds it (Folder.comment).
import { dirname } from "node:path";
import { bareIdRefusal, findBareIds, isMovedTo, listsSource, type MirroredRow, type PendingPost, readSettings, sentBody, type Store, SYNCER } from "../engine/index.ts";
import { type Repo, remoteName, repoNamed, toComment } from "./github.ts";
import { claimPost, type Heard, hear, heldBack, isBySender, isLost, isSameRemote, isSendOver, recognised, releaseLost, remotesRead, sayHeldBack, SENDER_UNKNOWN, type SentPost, type SentRound, sendWaiting, type SignedIn } from "./posts.ts";
import { readItem, readItemComments } from "./reader.ts";
import { keyOf, numberInUrl } from "./remote-values.ts";
import type { Answer, Ask, Send } from "./transport.ts";
import type { RemoteComment } from "./types.ts";

/** What a comment's row keeps of what was sent; its issue by the record id. */
type SentComment = SentPost & { issue: string; body: string };

const ISSUE_IS_LOCAL = "its issue is not on GitHub yet; it is sent once the issue is there";

const postKindOf = ({ kind }: MirroredRow) => (kind === "decision" ? "decisions" : "notes");

/**
 * Where an issue is now: its own row, or, once it was transferred to another repository, the row it came back as. The fold links that one to
 * it as `duplicate_of` (Folder.replaced).
 */
function issueNow(store: Store, issue: MirroredRow): MirroredRow {
  let now = issue;
  for (const passed = new Set([issue.id]); now.remote_gone_at !== null; passed.add(now.id)) {
    const next = (store.getIssue(now.id)?.links ?? [])
      .flatMap(({ kind, issueId, targetId }) => (kind === "duplicate_of" && targetId === now.id && !passed.has(issueId) ? [store.mirror.rowOf("issue", issueId)!] : []))
      .find((each) => isMovedTo(now, each));
    if (next === undefined) break;
    now = next;
  }
  return now;
}

/** The queued notes and decisions, each with its issue as it is now. */
const queuedComments = (store: Store): { post: PendingPost; row: MirroredRow; issue: MirroredRow }[] =>
  store.pendingPosts.live().flatMap((post) => {
    if (post.commentId === null) return [];
    const row = store.mirror.rowOf("comment", post.commentId)!;
    return [{ post, row, issue: issueNow(store, store.mirror.rowOf("issue", String(row.issue_id))!) }];
  });

/** Why a note or a decision waits: its issue is local, the settings in force do not post its kind, or no sync reads the repository its issue is in; null when none holds it. */
function whyWaits(store: Store, row: MirroredRow, issue: MirroredRow): string | null {
  if (issue.remote_id === null) return ISSUE_IS_LOCAL;
  const held = heldBack(store, store.repoNameById(String(issue.repo_id)), String(issue.remote), postKindOf(row));
  if (held !== null || remotesRead(store).has(String(issue.remote).toLowerCase())) return held;
  return `its issue is ${issue.remote_url}, and no repo here takes its issues from ${issue.remote}; if that is the repository's new name, point tmb at it, with \`git remote set-url origin\` or issue_remote, to post it`;
}

/** Says on each waiting note and decision that no sync may post now why that is, also where no sync reads its remote. */
export function explainHeldComments(store: Store): void {
  for (const { post, row, issue } of queuedComments(store)) {
    const why = post.state === "waiting" ? whyWaits(store, row, issue) : null;
    if (why !== null) store.pendingPosts.update(SYNCER, post.id, { why });
  }
}

/** The queued note or decision each of these remote comments, none of which the record holds, was posted for. `issueOf` gives the record id of the issue one is on. */
export function commentsPosted(store: Store, comments: readonly RemoteComment[], issueOf: (comment: RemoteComment) => string | null): ReadonlyMap<string, PendingPost> {
  const posts = store.pendingPosts.live().filter(({ state, commentId }) => state === "sending" && commentId !== null);
  if (posts.length === 0) return new Map();
  const unheld = comments.filter(({ on, remoteId }) => on.kind === "issue" && store.mirror.findMirrored("comment", remoteId) === null);
  return recognised(posts, unheld, (sent, comment) => isAsSent(sent, comment) && issueNow(store, store.mirror.rowOf("issue", (sent as SentComment).issue)!).id === issueOf(comment));
}

const isAsSent = (sent: Record<string, unknown>, comment: RemoteComment): boolean => keyOf("body", String(sent.body)) === keyOf("body", comment.body) && isBySender(sent, comment.author);

/** Gives the note or decision of `post` its place on the remote, and settles the post. */
export function settlePostedComment(store: Store, post: PendingPost, comment: RemoteComment): void {
  store.mirror.updateMirrored(SYNCER, "comment", post.commentId!, {
    remote: comment.remote,
    remote_id: comment.remoteId,
    url: comment.url,
    remote_created_at: comment.createdAt,
    remote_updated_at: comment.remoteUpdatedAt,
  });
  store.pendingPosts.update(SYNCER, post.id, { state: "sent", why: null, sendingUntil: null });
}

const AFTER_ONE_SENDING = "an earlier note or decision on its issue is still being sent, or its answer never came, and they go up in the order they were written";

/** Whether an earlier note or decision on these issues, one issue on GitHub, may still be on its way there. */
const isAfterOneSending = (store: Store, id: string, issueIds: readonly string[]): boolean =>
  issueIds.some((issueId) => store.pendingPosts.liveOn(issueId).some((post) => post.commentId !== null && post.state === "sending" && post.id < id));

type Claimed = { until: string; sent: SentComment; number: number };

/** Marks one waiting note or decision as being sent, if it may be sent now; null when it may not, and its row says why. */
function claimComment(store: Store, { id, commentId }: PendingPost, remote: string, since: string, now: Date, sender: string | null | undefined): Claimed | typeof SENDER_UNKNOWN | null {
  return store.transaction(() => {
    if (store.pendingPosts.get(id)?.state !== "waiting") return null;
    const hold = (update: Parameters<Store["pendingPosts"]["update"]>[2]) => void store.pendingPosts.update(SYNCER, id, update);
    const row = store.mirror.rowOf("comment", commentId!)!;
    const issue = issueNow(store, store.mirror.rowOf("issue", String(row.issue_id))!);
    if (row.remote_id !== null) return hold({ state: "sent", why: "it is on GitHub already" }), null;
    if (issue.remote_gone_at !== null) return hold({ state: "refused", why: "its issue is gone from GitHub, so there is nowhere to post it" }), null;
    const why = whyWaits(store, row, issue);
    if (why !== null) return hold({ why }), null;
    const number = numberInUrl(String(issue.remote_url));
    if (number === null || !isSameRemote(String(issue.remote), remote)) return null;
    const body = sentBody(store, { ...row, repo_id: issue.repo_id! }, String(row.body));
    const bareIds = findBareIds(body);
    if (bareIds.length > 0) return hold({ state: "refused", why: bareIdRefusal("its text", bareIds) }), null;
    if (isAfterOneSending(store, id, [String(row.issue_id), issue.id])) return hold({ why: AFTER_ONE_SENDING }), null;
    if (sender === undefined) return SENDER_UNKNOWN;
    const sent: SentComment = { remote, since, sender, issue: issue.id, body };
    const until = claimPost(store, id, sent, now);
    return until === null ? null : { until, sent, number };
  });
}

/** Whether nothing but its turn holds back a note or a decision whose issue is on `remote`. */
function mayGo(store: Store, { commentId }: PendingPost, remote: string): boolean {
  const row = store.mirror.rowOf("comment", commentId!)!;
  const issue = issueNow(store, store.mirror.rowOf("issue", String(row.issue_id))!);
  return isSameRemote(String(issue.remote), remote) && whyWaits(store, row, issue) === null;
}

/** Says on the notes and decisions waiting for `repo`'s remote that what stopped its issues holds them back too. */
export function holdComments(store: Store, repo: Repo, cause: string): void {
  const remote = remoteName(repo);
  sayHeldBack(store, store.pendingPosts.live().filter((post) => post.state === "waiting" && post.commentId !== null && mayGo(store, post, remote)), cause);
}

type Posting = { store: Store; repo: Repo; ask: Ask; send: Send; signedIn: () => Promise<SignedIn>; readBegan: number; clock: () => Date; since: (now: Date) => string; take: (post: PendingPost, comment: RemoteComment) => void };

/**
 * Looks for the notes and decisions whose send has no answer, and which the lists did not show, among the comments of their own issue: a read of
 * the old address follows the issue to where it was transferred, and the lists leave out what moved with it. One not there is set waiting again once it is lost.
 * Answers until when GitHub asked to wait.
 */
async function settleUnheard({ store, repo, ask, readBegan, clock, take }: Posting): Promise<string | null> {
  const unheard = queuedComments(store).filter(({ post }) => isSendOver(post, readBegan, clock()));
  if (unheard.length === 0) return null;
  const remote = remoteName(repo);
  const read = remotesRead(store);
  const settings = readSettings(store);
  // An issue in a repository no sync reads is looked for by the one that reads its repo's issues.
  const isOurs = (issue: MirroredRow) => isSameRemote(read.has(String(issue.remote).toLowerCase()) ? String(issue.remote) : listsSource(dirname(store.folder), settings, store.repoNameById(String(issue.repo_id))).remote, remote);
  for (const [, queued] of Map.groupBy(unheard, ({ issue }) => issue.id)) {
    const { issue } = queued[0]!;
    const posts = queued.map(({ post }) => post);
    const number = numberInUrl(String(issue.remote_url));
    if (number === null || !isOurs(issue)) continue;
    const answer = await readItemComments({ repo: repoNamed(String(issue.remote)), ask, kind: "issue", number, now: clock() });
    if (!answer.ok && answer.waitUntil !== null) return answer.waitUntil;
    if (!answer.ok || answer.missing === 404) {
      const why = `no answer came to its send, and GitHub does not show its issue ${issue.remote_url} now, so it may be there; a later sync looks again`;
      for (const { id } of posts) store.pendingPosts.update(SYNCER, id, { why });
      continue;
    }
    // One held as an ordinary comment came in before its issue was known to be this one.
    const untied = answer.comments.filter(({ remoteId }) => (store.mirror.findMirrored("comment", remoteId)?.kind ?? "comment") === "comment");
    const found = recognised(posts, untied, isAsSent);
    for (const comment of untied) if (found.has(comment.remoteId)) take(found.get(comment.remoteId)!, comment);
    const landed = new Set([...found.values()].map(({ id }) => id));
    releaseLost(store, posts.filter((post) => !landed.has(post.id) && isLost(post, readBegan, clock())));
  }
  return null;
}

/**
 * Posts the notes and decisions queued on issues of `repo`'s remote, or still local, one at a time, those on one issue in the order they were written, after a whole read of
 * its issues and comments that began at `readBegan` was folded. `signedIn` says who sends them, `take` records a comment GitHub answered on its row, and `since` gives the
 * remote's time. Asks the remote nothing when none is queued, and never throws.
 */
export async function postComments(options: Posting): Promise<SentRound> {
  const { store, repo, ask, send, signedIn, clock, since, take } = options;
  const remote = remoteName(repo);
  const waitUntil = await settleUnheard(options);
  if (waitUntil !== null) return { posted: 0, waitUntil, stoppedBy: null };
  const issues = new Map(queuedComments(store).map(({ post, issue }) => [post.id, issue]));
  return sendWaiting({
    store,
    posts: queuedComments(store).flatMap(({ post }) => (post.state === "waiting" ? [post] : [])),
    clock,
    signedIn,
    claim: (post, now, sender) => claimComment(store, post, remote, since(now), now, sender),
    issueOf: ({ id }) => issues.get(id)!.id,
    mayGo: (post) => mayGo(store, post, remote),
    send: (claimed: Claimed) => sendComment(ask, send, repo, claimed, clock),
    take,
    // A note or a decision never changes once written.
    isAsSent: () => true,
  });
}

/** Whether an answer that holds a comment back says so of its issue alone: it moved, is locked or is gone. A 404 may stand for either, so the issue is asked for. */
async function isOfIssueAlone(ask: Ask, repo: Repo, number: number, answer: Answer): Promise<boolean> {
  if (!answer.sent) return false;
  if (answer.status === 404) {
    const issue = await readItem({ repo, ask, kind: "issue", number });
    return issue.ok && issue.gone;
  }
  return answer.status === 410 || (answer.status >= 300 && answer.status < 400) || (answer.status === 403 && /\blocked\b/i.test(answer.body));
}

async function sendComment(ask: Ask, send: Send, repo: Repo, { sent, number }: Claimed, clock: () => Date): Promise<Heard<RemoteComment>> {
  const answer = await send({ host: repo.host, path: `repos/${repo.owner}/${repo.name}/issues/${number}/comments`, method: "POST", fields: { body: sent.body } }).catch((error: unknown) => ({ sent: false as const, why: "failed" as const, said: String(error) }));
  const heard = hear(answer, clock(), (raw) => {
    const comment = toComment(raw, remoteName(repo), false);
    return comment.remoteId === "" || comment.url === "" ? null : comment;
  });
  if (heard.kind !== "waits" || heard.waitUntil !== null || !(await isOfIssueAlone(ask, repo, number, answer))) return heard;
  const isMoved = answer.sent && answer.status < 400;
  const why = isMoved ? "its issue or the repository moved on GitHub; it is posted once a sync finds it at its new address, or tmb is pointed at the repository's new name" : heard.why;
  return { ...heard, holds: "issue", why, cause: why };
}
