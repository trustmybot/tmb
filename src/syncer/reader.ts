// The read: what changed on the remote since the last one. Cheapest first — one conditional
// request per list, and a list that answers "not modified" costs nothing. Requests go one after
// another, a wait the remote asks for is handed back to be obeyed, and nothing here throws.
import { DETAILS_BATCH, detailsQuery, type FieldGroupName, firstPage, type HistoryFieldName, historyQuery, historyVariables, isHistoryField, lackedHistoryFields, grantsProjectScope, GRAPHQL_PATH, isGithubHost, isPullRequestInIssues, itemCommentsPath, itemPath, lackedGroups, laterPage, newestFirst, refusesProjectScope, remoteName, repoPath, reviewedPath, SEARCH_RESULTS_MAX, sincePage, toComment, toDetails, toHistory, toIssue, toMilestone, toPullRequest, toRelease, toTag } from "./github.ts";
import type { ItemKind, Repo } from "./github.ts";
import { nextPage, waitAsked } from "./transport.ts";
import type { Answer, Ask } from "./transport.ts";
import { LISTS, RELEASE_LISTS } from "./types.ts";
import type { BaseCommit, Cannot, Changes, DetailsAnswer, ItemAnswer, Kept, ListKept, ListName, ReadAnswer, RemoteComment, RemoteDetails } from "./types.ts";

/** No triggered read sooner than this after the last one. */
export const FLOOR_MS = 2 * 60_000;
/** How often the lists are read whole: the issues, pull requests and milestones to find what was deleted, the releases and tags also for what changed past their first page. */
export const FULL_PASS_MS = 7 * 24 * 60 * 60_000;
const PAGE_LIMIT = 100;

export type ReadOptions = {
  /** The repository to read, or null when origin names none. */
  repo: Repo | null;
  kept: Kept;
  ask: Ask;
  now?: Date;
  /** A read someone asked for by hand: it ignores the floor, never the remote's wait. */
  force?: boolean;
  /** The most pages one list may take in one read. */
  pageLimit?: number;
  /** Imports only the issues open on the remote; a read after the import still sees their closes. */
  openIssuesOnly?: boolean;
  /** The lists to read; left out, every list but the releases and tags, which are read only when named. */
  lists?: readonly ListName[];
};

/** The resume mark of an issues list whose import of the open issues alone is not finished. */
const OPEN_IMPORT = "open";
/** The resume mark of a list read by its since-time that was cut short: what is past that time is not read yet. */
const CUT_SHORT = "more";

/** Why the remote gave no answer, with the wait it asked for. */
export type Refusal = { cannot: Cannot; why: string; waitUntil: string | null };
type Raw = Record<string, any>;

export async function readRemote(options: ReadOptions): Promise<ReadAnswer> {
  const { repo, kept, ask } = options;
  const now = options.now ?? new Date();
  const pageLimit = options.pageLimit ?? PAGE_LIMIT;
  if (repo === null) return { ok: false, cannot: "not_github", why: "origin names no GitHub repository", keep: kept };
  if (kept.waitUntil !== null && now.getTime() < Date.parse(kept.waitUntil)) {
    return { ok: false, cannot: "too_soon", why: `the remote asked for a wait until ${kept.waitUntil}`, keep: kept };
  }
  if (!options.force && kept.notBefore !== null && now.getTime() < Date.parse(kept.notBefore)) {
    return { ok: false, cannot: "too_soon", why: `read less than two minutes ago; next at ${kept.notBefore}`, keep: kept };
  }

  const remote = remoteName(repo);
  const notBefore = new Date(now.getTime() + FLOOR_MS).toISOString();
  const lists: Partial<Record<ListName, ListKept>> = {};
  const raws: Record<ListName, Raw[]> = { issues: [], comments: [], review_comments: [], pull_requests: [], milestones: [], releases: [], tags: [] };
  const whole: Partial<Record<ListName, boolean>> = {};
  const incomplete: ListName[] = [];
  let requests = 0;
  let changed = false;

  for (const list of options.lists ?? LISTS.filter((each) => !RELEASE_LISTS.includes(each))) {
    const held = kept.lists[list] ?? { tag: null, since: null };
    // A changed release may name a tag the record holds under another, so its commit is read with it.
    const before = list === "tags" && whole.releases !== undefined ? { ...held, tag: null } : held;
    const read = await readList(repo, list, before, ask, now, pageLimit, options.openIssuesOnly === true);
    requests += read.requests;
    if ("refusal" in read) {
      // Nothing is half kept: the lists stay where they were, so the next read asks again.
      const { cannot, why, waitUntil } = read.refusal;
      return { ok: false, cannot, why, keep: { lists: kept.lists, notBefore, waitUntil: waitUntil ?? null } };
    }
    lists[list] = read.keep;
    if (read.modified) changed = true;
    if (!read.complete) incomplete.push(list);
    raws[list] = read.items;
    if (read.modified) whole[list] = read.whole === true;
  }

  const changes: Changes = {
    issues: raws.issues.filter((raw) => !isPullRequestInIssues(raw)).map((raw) => toIssue(raw, remote)),
    comments: [...raws.comments.map((raw) => toComment(raw, remote, false)), ...raws.review_comments.map((raw) => toComment(raw, remote, true))],
    pullRequests: raws.pull_requests.map((raw) => toPullRequest(raw, remote)),
    milestones: raws.milestones.map((raw) => toMilestone(raw, remote)),
    ...(whole.releases === undefined && whole.tags === undefined
      ? {}
      : {
          releases: {
            remote,
            releases: whole.releases === undefined ? null : { items: raws.releases.map(toRelease), whole: whole.releases },
            tags: whole.tags === undefined ? null : { items: raws.tags.map(toTag), whole: whole.tags },
          },
        }),
  };
  return { ok: true, remote, changed, incomplete, requests, keep: { lists, notBefore, waitUntil: null }, ...changes };
}

