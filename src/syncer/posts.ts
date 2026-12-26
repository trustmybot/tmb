// What a post of a local issue, and of a note or a decision, has in common: its row is `sending` from before the request until an answer is
// recorded, so a send whose answer never came is known as one that may have landed. It is looked for in the next whole read that began after
// the send was over, and only what that read does not hold is sent again.
import { dirname } from "node:path";
import { isUnderWay, keptBackfills, type PendingPost, type PostKind, postsNotSent, readSettings, SENDING_MS, type Store, SYNCER } from "../engine/index.ts";
import { type Answer, type Ask, neverLeft, waitAsked } from "./transport.ts";
import type { RemoteItem } from "./types.ts";

/** What every row's `sent` holds beside what was sent: on which remote, and since when, by the remote's own clock where it gave one. */
export type SentPost = { remote: string; since: string };

export const isSameRemote = (one: string | null, other: string): boolean => one?.toLowerCase() === other.toLowerCase();

/** Why the settings in force let no sync post this kind of what an issue of this repo holds on `remote`, in plain words; null when they do. */
export function heldBack(store: Store, repo: string | null, remote: string, kind: PostKind): string | null {
  const blocked = postsNotSent(dirname(store.folder), readSettings(store), repo, remote, kind);
  return blocked === null ? null : `${blocked.why} tmb does not post it; ${blocked.ways} to post it`;
}

/** Who may have made an item tmb posted: the project's account, or the sign-in, which may be a login the setting does not name. With no account set anyone may, as the text alone tells. */
export type Senders = { isAccount: (login: string | null) => boolean; isAccountSet: boolean };
export const isBySender = (store: Store, remote: string, author: string | null, { isAccount, isAccountSet }: Senders): boolean =>
  !isAccountSet || isAccount(author) || (author !== null && isSameRemote(keptBackfills(store, remote).account, author));

/** What an answer to a post says. After `unheard` it may be on the remote all the same. `stop`: the cause holds for every other post too. */
export type Heard<Item> = { kind: "posted"; item: Item } | { kind: "unheard" | "waits"; why: string; stop: boolean; waitUntil: string | null } | { kind: "refused"; why: string };

/** The remote's own words for a refusal, with what it says of each field. */
function saidIn(body: string): string {
  try {
    const { message, errors } = JSON.parse(body) as { message?: unknown; errors?: unknown };
    const details = (Array.isArray(errors) ? errors : []).map((error) => (typeof error === "string" ? error : (error?.message ?? [error?.field, error?.code].filter(Boolean).join(" ")))).filter((detail) => typeof detail === "string" && detail !== "");
    return [...(typeof message === "string" && message !== "" ? [message] : []), ...details].join("; ").slice(0, 500);
  } catch {
    return "";
  }
}

const LOST = "the answer to its send never came, so the next sync looks whether GitHub has it before it is sent again";

/** Reads the answer to a post; `read` gives the item a 2xx answer holds, null when it holds none that can be used. */
export function hear<Item>(answer: Answer, now: Date, read: (raw: Record<string, any>) => Item | null): Heard<Item> {
  const unheard = (stop: boolean, detail: string): Heard<Item> => ({ kind: "unheard", why: `${detail}: ${LOST}`, stop, waitUntil: null });
  const waits = (stop: boolean, why: string, waitUntil: string | null = null): Heard<Item> => ({ kind: "waits", why, stop, waitUntil });
  if (!answer.sent) {
    if (answer.why === "no_client") return waits(true, "gh, GitHub's command line, is not installed; install it and run `gh auth login`");
    if (answer.why === "no_sign_in") return waits(true, "gh is not signed in to GitHub; run `gh auth login`");
    if (answer.why === "failed") return unheard(false, "gh failed");
    return neverLeft(answer) ? waits(true, "GitHub could not be reached; the next sync tries again") : unheard(true, "the connection to GitHub was lost");
  }
  const { status, body } = answer;
  const waitUntil = waitAsked(answer, now);
  if (waitUntil !== null) return waits(true, `GitHub's rate limit is reached; it is sent after ${waitUntil}`, waitUntil);
  if (status === 401) return waits(true, "GitHub refused gh's sign-in; run `gh auth login` again");
  if (status >= 300 && status < 400) return waits(false, "the repository moved on GitHub; point tmb at its new name");
  const said = saidIn(body);
  if (status >= 400 && status < 500 && status !== 408) return { kind: "refused", why: `GitHub refused it (${status})${said === "" ? "" : `: ${said}`}` };
  if (status < 200 || status >= 300) return unheard(false, `GitHub answered ${status}`);
  try {
    const item = read(JSON.parse(body) as Record<string, any>);
    if (item !== null) return { kind: "posted", item };
  } catch {
    // It cannot be read, so nothing is known of what it made.
  }
  return unheard(false, "GitHub's answer could not be read");
}

