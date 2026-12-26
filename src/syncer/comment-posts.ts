// A queued note or decision, posted on the remote once as a comment on its issue. The record's text stands: the row takes only where the
// comment is, whether the answer to the send names it or a later read finds it (Folder.comment).
import { bareIdRefusal, findBareIds, type MirroredRow, type PendingPost, sentBody, type Store, SYNCER } from "../engine/index.ts";
import { type Repo, remoteName, toComment } from "./github.ts";
import { claimPost, type Heard, hear, heldBack, isBySender, isSameRemote, recognised, releaseUnanswered, type Senders, type SentPost, type SentRound, sendWaiting } from "./posts.ts";
import { keyOf, numberInUrl } from "./remote-values.ts";
import type { Send } from "./transport.ts";
import type { RemoteComment } from "./types.ts";

/** What a comment's row keeps of what was sent; its issue by the record id, which a transfer leaves as it is. */
type SentComment = SentPost & { issue: string; body: string };

const ISSUE_IS_LOCAL = "its issue is not on GitHub yet; it is sent once the issue is there";

const postKindOf = ({ kind }: MirroredRow) => (kind === "decision" ? "decisions" : "notes");

const queuedComments = (store: Store): { post: PendingPost; row: MirroredRow; issue: MirroredRow }[] =>
  store.pendingPosts.live().flatMap((post) => {
    if (post.commentId === null) return [];
    const row = store.mirror.rowOf("comment", post.commentId)!;
    return [{ post, row, issue: store.mirror.rowOf("issue", String(row.issue_id))! }];
  });

/** Why a note or a decision waits: its issue is local, or the settings in force do not post its kind; null when neither holds it. */
function whyWaits(store: Store, row: MirroredRow, issue: MirroredRow): string | null {
  return issue.remote_id === null ? ISSUE_IS_LOCAL : heldBack(store, store.repoNameById(String(issue.repo_id)), String(issue.remote), postKindOf(row));
}

/** Says on each waiting note and decision that no sync may post now why that is, also where no sync reads its remote. */
export function explainHeldComments(store: Store): void {
  for (const { post, row, issue } of queuedComments(store)) {
    const why = post.state === "waiting" ? whyWaits(store, row, issue) : null;
    if (why !== null) store.pendingPosts.update(SYNCER, post.id, { why });
  }
}

/** The queued note or decision each of these remote comments, none of which the record holds, was posted for. `issueOf` gives the record id of the issue one is on. */
export function commentsPosted(store: Store, comments: readonly RemoteComment[], issueOf: (comment: RemoteComment) => string | null, senders: Senders): ReadonlyMap<string, PendingPost> {
  const posts = store.pendingPosts.live().filter(({ state, commentId }) => state === "sending" && commentId !== null);
  if (posts.length === 0) return new Map();
  const unheld = comments.filter(({ on, remoteId }) => on.kind === "issue" && store.mirror.findMirrored("comment", remoteId) === null);
  return recognised(posts, unheld, (sent, comment) => {
    const { issue, body } = sent as SentComment;
    return keyOf("body", body) === keyOf("body", comment.body) && issue === issueOf(comment) && isBySender(store, comment.remote, comment.author, senders);
  });
}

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

type Claimed = { until: string; sent: SentComment; number: number };

/** Marks one waiting note or decision as being sent, if it may be sent now; null when it may not, and its row says why. */
function claimComment(store: Store, { id, commentId }: PendingPost, remote: string, since: string, now: Date): Claimed | null {
  return store.transaction(() => {
    if (store.pendingPosts.get(id)?.state !== "waiting") return null;
    const hold = (update: Parameters<Store["pendingPosts"]["update"]>[2]) => void store.pendingPosts.update(SYNCER, id, update);
    const row = store.mirror.rowOf("comment", commentId!)!;
    const issue = store.mirror.rowOf("issue", String(row.issue_id))!;
    if (row.remote_id !== null) return hold({ state: "sent", why: "it is on GitHub already" }), null;
    if (issue.remote_gone_at !== null) return hold({ state: "refused", why: "its issue is gone from GitHub, so there is nowhere to post it" }), null;
    const why = whyWaits(store, row, issue);
    if (why !== null) return hold({ why }), null;
    const number = numberInUrl(String(issue.remote_url));
    if (number === null || !isSameRemote(String(issue.remote), remote)) return null;
    const body = sentBody(store, { ...row, repo_id: issue.repo_id! }, String(row.body));
    const bareIds = findBareIds(body);
    if (bareIds.length > 0) return hold({ state: "refused", why: bareIdRefusal("its text", bareIds) }), null;
    const sent: SentComment = { remote, since, issue: issue.id, body };
    const until = claimPost(store, id, sent, now);
    return until === null ? null : { until, sent, number };
  });
}

/**
 * Posts the notes and decisions queued on issues of `repo`'s remote, or still local, one at a time in the queue's order, after a whole read of
 * its issues and comments that began at `readBegan` was folded. `take` records a comment GitHub answered on its row, and `since` gives the
 * remote's time. Asks the remote nothing when none is queued, and never throws.
 */
export async function postComments(options: { store: Store; repo: Repo; send: Send; readBegan: number; clock: () => Date; since: (now: Date) => string; take: (post: PendingPost, comment: RemoteComment) => void }): Promise<SentRound> {
  const { store, repo, send, clock, since, take } = options;
  const remote = remoteName(repo);
  // Of an issue that moved since, this remote's comments do not tell whether the send landed.
  const wasRead = queuedComments(store).filter(({ post, issue }) => isSameRemote(String(post.sent?.remote), remote) && isSameRemote(String(issue.remote), remote));
  releaseUnanswered(store, wasRead.map(({ post }) => post), options.readBegan, clock());
  return sendWaiting({
    store,
    posts: queuedComments(store).flatMap(({ post, issue }) => (post.state === "waiting" && (issue.remote_id === null || isSameRemote(String(issue.remote), remote)) ? [post] : [])),
    clock,
    claim: (post, now) => claimComment(store, post, remote, since(now), now),
    send: (claimed: Claimed) => sendComment(send, repo, claimed, clock),
    take,
    // A note or a decision never changes once written.
    isAsSent: () => true,
  });
}

async function sendComment(send: Send, repo: Repo, { sent, number }: Claimed, clock: () => Date): Promise<Heard<RemoteComment>> {
  const answer = await send({ host: repo.host, path: `repos/${repo.owner}/${repo.name}/issues/${number}/comments`, method: "POST", fields: { body: sent.body } }).catch((error: unknown) => ({ sent: false as const, why: "failed" as const, said: String(error) }));
  return hear(answer, clock(), (raw) => {
    const comment = toComment(raw, remoteName(repo), false);
    return comment.remoteId === "" || comment.url === "" ? null : comment;
  });
}