type ListRead = { requests: number } & ({ refusal: Refusal } | { modified: boolean; complete: boolean; items: Raw[]; keep: ListKept; whole?: boolean });

async function readList(repo: Repo, list: ListName, before: ListKept, ask: Ask, now: Date, pageLimit: number, openIssuesOnly: boolean): Promise<ListRead> {
  let requests = 0;
  // Only the open issues are imported when the Human chose so: from the start, and until that
  // import is done. Every later read lists all issues changed since it, so a close comes in.
  const openOnly = list === "issues" && openIssuesOnly && (before.since === null || before.resume === OPEN_IMPORT);
  const page = async (path: string, tag: string | null): Promise<Page> => {
    const answer = await ask({ host: repo.host, path, tag });
    if (answer.sent && answer.status === 304) return { notModified: true };
    requests += 1;
    const refusal = refusalOf(answer, repo, now);
    if (refusal !== null) return { refusal };
    const sent = answer as Extract<Answer, { sent: true }>;
    let items: unknown;
    try {
      items = JSON.parse(sent.body);
    } catch {
      items = null;
    }
    if (!Array.isArray(items)) return { refusal: { cannot: isGithubHost(repo.host) ? "failed" : "not_github", why: "the remote's answer was not a list", waitUntil: null } };
    return { items: items as Raw[], tag: sent.headers["etag"] ?? null, next: nextPage(sent.headers) };
  };
  const fresh = (items: Raw[]): Raw[] => items.filter((item) => before.since === null || String(item.updated_at) >= before.since);
  const latest = (items: Raw[]): string | null => items.reduce<string | null>((max, item) => (typeof item.updated_at === "string" && (max === null || item.updated_at > max) ? item.updated_at : max), before.since);

  if (RELEASE_LISTS.includes(list)) {
    const read = await readFromFirstPage(repo, list, before, page, pageLimit, now);
    return { requests, ...read };
  }
  if (newestFirst(list) && sincePage(repo, list, null) === null) {
    const read = await readNewestFirst(repo, list, before, page, pageLimit);
    return { requests, ...read };
  }

  const first = await page(firstPage(repo, list, openOnly), before.tag);
  if ("refusal" in first) return { requests, refusal: first.refusal };
  if ("notModified" in first) return { requests, modified: false, complete: true, items: [], keep: before };

  const oldest = first.items.reduce<string | null>((min, item) => (typeof item.updated_at === "string" && (min === null || item.updated_at < min) ? item.updated_at : min), null);
  const holdsAll = first.next === null || (newestFirst(list) && before.since !== null && oldest !== null && oldest < before.since);
  if (holdsAll) {
    const items = fresh(first.items);
    return { requests, modified: true, complete: true, items, keep: { tag: first.tag, since: latest(items), resume: null } };
  }

  // More than one page changed. A list that takes "updated since" is read oldest change first,
  // so a read cut short moves its since-time forward and the next one carries on from there.
  const resumable = sincePage(repo, list, before.since, openOnly);
  const items: Raw[] = resumable === null ? [...first.items] : [];
  let next: string | null = resumable ?? first.next;
  let pages = 1;
  while (next !== null && pages < pageLimit) {
    const more = await page(next, null);
    if ("refusal" in more) return { requests, refusal: more.refusal };
    if ("notModified" in more) break;
    items.push(...more.items);
    next = more.next;
    pages += 1;
  }
  const complete = next === null;
  const kept = fresh(items);
  if (resumable !== null) {
    return { requests, modified: true, complete, items: kept, keep: { tag: complete ? first.tag : null, since: latest(kept), resume: complete ? null : openOnly ? OPEN_IMPORT : CUT_SHORT } };
  }
  // A list in no order of change spans pages its first page's tag does not cover: no tag is
  // kept, every read lists it all, and a read cut short does not move its since-time.
  return { requests, modified: true, complete, items: kept, keep: { tag: null, since: complete ? latest(kept) : before.since } };
}

