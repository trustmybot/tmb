// What a post of a local issue, and of a note or a decision, has in common: its row is `sending` from before the request until an answer is
// recorded, so a send whose answer never came is known as one that may have landed. It is looked for in every whole read that began after
// the send was over, and sent again only once such a read that began LISTED_LATE_MS later does not hold it.
import { dirname } from "node:path";
import { accessRefused, heldBackBy, isAccessRefused, isUnderWay, listsSource, type MirroredRow, type PendingPost, type PostKind, postsNotSent, readSettings, repoOfPost, SENDING_MS, settingsOf, type Store, SYNCER, syncerRuns, workingRepos, workspaceRepos, writtenOut } from "../engine/index.ts";
import type { Repo } from "./github.ts";
import { askSignIn } from "./signed-in.ts";
import { type Answer, type Ask, neverLeft, waitAsked } from "./transport.ts";
import type { RemoteItem } from "./types.ts";

/** What every row's `sent` holds beside what was sent: on which remote, since when, by the remote's own clock where it gave one, and the login gh was signed in as, null for a sign-in with no user. */
export type SentPost = { remote: string; since: string; sender: string | null };

export const isSameRemote = (one: string | null, other: string): boolean => one?.toLowerCase() === other.toLowerCase();

/** Why the settings in force let no sync post this kind of what an issue of this repo holds on `remote`, in plain words; null when they do. */
export function heldBack(store: Store, repo: string | null, remote: string, kind: PostKind): string | null {
  const blocked = postsNotSent(dirname(store.folder), readSettings(store), repo, remote, kind);
  return blocked === null ? null : `${blocked.why} tmb does not post it; ${blocked.ways} to post it`;
}

/** The remotes, in lower case, that a sync reads the issues of. */
export function remotesRead(store: Store): ReadonlySet<string> {
  const settings = readSettings(store);
  const policies = workspaceRepos(store);
  const synced = (policies === null ? [null] : workingRepos(policies)).filter((repo) => syncerRuns(settingsOf(settings, repo)));
  return new Set(synced.flatMap((repo) => listsSource(dirname(store.folder), settings, repo).remote?.toLowerCase() ?? []));
}

/**
 * Whether the poll of `remote` is the one to ask about an item the record holds, whichever repo of the workspace it belongs to: the item is there, or
 * it is in a repository no sync reads, as after a rename, and its repo's issues come from `remote`.
 */
export function isAskedOn(store: Store, remote: string): (row: MirroredRow) => boolean {
  const read = remotesRead(store);
  const settings = readSettings(store);
  const sourceOf = (row: MirroredRow) => listsSource(dirname(store.folder), settings, store.repoNameById(String(repoOfPost(store, row)))).remote;
  return (row) => isSameRemote(read.has(String(row.remote).toLowerCase()) ? String(row.remote) : sourceOf(row), remote);
}

/** Whether `author` may have made what was sent: the login it was sent by, or anyone where the sign-in had no user. */
export const isBySender = (sent: Record<string, unknown>, author: string | null): boolean => typeof sent.sender !== "string" || sent.sender.toLowerCase() === author?.toLowerCase();

/** The sign-in a poll's posts are sent by, or why nothing may be posted, as GitHub did not say. */
export type SignedIn = { login: string | null } | { why: string; waitUntil: string | null };

/** Asks which login gh is signed in as, once however often it is called. */
export function signInOnce(repo: Repo, ask: Ask, clock: () => Date): () => Promise<SignedIn> {
  let asked: Promise<SignedIn> | undefined;
  return () => (asked ??= askSignIn(repo, ask, clock()).then((said) => ("login" in said ? said : { why: `GitHub did not say which login gh is signed in as, by which tmb knows its own post (${said.refusal.why}); the next sync tries again`, waitUntil: said.refusal.waitUntil })));
}

/** Which other posts a cause holds back too: every one, those of its kind, an issue or a comment, or the later ones on the same issue. */
export type Holds = "all" | "kind" | "issue";

/** What an answer to a post says. After `unheard` it may be on the remote all the same. `cause` is what the other posts it holds back say. */
export type Heard<Item> = { kind: "posted"; item: Item } | { kind: "unheard" | "waits"; why: string; cause: string; holds: Holds; waitUntil: string | null } | { kind: "refused"; why: string };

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

/** The statuses by which GitHub refuses access, which says nothing against the text: it can be given back. */
const ACCESS_REFUSED: readonly number[] = [403, 404, 410];

export const isAccessRefusal = (answer: Answer): boolean => answer.sent && ACCESS_REFUSED.includes(answer.status);

const LOST = "the answer to its send never came, so each sync looks whether GitHub has it, and one some minutes on sends it again if GitHub still does not show it";

