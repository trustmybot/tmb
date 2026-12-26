// Which local issues, notes and decisions are queued to be posted on the remote. What is queued becomes public there, so only the write of
// a user or an agent asks, in its own transaction, and only while the settings name its kind then: no scan of the record ever does. An issue
// that was never queued is older than the setting, and its whole text would go up with the first change, so only the user's edit queues it.
import { dirname } from "node:path";
import { type Actor, type Issue, type PendingPost, type PendingPostState, type PostTarget, type Store, SYNCER } from "../../record/index.ts";
import { readSettings, SettingError } from "../../workspace/index.ts";
import { kindLeft, type PostKind, postRemote } from "./fields-sent.ts";

/** A post as an answer gives it, on the issue or the comment it is of. */
export type Posting = { state: PendingPostState; why: string | null };

/** Said of a post the call itself queued. */
export const AT_NEXT_SYNC = "it goes to GitHub at the next sync, under the account gh is signed in as";

/** Said of an agent's edit of an issue that was never queued. */
export const OLDER_ISSUE_STAYS = "it stays in tmb: it was never queued for GitHub, and an agent's edit does not publish an older issue; the user's own edit does, with its whole text";
/** Said of a note or a decision whose kind the settings post, on an issue that is not going to the remote. */
export const ISSUE_STAYS = "it stays in tmb, as its issue is not on GitHub and is not queued to go there";

/** What a write came to for the remote: its post is queued, or it stays here for a reason its caller could not expect; null when the settings post nothing of it. */
export type Asked = "queued" | { notPosted: string } | null;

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

/** As `postingEntry`, for the answer to the write that asked: one that waits says when it goes, and one that stays here says why. */
export function askedEntry(store: Store, asked: Asked, target: PostTarget): { posting?: Posting; notPosted?: string } {
  if (asked !== "queued") return asked ?? {};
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

/** Queues a local issue as a call of a user or an agent left it, `isNew` when the call made it, or drops its post when that left it closed. Called in the write's transaction. */
export function queueIssue(store: Store, actor: Actor, { id, state, repoId }: Issue, isNew = false): Asked {
  if ((store.mirror.rowOf("issue", id)?.remote_id ?? null) !== null) return null;
  if (state === "closed") {
    dropClosedIssue(store, actor, id);
    return null;
  }
  if (!mayQueue(store, repoId, null, "issues")) return null;
  if (!isNew && actor.kind !== "human" && !store.pendingPosts.wasAsked({ issueId: id })) return { notPosted: OLDER_ISSUE_STAYS };
  store.pendingPosts.ask(actor, { issueId: id });
  return "queued";
}

/** Drops what waits of a local issue that is closed now. */
export function dropClosedIssue(store: Store, actor: Actor, issueId: string): void {
  store.pendingPosts.dropIssue(actor, issueId, "the issue was closed before it was posted");
}

/** Queues a note or a decision just written on an issue that is on the remote, or is itself still to be posted. Called in the write's transaction. */
export function queueComment(store: Store, actor: Actor, issueId: string, commentId: string, kind: "note" | "decision"): Asked {
  const row = store.mirror.rowOf("issue", issueId)!;
  const isMirrored = row.remote_id !== null;
  if (row.remote_gone_at !== null) return null;
  if (!mayQueue(store, String(row.repo_id), isMirrored ? String(row.remote) : null, kind === "note" ? "notes" : "decisions")) return null;
  if (!isMirrored && store.pendingPosts.liveOf({ issueId }) === null) return { notPosted: ISSUE_STAYS };
  store.pendingPosts.ask(actor, { commentId });
  return "queued";
}

/** What a post is of, with the issue it is on. */
export function postSubject(store: Store, { issueId, commentId }: PendingPost): { kind: "issue" | "note" | "decision"; issue: Issue } {
  if (issueId !== null) return { kind: "issue", issue: store.getIssue(issueId)! };
  const comment = store.mirror.rowOf("comment", commentId!)!;
  return { kind: comment.kind === "decision" ? "decision" : "note", issue: store.getIssue(String(comment.issue_id))! };
}

const SETTING_KIND = { issue: "issues", note: "notes", decision: "decisions" } as const satisfies Record<string, PostKind>;

/**
 * Drops, as the syncer, each post whose kind the setting in force for its repo no longer names, so that it does not go up once the kind is
 * named again. One being sent is left until its send is settled, as it may be on the remote. Settings that cannot be read drop nothing.
 */
export function dropPostsNotNamed(store: Store): void {
  const posts = store.pendingPosts.live().filter(({ state }) => state !== "sending");
  if (posts.length === 0) return;
  try {
    const settings = readSettings(store);
    for (const post of posts) {
      const { kind, issue } = postSubject(store, post);
      const why = kindLeft(settings, store.repoNameById(issue.repoId), SETTING_KIND[kind]);
      if (why === null) continue;
      if (kind === "issue") store.pendingPosts.dropIssue(SYNCER, issue.id, why);
      else store.pendingPosts.update(SYNCER, post.id, { state: "dropped", why });
    }
  } catch (error) {
    if (!(error instanceof SettingError)) throw error;
  }
}

/** How many posts were refused and how many are not sent yet, by the workspace name of their repo, null for the project folder. */
export function postCounts(store: Store): ReadonlyMap<string | null, { refused: number; waiting: number }> {
  const counts = new Map<string | null, { refused: number; waiting: number }>();
  for (const post of store.pendingPosts.live()) {
    const repo = store.repoNameById(postSubject(store, post).issue.repoId);
    const count = counts.get(repo) ?? { refused: 0, waiting: 0 };
    count[post.state === "refused" ? "refused" : "waiting"] += 1;
    counts.set(repo, count);
  }
  return counts;
}