type Page = { refusal: Refusal } | { notModified: true } | { items: Raw[]; tag: string | null; next: string | null };
/** Where a read cut short stopped: the last page read, and the time below which all is already read. */
type Resume = { page: number; until: string | null };

function resumeOf(kept: string | null | undefined): Resume | null {
  try {
    const found = JSON.parse(kept ?? "null") as Resume | null;
    return found !== null && Number.isInteger(found.page) && found.page > 0 ? { page: found.page, until: typeof found.until === "string" ? found.until : null } : null;
  } catch {
    return null;
  }
}

/**
 * A list that comes newest change first and takes no "updated since". The head is read from the
 * first page down to the kept time. A read cut short keeps the page it stopped at, and the next
 * read carries on below it after reading the new head. A change only ever moves an item to the
 * front and pushes the others to later pages, so nothing unread slips above the kept page.
 */
async function readNewestFirst(
  repo: Repo,
  list: ListName,
  before: ListKept,
  page: (path: string, tag: string | null) => Promise<Page>,
  pageLimit: number,
): Promise<{ refusal: Refusal } | { modified: boolean; complete: boolean; items: Raw[]; keep: ListKept }> {
  const older = (items: Raw[], than: string | null): boolean => than !== null && items.some((item) => String(item.updated_at) < than);
  const pending = resumeOf(before.resume);
  const items: Raw[] = [];
  let pages = 0;
  let tag = before.tag;
  let resume: Resume | null = pending;

  const first = await page(firstPage(repo, list), before.tag);
  if ("refusal" in first) return { refusal: first.refusal };
  if ("notModified" in first && pending === null) return { modified: false, complete: true, items: [], keep: before };
  if (!("notModified" in first)) {
    tag = first.tag;
    let current = first;
    for (;;) {
      pages += 1;
      items.push(...current.items);
      // The head ends at the kept time, or at the list's end, which leaves nothing below to read.
      if (current.next === null) resume = null;
      if (current.next === null || older(current.items, before.since)) break;
      if (pages >= pageLimit) {
        // The head itself was cut short: carry on below it, down to what was already read.
        resume = { page: pages, until: pending === null ? before.since : pending.until };
        break;
      }
      const more = await page(current.next, null);
      if ("refusal" in more) return { refusal: more.refusal };
      if ("notModified" in more) break;
      current = more;
    }
  }

  // The part an earlier read left: from the page after the one it stopped at. At least one page
  // of it is read whatever the head took, so every read moves forward.
  if (pending !== null && resume === pending) {
    let at = pending.page;
    let read = 0;
    for (;;) {
      const more = await page(laterPage(repo, list, at + 1), null);
      if ("refusal" in more) return { refusal: more.refusal };
      if ("notModified" in more) break;
      at += 1;
      read += 1;
      items.push(...more.items);
      if (more.next === null || older(more.items, pending.until)) {
        resume = null;
        break;
      }
      resume = { page: at, until: pending.until };
      if (pages + read >= pageLimit) break;
    }
  }

  // An ordinary read drops what is older than the kept time. A read that is catching up returns
  // all it read: an item seen twice is the same value, and the caller skips what it holds.
  const catchingUp = pending !== null || resume !== null;
  const seen = new Set<string>();
  const kept = items.filter((item) => {
    const id = String(item.node_id);
    if (seen.has(id) || (!catchingUp && before.since !== null && String(item.updated_at) < before.since)) return false;
    seen.add(id);
    return true;
  });
  const since = items.reduce<string | null>((max, item) => (typeof item.updated_at === "string" && (max === null || item.updated_at > max) ? item.updated_at : max), before.since);
  return { modified: true, complete: resume === null, items: kept, keep: { tag, since, resume: resume === null ? null : JSON.stringify(resume) } };
}

/**
 * The releases or the tags: neither list takes "updated since" nor comes in order of change, and a tag has no time.
 * The first page's tag says whether to read, and a read that finds it changed goes through every page. A change on a
 * later page alone, as an old release's edit, is seen at the next such read, FULL_PASS_MS after the last at most: to
 * page through every tag at each poll would cost more than such a change is worth. A read cut short carries on from the
 * page after the one it stopped at. `whole` says this read alone took the list from start to end.
 */
async function readFromFirstPage(
  repo: Repo,
  list: ListName,
  before: ListKept,
  page: (path: string, tag: string | null) => Promise<Page>,
  pageLimit: number,
  now: Date,
): Promise<{ refusal: Refusal } | { modified: boolean; complete: boolean; items: Raw[]; keep: ListKept; whole: boolean }> {
  const pending = resumeOf(before.resume);
  const due = before.since === null || now.getTime() - Date.parse(before.since) >= FULL_PASS_MS;
  let current = await page(pending === null ? firstPage(repo, list) : laterPage(repo, list, pending.page + 1), pending === null && !due ? before.tag : null);
  if ("refusal" in current) return { refusal: current.refusal };
  if ("notModified" in current) return { modified: false, complete: true, items: [], keep: before, whole: false };
  const { tag, since } = pending === null ? { tag: current.tag, since: now.toISOString() } : before;
  const items = [...current.items];
  let at = pending === null ? 1 : pending.page + 1;
  for (let pages = 1; current.next !== null && pages < pageLimit; pages += 1) {
    const more = await page(current.next, null);
    if ("refusal" in more) return { refusal: more.refusal };
    if ("notModified" in more) break;
    items.push(...more.items);
    current = more;
    at += 1;
  }
  const complete = current.next === null;
  const resume = complete ? null : JSON.stringify({ page: at, until: null } satisfies Resume);
  return { modified: true, complete, items, keep: { tag, since, resume }, whole: complete && pending === null };
}