/** Reads the answer to a post; `read` gives the item a 2xx answer holds, null when it holds none that can be used. */
export function hear<Item>(answer: Answer, now: Date, read: (raw: Record<string, any>) => Item | null): Heard<Item> {
  const unheard = (holds: Holds, detail: string): Heard<Item> => ({ kind: "unheard", why: `${detail}: ${LOST}`, cause: detail, holds, waitUntil: null });
  const waits = (holds: Holds, why: string, waitUntil: string | null = null): Heard<Item> => ({ kind: "waits", why, cause: why, holds, waitUntil });
  if (!answer.sent) {
    if (answer.why === "no_client") return waits("all", "gh, GitHub's command line, is not installed; install it and run `gh auth login`");
    if (answer.why === "no_sign_in") return waits("all", "gh is not signed in to GitHub; run `gh auth login`");
    if (answer.why === "failed") return unheard("issue", "gh failed");
    return neverLeft(answer) ? waits("all", "GitHub could not be reached; the next sync tries again") : unheard("all", "the connection to GitHub was lost");
  }
  const { status, body } = answer;
  const waitUntil = waitAsked(answer, now);
  if (waitUntil !== null) return waits("all", `GitHub's rate limit is reached; it is sent after ${waitUntil}`, waitUntil);
  if (status === 401) return waits("all", "GitHub refused gh's sign-in; run `gh auth login` again");
  if (status >= 300 && status < 400) return waits("issue", "the repository moved on GitHub; point tmb at its new name");
  const said = saidIn(body);
  const words = `(${status})${said === "" ? "" : `: ${said}`}`;
  const refusal = `GitHub refused it ${words}`;
  if (isAccessRefusal(answer)) return waits("all", accessRefused(words));
  if (status === 422 && /submitted too quickly/i.test(said)) return waits("all", `${refusal}; a later sync tries again`);
  if (status >= 400 && status < 500 && status !== 408) return { kind: "refused", why: refusal };
  if (status < 200 || status >= 300) return unheard("issue", `GitHub answered ${status}`);
  try {
    const item = read(JSON.parse(body) as Record<string, any>);
    if (item !== null) return { kind: "posted", item };
  } catch {
    // It cannot be read, so nothing is known of what it made.
  }
  return unheard("issue", "GitHub's answer could not be read");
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

/** Records that the send marked `until` made nothing on the remote. What was kept from being dropped while it was under way, as its issue was closed or was written to while the setting did not name issues, is dropped now. */
export function endUnsent(store: Store, id: string, until: string | null, update: { state: "waiting" | "refused"; why: string | null }): void {
  store.transaction(() => {
    const post = store.pendingPosts.get(id);
    if (!isInSend(post, until)) return;
    store.pendingPosts.update(SYNCER, id, { ...update, sendingUntil: null, sent: null });
    if (post!.issueId === null) return;
    const dropped = store.getIssue(post!.issueId)?.state === "closed" ? CLOSED_FIRST : writtenOut(post!);
    if (dropped !== null) store.pendingPosts.dropIssue(SYNCER, post!.issueId, dropped);
  });
}
export const CLOSED_FIRST = "the issue was closed before it was posted";

/** GitHub lists a new issue some seconds late: a wait costs little, while a second issue is public. */
const LISTED_LATE_MS = 2 * 60_000;

/** Whether a post's send was over before the read that began at `readBegan`, so that this read may find what it made. */
export function isSendOver({ state, sendingUntil }: PendingPost, readBegan: number, now: Date): boolean {
  const until = Date.parse(sendingUntil ?? "");
  // One further off than a send can last was set before the clock was put back.
  return state === "sending" && !(until > readBegan && (isUnderWay(sendingUntil!, now.getTime()) || until <= now.getTime()));
}

/** Whether a post's send was over so long before the read that began at `readBegan` that it never landed if this read does not hold it. */
export const isLost = (post: PendingPost, readBegan: number, now: Date): boolean => isSendOver(post, readBegan - LISTED_LATE_MS, now);

/** Whether a whole read that began at `readBegan` took in all the remote may list late of a post's send. A mark a clock put back left ahead counts as not over yet. */
export const isReadPast = ({ sendingUntil }: PendingPost, readBegan: string | null): boolean => Date.parse(sendingUntil ?? "") + LISTED_LATE_MS <= Date.parse(readBegan ?? "");

/** Sets waiting again each of `lost` a whole read, folded since, did not find: it never landed. */
export function releaseLost(store: Store, lost: readonly PendingPost[]): void {
  for (const { id, sendingUntil } of lost) endUnsent(store, id, sendingUntil, { state: "waiting", why: null });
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

/** What one round of sends did: how many posts the remote answered with an item, until when it asked to wait, and what ended it where that holds back every other post too. */
export type SentRound = { posted: number; waitUntil: string | null; stoppedBy: string | null };

/** What a claim answers for a post it may send, while the poll has not asked yet who sends it. */
export const SENDER_UNKNOWN = "sender unknown";

/** Says on a post why it still waits. */
export function sayWaits(store: Store, id: string, why: string): void {
  store.transaction(() => {
    if (store.pendingPosts.get(id)?.state === "waiting") store.pendingPosts.update(SYNCER, id, { why });
  });
}

/** Says on posts that were not tried what held them back. One GitHub refused access for keeps saying that. */
export function sayHeldBack(store: Store, posts: readonly PendingPost[], cause: string): void {
  store.transaction(() => {
    for (const { id } of posts) if (!isAccessRefused(store.pendingPosts.get(id)!)) sayWaits(store, id, heldBackBy(cause));
  });
}

/**
 * Sends these waiting posts one at a time, those on one issue in the order given, and after one of them that was not sent, or may not have
 * landed, no later one: only a refusal of its own text lets them pass. Issues of which nothing was tried go first, then the
 * one tried longest ago (`byLastTry`), so one that is always refused holds back no other issue for good. `mayGo` says whether the settings let a post go to this remote, so that only such a one is said to be held back by another. `signedIn` says who sends them, asked only once one may be sent. `claim` marks one
 * as being sent by that login and answers what to send, null when it may not be sent now. `issueOf` names the issue a post is on, and `take` records the item the remote answered. `isAsSent` says whether the record still says what was sent, so that a refusal
 * of that is one of the post as it is. Never throws.
 */
export async function sendWaiting<Claimed extends { until: string }, Item>(options: {
  store: Store;
  posts: readonly PendingPost[];
  clock: () => Date;
  signedIn: () => Promise<SignedIn>;
  claim: (post: PendingPost, now: Date, sender: string | null | undefined) => Claimed | typeof SENDER_UNKNOWN | null;
  issueOf: (post: PendingPost) => string;
  mayGo: (post: PendingPost) => boolean;
  send: (claimed: Claimed) => Promise<Heard<Item>>;
  take: (post: PendingPost, item: Item) => void;
  isAsSent: (post: PendingPost, claimed: Claimed) => boolean;
}): Promise<SentRound> {
  const { store, clock } = options;
  let posted = 0;
  let sender: string | null | undefined;
  const heldIssues = new Map<string, string>();
  const posts = store.pendingPosts.byLastTry(options.posts, options.issueOf);
  for (const [at, post] of posts.entries()) {
    const { id } = post;
    const holdRest = (cause: string) => sayHeldBack(store, posts.slice(at + 1).filter((each) => options.mayGo(each)), cause);
    let claimed: Claimed | null = null;
    try {
      const held = heldIssues.get(options.issueOf(post));
      if (held !== undefined) {
        sayHeldBack(store, [post], held);
        continue;
      }
      let answer = options.claim(post, clock(), sender);
      if (answer === SENDER_UNKNOWN) {
        const signedIn = await options.signedIn();
        if ("why" in signedIn) {
          sayWaits(store, id, signedIn.why);
          holdRest(signedIn.why);
          return { posted, waitUntil: signedIn.waitUntil, stoppedBy: signedIn.why };
        }
        sender = signedIn.login;
        answer = options.claim(post, clock(), sender);
      }
      if (answer === null || answer === SENDER_UNKNOWN) continue;
      claimed = answer;
      const heard = await options.send(claimed);
      if (heard.kind === "posted") {
        options.take(store.pendingPosts.get(id)!, heard.item);
        posted += 1;
      } else if (heard.kind === "refused") endUnsent(store, id, claimed.until, options.isAsSent(post, claimed) ? { state: "refused", why: heard.why } : { state: "waiting", why: null });
      else {
        if (heard.kind === "unheard") endUnheard(store, id, claimed.until, heard.why, clock());
        else endUnsent(store, id, claimed.until, { state: "waiting", why: heard.why });
        if (heard.holds === "all" || heard.holds === "kind") {
          holdRest(heard.cause);
          return { posted, waitUntil: heard.waitUntil, stoppedBy: heard.holds === "all" ? heard.cause : null };
        }
        heldIssues.set(options.issueOf(post), heard.cause);
      }
    } catch (error) {
      noteFailure(store, id, claimed !== null, error);
      heldIssues.set(options.issueOf(post), "tmb failed to send it");
    }
  }
  return { posted, waitUntil: null, stoppedBy: null };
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
    const isLive = store.pendingPosts.update(SYNCER, post.id, { state: "sending", sent: writtenOut(now) === null ? post.sent! : { ...post.sent!, writtenOut: writtenOut(now) } });
    const held = store.mirror.findMirrored(kind, item.remoteId);
    if (held === null) return isLive ? tie(post) : fold();
    if (held.id === (post.issueId ?? post.commentId) || !isLive) return;
    // Another read gave it to another post with the same text, so nothing is on the remote for this one yet.
    if (store.pendingPosts.lastSent(kind === "issue" ? { issueId: held.id } : { commentId: held.id })?.state === "sent") return endUnsent(store, post.id, now.sendingUntil, { state: "waiting", why: null });
    store.pendingPosts.update(SYNCER, post.id, { state: "sent", sendingUntil: null, why: `it is on GitHub as ${item.url}, which the record already holds as ${kind} ${held.id}` });
  });
}
