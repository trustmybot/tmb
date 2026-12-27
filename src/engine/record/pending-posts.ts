// The local issues, notes and decisions that are to be posted on the remote: one row each, written with what it stands for and folded
// from events. A settled row stays, so what was sent can still be read. Which writes ask for a post is decided in
// tools/handlers/pending-posts.ts, and the syncer sends them; this file only finds and writes the rows.
import type { Actor } from "./actor.ts";
import { actorOf, type EventLog } from "./event-log.ts";
import { LIVE_PENDING_POST_STATES, type PendingPostState } from "./values.ts";

/** What a post stands for: a local issue, or a note or decision by its comment's id. */
export type PostTarget = { issueId: string; commentId?: undefined } | { commentId: string; issueId?: undefined };

export type PendingPost = {
  id: string;
  /** The local issue to post, or null for a comment's row; exactly one of the two is set. */
  issueId: string | null;
  commentId: string | null;
  state: PendingPostState;
  /** Why it waits, was refused or was dropped, in plain words; null when the state says it all. */
  why: string | null;
  askedAt: string;
  /** Until when a send of it may reach the remote; null when none was made. */
  sendingUntil: string | null;
  /** What was sent, by which a later read recognises it on the remote; null when nothing was. */
  sent: Record<string, unknown> | null;
  askedBy: Actor;
};

/** What becomes of a row; a field left out stays as it is. */
export type PendingPostUpdate = Partial<Pick<PendingPost, "state" | "why" | "sendingUntil" | "sent">>;

type PendingPostRow = {
  id: string;
  issue_id: string | null;
  comment_id: string | null;
  state: PendingPostState;
  why: string | null;
  asked_at: string;
  sending_until: string | null;
  sent: string | null;
  created_by: string;
};

const toPendingPost = (row: PendingPostRow): PendingPost => ({
  id: row.id,
  issueId: row.issue_id,
  commentId: row.comment_id,
  state: row.state,
  why: row.why,
  askedAt: row.asked_at,
  sendingUntil: row.sending_until,
  sent: row.sent === null ? null : (JSON.parse(row.sent) as Record<string, unknown>),
  askedBy: actorOf(row.created_by),
});

/** How the `why` of a post begins that GitHub refused for want of access, which says nothing against its text. */
const ACCESS_REFUSED = "GitHub refused access";
export const accessRefused = (answer: string): string => `${ACCESS_REFUSED} ${answer}; a later sync tries again`;
/** Whether a post waits as GitHub refused access for it. */
export const isAccessRefused = ({ state, why }: PendingPost): boolean => state === "waiting" && why?.startsWith(ACCESS_REFUSED) === true;
const HELD_BACK = "held back with another post, as ";
/** Why a post that was not tried waits: what stopped another one before it. */
export const heldBackBy = (cause: string): string => `${HELD_BACK}${cause}`;
/** Whether a post waits as GitHub refuses access, to it or to one tried before it. */
export const waitsForAccess = ({ state, why }: PendingPost): boolean => state === "waiting" && why?.replace(HELD_BACK, "").startsWith(ACCESS_REFUSED) === true;

const LIVE = `pending_posts.state IN (${LIVE_PENDING_POST_STATES.map((state) => `'${state}'`).join(", ")})`;
const isLive = ({ state }: { state: PendingPostState }): boolean => (LIVE_PENDING_POST_STATES as readonly PendingPostState[]).includes(state);

export class PendingPostRepository {
  constructor(private readonly log: EventLog) {}

  /** Asks for a post. One already live stays the only one, and waits again when the remote had refused it. */
  ask(actor: Actor, target: PostTarget): PendingPost {
    return this.log.transaction(() => {
      const held = this.liveOf(target);
      if (held === null) {
        const id = this.log.create(actor, "pending_post", { issue_id: target.issueId ?? null, comment_id: target.commentId ?? null, state: "waiting", asked_at: new Date().toISOString() });
        return this.get(id)!;
      }
      if (held.state === "refused") this.update(actor, held.id, { state: "waiting", why: null });
      return this.get(held.id)!;
    });
  }