/** Why an answer is no good, or null when it is one. */
export function refusalOf(answer: Answer, repo: Repo, now: Date): Refusal | null {
  const github = isGithubHost(repo.host);
  if (!answer.sent) {
    if (answer.why === "no_network" || github) return { cannot: answer.why, why: answer.said, waitUntil: null };
    return { cannot: "not_github", why: `${repo.host} did not answer as GitHub: ${answer.said}`, waitUntil: null };
  }
  if (answer.status === 200) return null;
  const waitUntil = waitAsked(answer, now);
  if (waitUntil !== null) return { cannot: "rate_limited", why: `the remote asked for a wait until ${waitUntil}`, waitUntil };
  if (!github) return { cannot: "not_github", why: `${repo.host} answered ${answer.status}`, waitUntil: null };
  if (answer.status === 401) return { cannot: "no_sign_in", why: "the remote refused the sign-in (401)", waitUntil: null };
  const message = messageOf(answer.body);
  return { cannot: "failed", why: `the remote answered ${answer.status}${message === "" ? "" : `: ${message}`}`, waitUntil: null };
}

function messageOf(body: string): string {
  try {
    const message = (JSON.parse(body) as Raw).message;
    return typeof message === "string" ? message.slice(0, 200) : "";
  } catch {
    return "";
  }
}

/**
 * Asks for one item directly: the only way to learn it was deleted. An item that moved to another
 * repository comes back naming the repository it is in now.
 */
export async function readItem(options: { repo: Repo; ask: Ask; kind: ItemKind; number: number; now?: Date }): Promise<ItemAnswer> {
  const { repo, ask, kind, number } = options;
  const answer = await ask({ host: repo.host, path: itemPath(repo, kind, number) });
  if (answer.sent && (answer.status === 404 || answer.status === 410)) return { ok: true, gone: true };
  const refusal = refusalOf(answer, repo, options.now ?? new Date());
  if (refusal !== null) return { ok: false, ...refusal };
  let raw: unknown;
  try {
    raw = JSON.parse((answer as Extract<Answer, { sent: true }>).body);
  } catch {
    raw = null;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, cannot: "failed", why: "the remote's answer was not an item", waitUntil: null };
  // The issues address answers a pull request's number too; that is no issue.
  if (kind === "issue" && isPullRequestInIssues(raw as Raw)) return { ok: true, gone: true };
  const remote = remoteName(repo);
  const item =
    kind === "issue" ? toIssue(raw as Raw, remote)
    : kind === "pull_request" ? toPullRequest(raw as Raw, remote)
    : kind === "milestone" ? toMilestone(raw as Raw, remote)
    : toComment(raw as Raw, remote, kind === "review_comment");
  return { ok: true, gone: false, item };
}

/** Whether two names lead to one repository on GitHub, as they do once it was renamed or moved; null when GitHub does not say. */
export async function isSameRepository(ask: Ask, one: Repo, other: Repo): Promise<boolean | null> {
  const ids: unknown[] = [];
  for (const repo of [one, other]) {
    const answer = await ask({ host: repo.host, path: repoPath(repo) });
    try {
      ids.push(answer.sent && answer.status === 200 ? (JSON.parse(answer.body) as Raw | null)?.id : undefined);
    } catch {
      return null;
    }
    if (ids.at(-1) == null) return null;
  }
  return ids[0] === ids[1];
}

/**
 * Asks for one issue's or pull request's own comments, a pull request's review comments too. One
 * the remote no longer has has none, and `missing` is then what it answered: 410 for a deleted one, 404 also for one out of reach.
 */
