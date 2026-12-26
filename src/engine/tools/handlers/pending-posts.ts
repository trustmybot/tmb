// Which local issues, notes and decisions are queued to be posted on the remote. What is queued becomes public there, so only the write of
// a user or an agent asks, in its own transaction, and only while the settings name its kind then: no scan of the record ever does.
import { dirname } from "node:path";
import type { Actor, Issue, PendingPost, PendingPostState, PostTarget, Store } from "../../record/index.ts";
import { readSettings, SettingError } from "../../workspace/index.ts";
import { type PostKind, postRemote } from "./fields-sent.ts";

/** A post as an answer gives it, on the issue or the comment it is of. */
export type Posting = { state: PendingPostState; why: string | null };

/** Said of a post the call itself queued. */
export const AT_NEXT_SYNC = "it goes to GitHub at the next sync, under the user's own account";

const shown = ({ state, why }: PendingPost): Posting => ({ state, why });

/** The live post of an issue or a comment, for an answer that shows it; nothing when none is. */
export function postingEntry(store: Store, target: PostTarget): { posting?: Posting } {
  const post = store.pendingPosts.liveOf(target);
  return post === null ? {} : { posting: shown(post) };
}

/** The live posts of an issue's comments, by the comment's id. */
export function commentPostings(store: Store, issueId: string): ReadonlyMap<string, Posting> {
  return new Map(store.pendingPosts.liveOn(issueId).flatMap((post) => (post.commentId === null ? [] : [[post.commentId, shown(post)]])));
}

/** As `postingEntry`, for the answer to the write that queued it: one that waits says when it goes. */
export function queuedEntry(store: Store, target: PostTarget): { posting?: Posting } {
  const { posting } = postingEntry(store, target);
  if (posting === undefined) return {};
  return { posting: posting.state === "waiting" ? { ...posting, why: posting.why ?? AT_NEXT_SYNC } : posting };
}

/** Whether a post of this kind may be queued now; `mirroredOn` is the remote its issue is on, null for a local one. Settings that cannot be read allow none, and the write itself still stands. */
function mayQueue(store: Store, repoId: string, mirroredOn: string | null, kind: PostKind): boolean {
  try {
    return postRemote(dirname(store.folder), readSettings(store), store.repoNameById(repoId), mirroredOn, kind) !== null;
  } catch (error) {
    if (error instanceof SettingError) return false;
    throw error;
  }
}

/** Queues a local issue as a call of a user or an agent left it, or drops its post when that left it closed. Called in the write's transaction; answers whether it is queued. */
export function queueIssue(store: Store, actor: Actor, { id, state, repoId }: Issue): boolean {
  if ((store.mirror.rowOf("issue", id)?.remote_id ?? null) !== null) return false;
  if (state === "closed") {
    dropClosedIssue(store, actor, id);
    return false;
  }
  if (!mayQueue(store, repoId, null, "issues")) return false;
  store.pendingPosts.ask(actor, { issueId: id });
  return true;
}

/** Drops what waits of a local issue that is closed now. */
export function dropClosedIssue(store: Store, actor: Actor, issueId: string): void {
  store.pendingPosts.dropIssue(actor, issueId, "the issue was closed before it was posted");
}

/** Queues a note or a decision just written on an issue that is on the remote, or is itself still to be posted. Called in the write's transaction; answers whether it is queued. */
export function queueComment(store: Store, actor: Actor, issueId: string, commentId: string, kind: "note" | "decision"): boolean {
  const row = store.mirror.rowOf("issue", issueId)!;
  const isMirrored = row.remote_id !== null;
  if (isMirrored ? row.remote_gone_at !== null : store.pendingPosts.liveOf({ issueId }) === null) return false;
  if (!mayQueue(store, String(row.repo_id), isMirrored ? String(row.remote) : null, kind === "note" ? "notes" : "decisions")) return false;
  store.pendingPosts.ask(actor, { commentId });
  return true;
}