  /** Changes a live row, and answers whether it was live: a settled one stays as it is, so a send of it must not go on. */
  update(actor: Actor, id: string, { state, why, sendingUntil, sent }: PendingPostUpdate): boolean {
    return this.log.transaction(() => {
      const row = this.log.db.query("SELECT * FROM pending_posts WHERE id = ?").get(id) as PendingPostRow | null;
      if (row === null || !isLive(row)) return false;
      const wanted = { state, why, sending_until: sendingUntil, sent: sent == null ? sent : JSON.stringify(sent) };
      const data = Object.fromEntries(Object.entries(wanted).filter(([column, given]) => given !== undefined && row[column as keyof PendingPostRow] !== given));
      if (Object.keys(data).length > 0) this.log.update(actor, "pending_post", id, data);
      return true;
    });
  }

  /** Drops the live row of an issue that stays local, with those of its comments, which have nowhere to go without it. One being sent is left, as it may be on the remote already. */
  dropIssue(actor: Actor, issueId: string, why: string): void {
    this.log.transaction(() => {
      const held = this.liveOf({ issueId });
      if (held === null || held.state === "sending") return;
      for (const { id, state } of this.liveOn(issueId)) if (state !== "sending") this.update(actor, id, { state: "dropped", why });
    });
  }

  get(id: string): PendingPost | null {
    const row = this.log.db.query("SELECT * FROM pending_posts WHERE id = ?").get(id) as PendingPostRow | null;
    return row === null ? null : toPendingPost(row);
  }

  /** The live row of an issue, or of a comment. */
  liveOf({ issueId, commentId }: PostTarget): PendingPost | null {
    const row = this.log.db.query(`SELECT * FROM pending_posts WHERE ${issueId === undefined ? "comment_id" : "issue_id"} = ? AND ${LIVE}`).get(issueId ?? commentId!) as PendingPostRow | null;
    return row === null ? null : toPendingPost(row);
  }

  /** Every live row: issues before comments, each the oldest first. */
  live(): PendingPost[] {
    return this.liveWhere("TRUE");
  }

  /** The newest row of an issue, or of a comment, of which something was sent that may be, or is, on the remote; null when it has none. */
  lastSent({ issueId, commentId }: PostTarget): PendingPost | null {
    const row = this.log.db.query(`SELECT * FROM pending_posts WHERE ${issueId === undefined ? "comment_id" : "issue_id"} = ? AND sent IS NOT NULL ORDER BY id DESC LIMIT 1`).get(issueId ?? commentId!) as PendingPostRow | null;
    return row === null ? null : toPendingPost(row);
  }

  /**
   * These posts in the order they are to be sent. Those on one issue, which `issueOf` names, keep the order they are given in. Between issues,
   * those of which no post was tried go first, then the one tried longest ago.
   */
  byLastTry(posts: readonly PendingPost[], issueOf: (post: PendingPost) => string): PendingPost[] {
    const lastTry = this.log.db.query("SELECT max(id) AS id FROM events WHERE record_id = ? AND json_extract(data, '$.state') = 'sending'");
    const tried = new Map<string, string>();
    for (const post of posts) {
      const [issue, at] = [issueOf(post), (lastTry.get(post.id) as { id: string | null }).id ?? ""];
      if (at >= (tried.get(issue) ?? "")) tried.set(issue, at);
    }
    const triedAt = (post: PendingPost): string => tried.get(issueOf(post))!;
    return posts.toSorted((a, b) => (triedAt(a) < triedAt(b) ? -1 : triedAt(a) > triedAt(b) ? 1 : 0));
  }

  /** The live rows of an issue and of its comments, its own first. */
  liveOn(issueId: string): PendingPost[] {
    return this.liveWhere("issues.id = ?", issueId);
  }

  /** The live rows of a repo, by its `repos` row: issues before comments, each the oldest first. */
  liveIn(repoId: string): PendingPost[] {
    return this.liveWhere("issues.repo_id = ?", repoId);
  }

  private liveWhere(condition: string, ...values: string[]): PendingPost[] {
    const rows = this.log.db
      .query(
        `SELECT pending_posts.* FROM pending_posts LEFT JOIN comments ON comments.id = pending_posts.comment_id JOIN issues ON issues.id = coalesce(pending_posts.issue_id, comments.issue_id)
         WHERE ${LIVE} AND ${condition} ORDER BY pending_posts.comment_id IS NOT NULL, pending_posts.id`,
      )
      .all(...values) as PendingPostRow[];
    return rows.map(toPendingPost);
  }
}