export async function readItemComments(options: { repo: Repo; ask: Ask; kind: "issue" | "pull_request"; number: number; now?: Date }): Promise<{ ok: true; comments: RemoteComment[]; missing: 404 | 410 | null } | ({ ok: false } & Refusal)> {
  const { repo, ask, kind, number } = options;
  const remote = remoteName(repo);
  const comments: RemoteComment[] = [];
  let missing: 404 | 410 | null = null;
  for (const review of kind === "issue" ? [false] : [false, true]) {
    let path: string | null = itemCommentsPath(repo, number, review);
    for (let pages = 0; path !== null && pages < PAGE_LIMIT; pages += 1) {
      let answer: Answer;
      try {
        answer = await ask({ host: repo.host, path });
      } catch (error) {
        return { ok: false, cannot: "failed", why: error instanceof Error ? error.message : String(error), waitUntil: null };
      }
      if (answer.sent && (answer.status === 404 || answer.status === 410)) {
        missing = answer.status;
        break;
      }
      const refusal = refusalOf(answer, repo, options.now ?? new Date());
      if (refusal !== null) return { ok: false, ...refusal };
      const sent = answer as Extract<Answer, { sent: true }>;
      let raw: unknown;
      try {
        raw = JSON.parse(sent.body);
      } catch {
        raw = null;
      }
      if (!Array.isArray(raw)) return { ok: false, cannot: "failed", why: "the remote's answer was not a list", waitUntil: null };
      comments.push(...(raw as Raw[]).map((one) => toComment(one, remote, review)));
      path = nextPage(sent.headers);
    }
  }
  return { ok: true, comments, missing };
}

/**
 * Where a search for reviews goes on: from the time of change `since`, null for the start. `created` is there only while
 * more pull requests changed in that one second than a search gives: those are read by when they were opened, from `created`.
 */
export type SearchPlace = { since: string | null; created?: string | null };

/**
 * What a search for the pull requests a login reviewed found, by number. `left` is null once all was read, else the
 * place the next search goes on from. `refusal` says why it stopped, when the remote did.
 */
export type ReviewedAnswer = { numbers: number[]; left: SearchPlace | null; refusal: Refusal | null; forGood: boolean };

/** `2026-12-24T10:00:00Z`: a time as GitHub writes it, in whole seconds. */
export const inSeconds = (time: number): string => new Date(time).toISOString().replace(/\.\d+Z$/, "Z");

/**
 * Searches for the pull requests of `repo` that `login` reviewed, from the place given. It stops after `pageLimit` pages, but
 * only once its place moved, as a next search from the same place would read the same pages again; GitHub gives
 * SEARCH_RESULTS_MAX results a search, so it always ends.
 */
export async function readReviewed(options: { repo: Repo; ask: Ask; login: string; state: "open" | "closed" | "all"; now: Date; pageLimit?: number } & SearchPlace): Promise<ReviewedAnswer> {
  const { repo, ask, now, since, created } = options;
  const numbers: number[] = [];
  const within = since !== null && created !== undefined;
  const start = within ? created : since;
  let at = start;
  const place = (): SearchPlace => (within ? { since, created: at } : { since: at });
  const stopped = (refusal: Refusal | null, forGood = false): ReviewedAnswer => ({ numbers, left: place(), refusal, forGood });
  let path: string | null = reviewedPath(repo, options.login, options.state, since, within ? created : undefined);
  for (let pages = 0; path !== null; pages += 1) {
    if (pages >= (options.pageLimit ?? PAGE_LIMIT) && at !== start) return stopped(null);
    // GitHub refuses a page past its last result.
    if (numbers.length >= SEARCH_RESULTS_MAX) break;
    let body: Raw | null;
    let next: string | null;
    try {
      const answer = await ask({ host: repo.host, path });
      const refusal = refusalOf(answer, repo, now);
      if (refusal !== null) return stopped(refusal, refusal.waitUntil === null && answer.sent && answer.status === 422);
      const sent = answer as Extract<Answer, { sent: true }>;
      body = JSON.parse(sent.body) as Raw | null;
      next = nextPage(sent.headers);
    } catch (error) {
      return stopped({ cannot: "failed", why: error instanceof Error ? error.message : String(error), waitUntil: null });
    }
    if (!Array.isArray(body?.items)) return stopped({ cannot: "failed", why: "the remote's answer was not a search's", waitUntil: null });
    const items = body.items as Raw[];
    numbers.push(...items.map((item) => Number(item.number)).filter((number) => Number.isInteger(number)));
    // A search the remote gave up on may have left out any item, so its place does not move.
    if (body.incomplete_results === true) return stopped({ cannot: "failed", why: "the remote's search ran out of time", waitUntil: null });
    for (const item of items) {
      const time: unknown = within ? item.created_at : item.updated_at;
      if (typeof time === "string" && (at === null || time > at)) at = time;
    }
    path = next;
  }
  const cut = numbers.length >= SEARCH_RESULTS_MAX;
  if (cut && at !== start) return stopped(null);
  // A search full of one second's changes: the next one tells them apart by when they were opened.
  if (cut && !within && since !== null) return { numbers, left: { since, created: null }, refusal: null, forGood: false };
  // That second is read. More than a full search also opened in one second cannot be told apart, so the rest of those is left.
  if (within) return { numbers, left: { since: inSeconds(Date.parse(since) + 1000) }, refusal: null, forGood: false };
  return { numbers, left: cut ? place() : null, refusal: null, forGood: false };
}