/** `ask`, and the time by the remote's own clock: `at` its last answer, or by `now` while none named one, and at its `first` answer, null while none did. */
export function remoteClock(ask: Ask): { ask: Ask; at: (now: Date) => string; first: () => string | null } {
  let [first, last] = [Number.NaN, Number.NaN];
  return {
    ask: async (request) => {
      const answer = await ask(request);
      const said = answer.sent ? Date.parse(answer.headers["date"] ?? "") : Number.NaN;
      if (!Number.isNaN(said)) last = said;
      if (Number.isNaN(first)) first = said;
      return answer;
    },
    at: (now) => (Number.isNaN(last) ? now : new Date(last)).toISOString(),
    first: () => (Number.isNaN(first) ? null : new Date(first).toISOString()),
  };
}

/** Marks a waiting row as being sent, with what is sent, before the request is made. Answers the mark by which its sender knows it, null when it was settled meanwhile. */
export function claimPost(store: Store, id: string, sent: SentPost, now: Date): string | null {
  const until = new Date(now.getTime() + SENDING_MS).toISOString();
  return store.pendingPosts.update(SYNCER, id, { state: "sending", why: null, sendingUntil: until, sent }) ? until : null;
}

/** Whether a row is still in the send marked `until`. */
const isInSend = (post: PendingPost | null, until: string | null): boolean => post?.state === "sending" && post.sendingUntil === until;

/** Records that the send marked `until` ended with no answer: the row stays `sending`, over from now on. */
export function endUnheard(store: Store, id: string, until: string, why: string, now: Date): void {
  store.transaction(() => {
    if (isInSend(store.pendingPosts.get(id), until)) store.pendingPosts.update(SYNCER, id, { sendingUntil: now.toISOString(), why });
  });
}

/** Records that the send marked `until` made nothing on the remote. What was kept from being dropped while it was under way, as its issue was closed, is dropped now. */
export function endUnsent(store: Store, id: string, until: string | null, update: { state: "waiting" | "refused"; why: string | null }): void {
  store.transaction(() => {
    const post = store.pendingPosts.get(id);
    if (!isInSend(post, until)) return;
    store.pendingPosts.update(SYNCER, id, { ...update, sendingUntil: null, sent: null });
    if (post!.issueId !== null && store.getIssue(post!.issueId)?.state === "closed") store.pendingPosts.dropIssue(SYNCER, post!.issueId, CLOSED_FIRST);
  });
}
export const CLOSED_FIRST = "the issue was closed before it was posted";

/** Sets waiting again each of `posts` a whole read, begun at `readBegan` and folded since, did not find: its send was over before that read, so it never landed. */
export function releaseUnanswered(store: Store, posts: readonly PendingPost[], readBegan: number, now: Date): void {
  for (const { state, sendingUntil, id } of posts) {
    if (state !== "sending") continue;
    const until = Date.parse(sendingUntil ?? "");
    // One further off than a send can last was set before the clock was put back.
    if (until > readBegan && (isUnderWay(sendingUntil!, now.getTime()) || until <= now.getTime())) continue;
    endUnsent(store, id, sendingUntil, { state: "waiting", why: null });
  }
}

const secondOf = (at: string): number => Math.floor(Date.parse(at) / 1000);

/**
 * The row each of `items`, none of which the record holds, was sent for, by the item's remote id. A row stands for one item: the send that began
 * last before the item was made is the likeliest to have made it, and takes no row an earlier item needs. Rows and items that tie go oldest first.
 */