/** An ask for nodes by their remote ids: what to ask, and what to do with each answer. */
type NodesAsk<Name> = {
  repo: Repo;
  ask: Ask;
  ids: readonly string[];
  now?: Date;
  /** The field groups left out; the asking adds those the remote lacks. */
  without: Set<Name>;
  /** The query as `without` stands now, and its variables beside the ids. */
  query: () => string;
  variables?: () => Record<string, unknown>;
  /** The field groups an answer's errors say the remote lacks a field of. */
  lacked: (errors: readonly unknown[]) => Name[];
  take: (nodes: readonly unknown[]) => void;
  /** Told of each answer before it is used; true drops the answer and asks its batch once more. */
  asksAgain?: (headers: Readonly<Record<string, string>>, read: NodesRead<Name>) => boolean;
  /** Called when the remote rejected a batch whole and named no node; true when the query now asks for less, so the batch is asked once more before it is split. */
  lighten?: (why: string) => boolean;
};
/** How an ask for nodes ended: `missed` are the ids neither answered nor rejected. */
export type NodesAnswer = Pick<DetailsAnswer, "missed" | "requests" | "failure" | "rejected">;

/**
 * Asks for these items by their remote ids, in batches of at most
 * DETAILS_BATCH, one after another. An id asked twice is asked once. A batch the remote rejects
 * whole, an answer that holds no nodes, is split in halves and each half asked again, one after
 * another, and a half it rejects whole is split again: an id it rejects even when asked alone, with
 * errors that name it (a NOT_FOUND or FORBIDDEN type, or a path into `nodes`), is handed back in
 * `rejected`, with why, and not as missed. GitHub also rejects a query whole for a timeout or its
 * size, so an id asked alone and rejected with errors that do not name it is neither answered nor
 * rejected, and the split asks at most 2·ceil(log2(batch)) halves, enough to find one rejected id;
 * a split that ends with ids neither answered nor rejected, as when the halves answer, ends the
 * asking as a failure. Any other failure, or a wait the remote asks for, ends the
 * asking too: what came before it is kept, and every id not answered nor rejected is handed back
 * as missed. A gateway timeout, a 502 or a 504, is GitHub's answer to a query that took too long, so
 * it is split the same way. A remote that rejects the query because it lacks a field of one of the
 * field groups, as an older GitHub Enterprise Server does, is asked the batch again without the groups
 * its errors name, and so is every later batch of this call; what those hold is then left out. Never throws.
 */
export async function askNodes<Name extends string>(options: NodesAsk<Name>): Promise<NodesAnswer> {
  const { repo, ask, without } = options;
  const now = options.now ?? new Date();
  const ids = [...new Set(options.ids)];
  const answered = new Set<string>();
  const rejected: { id: string; why: string }[] = [];
  let requests = 0;

  const askOnce = async (batch: readonly string[]): Promise<{ nodes: unknown[] } | { refusal: Refusal; whole: boolean; namesNode: boolean }> => {
    try {
      const answer = await ask({ host: repo.host, path: GRAPHQL_PATH, graphql: { query: options.query(), variables: { ids: batch, ...options.variables?.() } } });
      requests += 1;
      const refusal = refusalOf(answer, repo, now);
      if (refusal !== null) {
        const whole = answer.sent && (answer.status === 502 || answer.status === 504);
        return whole && options.lighten?.(refusal.why) === true ? await askOnce(batch) : { refusal, whole, namesNode: false };
      }
      const sent = answer as Extract<Answer, { sent: true }>;
      const read = graphqlNodes(sent, now, options.lacked);
      if (options.asksAgain?.(sent.headers, read) === true) return await askOnce(batch);
      if ("lacked" in read && leaveOut(without, read.lacked).length > 0) return await askOnce(batch);
      if ("refusal" in read && read.whole && !read.namesNode && options.lighten?.(read.refusal.why) === true) return await askOnce(batch);
      if ("nodes" in read) {
        for (const id of batch) answered.add(id);
        options.take(read.nodes);
      }
      return read;
    } catch (error) {
      return { refusal: { cannot: "failed", why: error instanceof Error ? error.message : String(error), waitUntil: null }, whole: false, namesNode: false };
    }
  };

  // Splits a batch the remote rejected whole, asking each half while `budget` lasts. Returns a
  // failure that ends the asking, or null; an id left unasked when the budget runs out stays unanswered.
  // A lone id is rejected only when `namesNode` says the errors name it; otherwise it stays unanswered.
  const split = async (batch: readonly string[], why: string, namesNode: boolean, budget: { left: number }): Promise<Refusal | null> => {
    if (batch.length === 1) {
      if (namesNode) rejected.push({ id: batch[0]!, why });
      return null;
    }
    const half = Math.ceil(batch.length / 2);
    for (const part of [batch.slice(0, half), batch.slice(half)]) {
      if (budget.left <= 0) return null;
      budget.left -= 1;
      const read = await askOnce(part);
      if ("nodes" in read) continue;
      if (!read.whole) return read.refusal;
      const failure = await split(part, read.refusal.why, read.namesNode, budget);
      if (failure !== null) return failure;
    }
    return null;
  };

  const askBatch = async (batch: readonly string[]): Promise<Refusal | null> => {
    const read = await askOnce(batch);
    if ("nodes" in read) return null;
    if (!read.whole) return read.refusal;
    const failure = await split(batch, read.refusal.why, read.namesNode, { left: splitAsksMax(batch.length) });
    if (failure !== null) return failure;
    const dropped = new Set(rejected.map((entry) => entry.id));
    const left = batch.filter((id) => !answered.has(id) && !dropped.has(id)).length;
    return left === 0 ? null : { ...read.refusal, why: `${read.refusal.why} (asked again in halves, ${left} not answered)` };
  };

  for (let at = 0; at < ids.length; at += DETAILS_BATCH) {
    const failure = await askBatch(ids.slice(at, at + DETAILS_BATCH));
    if (failure !== null) {
      const dropped = new Set(rejected.map((entry) => entry.id));
      return { missed: ids.filter((id) => !answered.has(id) && !dropped.has(id)), requests, failure, rejected };
    }
  }
  return { missed: [], requests, failure: null, rejected };
}