export function recognised<Item extends RemoteItem>(posts: readonly PendingPost[], items: readonly Item[], isSame: (sent: Record<string, unknown>, item: Item) => boolean): Map<string, PendingPost> {
  const found = new Map<string, PendingPost>();
  let left = posts.filter(({ state, sent }) => state === "sending" && sent !== null).map((post) => ({ post, since: secondOf(String(post.sent!.since)) }));
  for (const item of left.length === 0 ? [] : [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const [best] = left
      .filter(({ post, since }) => since <= secondOf(item.createdAt) && isSame(post.sent!, item))
      .sort((a, b) => b.since - a.since || a.post.id.localeCompare(b.post.id));
    if (best === undefined) continue;
    found.set(item.remoteId, best.post);
    left = left.filter((each) => each !== best);
  }
  return found;
}

/** What one round of sends did: how many posts the remote answered with an item, until when it asked to wait, and whether the cause that ended it holds for every other post too. */
export type SentRound = { posted: number; waitUntil: string | null; isStopped: boolean };

/**
 * Sends these waiting posts one at a time, in their order. `claim` marks one as being sent and answers what to send, null when it may not be
 * sent now, and `take` records the item the remote answered. `isAsSent` says whether the record still says what was sent, so that a refusal
 * of that is one of the post as it is. Never throws.
 */
export async function sendWaiting<Claimed extends { until: string }, Item>(options: {
  store: Store;
  posts: readonly PendingPost[];
  clock: () => Date;
  claim: (post: PendingPost, now: Date) => Claimed | null;
  send: (claimed: Claimed) => Promise<Heard<Item>>;
  take: (post: PendingPost, item: Item) => void;
  isAsSent: (post: PendingPost, claimed: Claimed) => boolean;
}): Promise<SentRound> {
  const { store, clock } = options;
  let posted = 0;
  for (const post of options.posts) {
    const { id } = post;
    let claimed: Claimed | null = null;
    try {
      claimed = options.claim(post, clock());
      if (claimed === null) continue;
      const heard = await options.send(claimed);
      if (heard.kind === "posted") {
        options.take(store.pendingPosts.get(id)!, heard.item);
        posted += 1;
      } else if (heard.kind === "refused") endUnsent(store, id, claimed.until, options.isAsSent(post, claimed) ? { state: "refused", why: heard.why } : { state: "waiting", why: null });
      else {
        if (heard.kind === "unheard") endUnheard(store, id, claimed.until, heard.why, clock());
        else endUnsent(store, id, claimed.until, { state: "waiting", why: heard.why });
        if (heard.stop) return { posted, waitUntil: heard.waitUntil, isStopped: true };
      }
    } catch (error) {
      noteFailure(store, id, claimed !== null, error);
    }
  }
  return { posted, waitUntil: null, isStopped: false };
}

/** One that was claimed stays `sending` until its time runs out, as it may be on the remote. */
function noteFailure(store: Store, id: string, isClaimed: boolean, error: unknown): void {
  try {
    if (!isClaimed) store.pendingPosts.update(SYNCER, id, { why: `tmb failed to send it: ${error instanceof Error ? error.message : String(error)}` });
  } catch {
    // The record cannot be written now, so the row stays as it is for the next sync.
  }
}

/** Records the item the remote answered to the send of `post`: `tie` gives it the post's row, `fold` takes it as any other item. */
export function takeAnswered(store: Store, post: PendingPost, item: { remoteId: string; url: string }, { tie, fold }: { tie: (post: PendingPost) => void; fold: () => void }): void {
  const kind = post.issueId === null ? "comment" : "issue";
  store.transaction(() => {
    const now = store.pendingPosts.get(post.id)!;
    const isLive = store.pendingPosts.update(SYNCER, post.id, { state: "sending", sent: post.sent! });
    const held = store.mirror.findMirrored(kind, item.remoteId);
    if (held === null) return isLive ? tie(post) : fold();
    if (held.id === (post.issueId ?? post.commentId) || !isLive) return;
    // Another read gave it to another post with the same text, so nothing is on the remote for this one yet.
    if (store.pendingPosts.lastSent(kind === "issue" ? { issueId: held.id } : { commentId: held.id })?.state === "sent") return endUnsent(store, post.id, now.sendingUntil, { state: "waiting", why: null });
    store.pendingPosts.update(SYNCER, post.id, { state: "sent", sendingUntil: null, why: `it is on GitHub as ${item.url}, which the record already holds as ${kind} ${held.id}` });
  });
}