/**
 * The base branch's newest commits, read by the first batched ask of a poll that the remote answers, so they cost no request of their own.
 * An ask rejected whole is made again without them. The caller makes one a poll and reads what became of it.
 */
export type HistoryAlong = {
  branch: string;
  /** The history's fields the remote is known to lack; the asking adds those it refuses. */
  without: Set<HistoryFieldName>;
  /** `wanted` until an ask was made with it, then `asked` until one is answered. */
  state: "wanted" | "asked" | "answered" | "refused";
  commits: BaseCommit[] | null;
  /** Why it did not come, when the remote said so. */
  failure: Refusal | null;
};

const historyRefusal = (why: string): Refusal => ({ cannot: "failed", why, waitUntil: null });

/** What an answer's data say of the base branch's history, or why they say nothing. */
function historyIn(data: Raw | null | undefined, errors: readonly Raw[]): Pick<HistoryAlong, "commits" | "failure"> {
  const commits = toHistory(data?.repository);
  const refused = commits === null ? errors.find((error) => Array.isArray(error?.path) && error.path[0] === "repository") : undefined;
  return { commits, failure: refused === undefined ? null : historyRefusal(String(refused.message ?? "the remote refused the history")) };
}

/** Reads the base branch's newest commits in a request of their own, again without a field the remote lacks. Never throws. */
export async function readHistory(options: { repo: Repo; ask: Ask; branch: string; without: Set<HistoryFieldName>; now: Date }): Promise<Pick<HistoryAlong, "commits" | "failure">> {
  const { repo, ask, branch, without, now } = options;
  try {
    const answer = await ask({ host: repo.host, path: GRAPHQL_PATH, graphql: { query: historyQuery(without), variables: historyVariables(repo, branch) } });
    const refusal = refusalOf(answer, repo, now);
    if (refusal !== null || !answer.sent) return { commits: null, failure: refusal };
    const { body, errors, said, limited } = graphqlBody(answer, now);
    if (limited !== null) return { commits: null, failure: limited };
    const read = historyIn(body?.data as Raw | null | undefined, errors);
    if (read.commits !== null) return read;
    if (leaveOut(without, lackedHistoryFields(errors)).length > 0) return without.has("baseHistory") ? { commits: null, failure: null } : await readHistory(options);
    return { commits: null, failure: read.failure ?? historyRefusal(`the remote's answer held no history${said === "" ? "" : `: ${said}`}`) };
  } catch (error) {
    return { commits: null, failure: historyRefusal(error instanceof Error ? error.message : String(error)) };
  }
}

/**
 * Asks for what a list leaves out of these items, by their remote ids, as askNodes asks. The Projects are left out as a
 * lacked group is when the sign-in lacks their scope. With `lacksProjectScope` they are left out from the first ask, until an
 * answer's headers say the scope is granted: that batch is then asked once more with them.
 * `without` names groups the caller does not want, and `listFields` asks also for what the lists give of an item. `history` is read along. Never throws.
 */
export type ReadDetailsOptions = { repo: Repo; ask: Ask; ids: readonly string[]; now?: Date; linkState?: boolean; lacksProjectScope?: boolean; without?: ReadonlySet<FieldGroupName>; listFields?: boolean; history?: HistoryAlong };
export async function readDetails(options: ReadDetailsOptions): Promise<DetailsAnswer> {
  const { repo, ask, ids, now, history } = options;
  const found = new Map<string, RemoteDetails>();
  const without = new Set<FieldGroupName | HistoryFieldName>([...(options.without ?? []), ...(history?.without ?? [])]);
  const comesAlong = (): boolean => history !== undefined && (history.state === "wanted" || history.state === "asked") && !without.has("baseHistory");
  let leftOutUnasked = options.lacksProjectScope === true && !without.has("projects");
  if (leftOutUnasked) without.add("projects");
  let lacksScope: boolean | undefined;
  const answer = await askNodes<FieldGroupName | HistoryFieldName>({
    repo,
    ask,
    ids,
    now,
    without,
    query: () => detailsQuery(options.linkState, without, options.listFields, comesAlong()),
    variables: () => {
      if (history === undefined || !comesAlong()) return {};
      history.state = "asked";
      return historyVariables(repo, history.branch);
    },
    lacked: (errors) => [...lackedGroups(errors), ...lackedHistoryFields(errors)],
    lighten: (why) => {
      if (history === undefined || !comesAlong()) return false;
      Object.assign(history, { state: "refused", failure: historyRefusal(why) });
      return true;
    },
    asksAgain: (headers, read) => {
      if (history !== undefined && comesAlong() && "nodes" in read) Object.assign(history, { state: "answered", ...historyIn(read.data, read.errors) });
      if (leftOutUnasked && grantsProjectScope(headers)) {
        // Once a call at most, whatever the next answer says.
        leftOutUnasked = false;
        without.delete("projects");
        return true;
      }
      if (read.refusesScope) lacksScope = true;
      else if ("nodes" in read && !without.has("projects")) lacksScope = false;
      return false;
    },
    take: (nodes) => {
      for (const node of nodes) {
        const details = toDetails(node);
        if (details !== null) found.set(details.remoteId, details);
      }
    },
  });
  for (const name of without) if (isHistoryField(name)) history?.without.add(name);
  return { found, ...answer, lacksProjectScope: lacksScope };
}

/** How many halves the split of a rejected batch of `size` ids asks at most: two at each level, enough to narrow it to one id. */
function splitAsksMax(size: number): number {
  return size <= 1 ? 0 : 2 * Math.ceil(Math.log2(size));
}

/**
 * Adds to `without` what an answer says the remote lacks, and returns what is new there. The caller asks again only
 * when something is: each ask then leaves out one more at least, so the asking ends.
 */
export function leaveOut<Name>(without: Set<Name>, lacked: readonly Name[]): Name[] {
  const added = lacked.filter((name) => !without.has(name));
  for (const name of added) without.add(name);
  return added;
}

/** A GraphQL answer's JSON, null when it is not JSON, with its errors, what they say in short, and the wait when one is a rate limit. */
export function graphqlBody(answer: Extract<Answer, { sent: true }>, now: Date): { body: Raw | null; errors: Raw[]; said: string; limited: Refusal | null } {
  let body: Raw | null;
  try {
    body = JSON.parse(answer.body) as Raw;
  } catch {
    body = null;
  }
  const errors: Raw[] = Array.isArray(body?.errors) ? (body!.errors as Raw[]) : [];
  const said = errors.map((error) => (typeof error?.message === "string" ? error.message : "")).filter((message) => message !== "").join("; ").slice(0, 200);
  if (!errors.some((error) => error?.type === "RATE_LIMITED")) return { body, errors, said, limited: null };
  const waitUntil = waitAsked({ ...answer, status: 403, headers: { "x-ratelimit-remaining": "0", ...answer.headers } }, now) ?? new Date(now.getTime() + 60_000).toISOString();
  return { body, errors, said, limited: { cannot: "rate_limited", why: `the remote asked for a wait until ${waitUntil}`, waitUntil } };
}

type NodesRead<Name> = { refusesScope: boolean } & ({ nodes: unknown[]; data: Raw; errors: Raw[] } | { refusal: Refusal; whole: boolean; namesNode: boolean; lacked: Name[] });
/**
 * The nodes of a GraphQL answer. GraphQL answers 200 even for an error: a rate limit is a wait,
 * an id the remote no longer has is a null node beside a NOT_FOUND error, and an answer with no
 * nodes at all is a failure; `whole` says the remote rejected the query whole, which an answer
 * that is not JSON is not. `lacked` holds the field groups the errors say the remote lacks a field
 * of. `namesNode` says the errors name a node asked for: a NOT_FOUND or FORBIDDEN type, or a
 * path into `nodes`; a timeout or a query too large names none. `refusesScope` says they refuse the Projects for want of their scope.
 */
function graphqlNodes<Name>(answer: Extract<Answer, { sent: true }>, now: Date, lacked: NodesAsk<Name>["lacked"]): NodesRead<Name> {
  const { body, errors, said, limited } = graphqlBody(answer, now);
  if (limited !== null) return { refusal: limited, whole: false, namesNode: false, lacked: [], refusesScope: false };
  const refusesScope = refusesProjectScope(errors);
  const nodes = body?.data?.nodes;
  if (!Array.isArray(nodes)) {
    const whole = body !== null && typeof body === "object" && !Array.isArray(body);
    const namesNode = errors.some((error) => error?.type === "NOT_FOUND" || error?.type === "FORBIDDEN" || (Array.isArray(error?.path) && error.path[0] === "nodes"));
    return { refusal: { cannot: "failed", why: `the remote's GraphQL answer held no nodes${said === "" ? "" : `: ${said}`}`, waitUntil: null }, whole, namesNode, lacked: lacked(errors), refusesScope };
  }
  return { nodes, data: body!.data as Raw, errors, refusesScope };
}
