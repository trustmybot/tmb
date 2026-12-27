// What a poll owes after its fold, kept on the details row until the remote answered: the items the
// batched ask missed, the comments of an item taken after they were written, and the open blockers,
// parents and duplicated issues the `sync` setting's state and filter leave out; and, on rows of their
// own, the items the record lacks that a comment or a review ties to the project's account or a team it is in, and the
// search for the reviews, which no list gives.
import { emptySyncRow, type Store, type SyncRow, type SyncState } from "../engine/index.ts";
import type { DetailsWanted, Folder, OwedItem, OwedReason } from "./fold.ts";
import { type Repo, remoteName } from "./github.ts";
import { inSeconds, readItem, readItemComments, readReviewed } from "./reader.ts";
import type { Ask } from "./transport.ts";
import { mergeNoted, type Noted, type OldItems } from "./old-items.ts";
import type { DetailsAnswer, Kept, RemoteIssue, RemotePullRequest } from "./types.ts";

/**
 * The sync_state row of the batched ask: not a list, but where its last error and wait are kept,
 * with the items it missed in `resume`, asked for again at the next read.
 */
export const DETAILS_ROW = "details";
/** How many items one poll asks the own comments of. */
export const COMMENT_ASKS_MAX = 20;
/** How many open blockers, parents and duplicated issues left out by the setting one poll takes in. */
export const LINKED_TAKES_MAX = 20;

/**
 * The sync_state row of the items the record lacks that a comment mentions the account or its team on, or that the
 * account commented on or reviewed: not a list, but those still to ask the remote for in `resume`, each
 * with why, with the last ask's error and wait.
 */
export const MENTIONS_ROW = "mentions";
/** How many of those items one poll asks the remote for. */
export const MENTION_TAKES_MAX = 20;

/**
 * The sync_state row of the search for the pull requests the account reviewed: not a list, but the
 * logins still to search for in `resume`, each with the time to read on from, with when the last
 * search was owed in `since`, and its error and wait.
 */
export const REVIEWED_ROW = "reviewed";
/** How far before the last search the next one reads from, since GitHub's search may show a change some minutes late. */
const SEARCH_OVERLAP_MS = 10 * 60_000;

const rowOf = (store: Store, remote: string, list: string): SyncRow | undefined => store.mirror.syncRows(remote).find((each) => each.list === list);
const isWaiting = (row: SyncRow, clock: () => Date): boolean => row.waitUntil !== null && Date.parse(row.waitUntil) > clock().getTime();

/** Only what an entry says of its note. */
const notedOf = ({ lastPoll }: Noted): Noted => (lastPoll === undefined ? {} : { lastPoll });

/** Tells `old` what the polls before this one left waiting: the items, the comments, and the searches for reviews. */
export function noteWaiting(store: Store, remote: string, old: OldItems): void {
  for (const entry of owedOf(rowOf(store, remote, MENTIONS_ROW))) old.note(entry.kind, entry.number, notedOf(entry));
  for (const entry of missedOf(rowOf(store, remote, DETAILS_ROW))) {
    old.note(entry.kind, entry.remoteId, notedOf(entry));
    if (entry.comments !== undefined) old.note(entry.kind, entry.comments, notedOf(entry));
  }
  // One refused for good found nothing, and holds nothing back.
  for (const search of searchesOf(rowOf(store, remote, REVIEWED_ROW))) if (search.refused === undefined) old.noteSearch(search);
}

/** The items the batched ask missed last time, from its row; none when the row is missing or unreadable. */
export function missedOf(row: SyncRow | undefined): DetailsWanted[] {
  try {
    const kept = JSON.parse(row?.resume ?? "[]") as unknown;
    if (!Array.isArray(kept)) return [];
    return kept.filter(
      (entry): entry is DetailsWanted =>
        entry !== null && typeof entry === "object" && (entry.kind === "issue" || entry.kind === "pull_request") && typeof entry.remoteId === "string" && typeof entry.close === "boolean",
    );
  } catch {
    return [];
  }
}

/** The items wanted, each once, in their first order; an item any entry closes, or owes anything for, keeps it. */
export function mergeWanted(entries: readonly DetailsWanted[]): DetailsWanted[] {
  const merged = new Map<string, DetailsWanted>();
  for (const entry of entries) {
    const before = merged.get(entry.remoteId);
    const { comments, details, lastPoll: _, ...plain } = before ?? entry;
    const owed = comments ?? entry.comments;
    // The note is of the comments owed, so an entry that owes none says nothing of it.
    const noted = [before, entry].flatMap((each) => (each?.comments === undefined ? [] : [notedOf(each)]));
    const answered = details === false && entry.details === false;
    merged.set(entry.remoteId, { ...plain, close: entry.close || (before?.close ?? false), ...(owed === undefined ? {} : { comments: owed }), ...(noted.length === 0 ? {} : noted.reduce(mergeNoted)), ...(answered ? { details: false as const } : {}) });
  }
  return [...merged.values()];
}

/** The entries once the batched ask for `asked` is behind them: of one asked, only the comments still owed stay. */
export function afterAsking(entries: readonly DetailsWanted[], asked: ReadonlySet<string>): DetailsWanted[] {
  return entries.flatMap((entry) => (!asked.has(entry.remoteId) ? [entry] : entry.comments === undefined ? [] : [{ ...entry, close: false, details: false as const }]));
}

const detailsRowOf = (store: Store, remote: string): SyncRow => store.mirror.syncRows(remote).find((each) => each.list === DETAILS_ROW) ?? emptySyncRow(remote, DETAILS_ROW);

/** Writes the details row's entries as `change` makes them; a remote with no row and nothing to keep gets none. */
function changeMissed(store: Store, remote: string, change: (entries: DetailsWanted[]) => DetailsWanted[], more: Partial<SyncRow> = {}): void {
  const row = detailsRowOf(store, remote);
  const entries = change(missedOf(row));
  const resume = entries.length === 0 ? null : JSON.stringify(entries);
  if (resume === row.resume && Object.keys(more).length === 0) return;
  store.mirror.putSyncRow({ ...row, ...more, resume });
}

/**
 * Keeps as owing its comments each item the folder took that was made before the place a comments
 * list was read to: no later read of that list brings what was written by then. A list read from
 * the start, as at a first import, has no place, so nothing is owed for it.
 */
export function oweComments(store: Store, remote: string, folder: Folder, kept: Kept): void {
  const { comments, review_comments: review } = kept.lists;
  const owed = folder.taken.flatMap((item): DetailsWanted[] => {
    const places = [comments?.since, ...(item.kind === "pull_request" ? [review?.since] : [])];
    if (!places.some((place) => place != null && item.createdAt < place)) return [];
    return [{ kind: item.kind, remoteId: item.remoteId, close: false, comments: item.number, details: false, ...item.noted }];
  });
  if (owed.length > 0) changeMissed(store, remote, (entries) => mergeWanted([...entries, ...owed]));
}

/** Keeps as owed what only the batched ask gives of an issue the record took from the answer to its post. */
export const oweIssueDetails = (store: Store, remote: string, remoteId: string): void => changeMissed(store, remote, (entries) => mergeWanted([...entries, { kind: "issue", remoteId, close: false }]));

/**
 * Runs `take`, which folds items the poll's read passed over, and keeps each one it made a row for as
 * owing its comments and its details, in the same transaction: the read skipped its comments as
 * those of an item not held.
 */
export function takeOwing(store: Store, remote: string, folder: Folder, take: () => void): void {
  store.transaction(() => {
    const before = folder.taken.length;
    take();
    const owed = folder.taken.slice(before).map(({ kind, remoteId, number, noted }): DetailsWanted => ({ kind, remoteId, close: false, comments: number, ...noted }));
    if (owed.length > 0) changeMissed(store, remote, (entries) => mergeWanted([...entries, ...owed]));
  });
}

type Late = { store: Store; remote: string; repo: Repo; ask: Ask; folder: Folder; clock: () => Date };

/**
 * Asks for the comments owed, COMMENT_ASKS_MAX items at most, and folds them. A failed ask stays
 * owed, behind the others; one that asks for a wait ends the asking and keeps the wait on the row.
 */
export async function askOwedComments({ store, remote, repo, ask, folder, clock }: Late, kinds: Record<DetailsWanted["kind"], boolean>): Promise<void> {
  const row = detailsRowOf(store, remote);
  if (row.waitUntil !== null && Date.parse(row.waitUntil) > clock().getTime()) return;
  const owed = missedOf(row).filter((entry) => entry.comments !== undefined && kinds[entry.kind]).slice(0, COMMENT_ASKS_MAX);
  for (const { kind, remoteId, comments: number } of owed) {
    // A transferred item's comments are in the repository it moved to.
    const [host, owner, name] = String(store.mirror.findMirrored(kind, remoteId)?.remote ?? remote).split("/") as [string, string, string];
    const read = await readItemComments({ repo: { host, owner, name }, ask, kind, number: number!, now: clock() });
    if (!read.ok) {
      const last = (entries: DetailsWanted[]) => [...entries.filter((entry) => entry.remoteId !== remoteId), ...entries.filter((entry) => entry.remoteId === remoteId)];
      changeMissed(store, remote, last, { lastError: `${read.cannot}: the comments of ${kind} ${number}: ${read.why}`.slice(0, 1000), waitUntil: read.waitUntil });
      if (read.waitUntil !== null) return;
      continue;
    }
    store.transaction(() => {
      folder.fold({ issues: [], comments: read.comments, pullRequests: [], milestones: [] });
      changeMissed(store, remote, (entries) =>
        entries.flatMap((entry) => {
          if (entry.remoteId !== remoteId) return [entry];
          const { comments: _, lastPoll: __, ...rest } = entry;
          return rest.details === false ? [] : [rest];
        }),
      );
    });
  }
}

/**
 * Takes in the open parent, blocked-by and duplicated issues of this remote that the record lacks, as a lookup
 * by name does, so a blocked issue does not read as ready; a taken one's own are followed too,
 * LINKED_TAKES_MAX in all. An issue with one left over stays missed, so the next poll asks again.
 */
export async function takeLinked({ store, remote, repo, ask, folder, clock }: Late, found: DetailsAnswer["found"], askFor: (ids: readonly string[]) => Promise<DetailsAnswer>): Promise<void> {
  const issue = (remoteId: string): DetailsWanted => ({ kind: "issue", remoteId, close: false });
  const own = `${repo.owner}/${repo.name}`.toLowerCase();
  const lacking = (remoteId: string) => (found.get(remoteId)?.openLinks ?? []).filter((link) => link.repository.toLowerCase() === own && store.mirror.findMirrored("issue", link.remoteId) === null);
  let referrers = [...found.keys()].filter((remoteId) => lacking(remoteId).length > 0);
  let takes = 0;
  const { waitUntil } = detailsRowOf(store, remote);
  let waiting = waitUntil !== null && Date.parse(waitUntil) > clock().getTime();
  const keepWait = (why: string, until: string): void => {
    waiting = true;
    changeMissed(store, remote, (entries) => entries, { lastError: why.slice(0, 1000), waitUntil: until });
  };
  while (referrers.length > 0) {
    // Kept before the asks, so a poll given up during them follows these at the next one.
    changeMissed(store, remote, (entries) => mergeWanted([...entries, ...referrers.map(issue)]));
    const fresh: string[] = [];
    const left = new Set<string>();
    for (const referrer of referrers) {
      for (const link of lacking(referrer)) {
        if (waiting || takes >= LINKED_TAKES_MAX) {
          left.add(referrer);
          break;
        }
        takes += 1;
        const read = await readItem({ repo, ask, kind: "issue", number: link.number, now: clock() });
        if (!read.ok) {
          left.add(referrer);
          if (read.waitUntil !== null) keepWait(`${read.cannot}: the issue ${link.number}: ${read.why}`, read.waitUntil);
          continue;
        }
        if (read.gone) continue;
        const item = read.item as RemoteIssue;
        // One that closed, moved or is another item since the batched ask blocks nothing here.
        if (item.state !== "open" || item.remoteId !== link.remoteId || item.remote.toLowerCase() !== remoteName(repo).toLowerCase()) continue;
        folder.takeAnyway(item.remoteId);
        // One left out before because an earlier poll could not follow its referrer waited as long.
        folder.old.note("issue", item.remoteId, folder.old.noteFor("issue", referrer));
        takeOwing(store, remote, folder, () => folder.fold({ issues: [item], comments: [], pullRequests: [], milestones: [] }));
        fresh.push(item.remoteId);
      }
    }
    folder.settle(referrers.map(issue), found);
    const answer = waiting ? { found: new Map(), missed: fresh, failure: null } : await askFor(fresh);
    if (answer.failure?.waitUntil != null) keepWait(`${answer.failure.cannot}: ${answer.failure.why}`, answer.failure.waitUntil);
    for (const [remoteId, details] of answer.found) found.set(remoteId, details);
    folder.settle(fresh.map(issue), answer.found);
    const done = new Set([...referrers.filter((remoteId) => !left.has(remoteId)), ...fresh].filter((remoteId) => !answer.missed.includes(remoteId)));
    changeMissed(store, remote, (entries) => afterAsking(entries, done));
    referrers = fresh.filter((remoteId) => lacking(remoteId).length > 0);
  }
}

/** The items still to ask for, from the mentions row; none when the row is missing or unreadable. One an older tmb kept has no reasons, and is a mention. */
function owedOf(row: SyncRow | undefined): OwedItem[] {
  try {
    const kept = JSON.parse(row?.resume ?? "[]") as unknown;
    if (!Array.isArray(kept)) return [];
    return kept
      .filter((entry): entry is OwedItem => entry !== null && typeof entry === "object" && (entry.kind === "issue" || entry.kind === "pull_request") && Number.isInteger(entry.number))
      .map((entry) => ({ ...entry, reasons: Array.isArray(entry.reasons) ? entry.reasons : ["mentioned"] }));
  } catch {
    return [];
  }
}

const sameItem = (a: OwedItem, b: OwedItem): boolean => a.kind === b.kind && a.number === b.number;

/** The items owed, each once, in their first order, with every reason an entry gives and a member's mention kept. */
function mergeOwed(entries: readonly OwedItem[]): OwedItem[] {
  const merged = new Map<string, OwedItem>();
  for (const entry of entries) {
    const key = `${entry.kind} ${entry.number}`;
    const before = merged.get(key);
    const { lastPoll: _, ...both } = { ...before, ...entry };
    merged.set(key, before === undefined ? entry : { ...both, ...mergeNoted(before, entry), reasons: [...new Set([...before.reasons, ...entry.reasons])], ...(before.member === true ? { member: true } : {}), ...(before.teamMember === true ? { teamMember: true } : {}) });
  }
  return [...merged.values()];
}

/** Writes the mentions row's entries as `change` makes them; a remote with no row and nothing to keep gets none. */
function changeOwed(store: Store, remote: string, change: (entries: OwedItem[]) => OwedItem[], more: Partial<SyncRow> = {}): void {
  const row = rowOf(store, remote, MENTIONS_ROW);
  const entries = change(owedOf(row));
  const resume = entries.length === 0 ? null : JSON.stringify(entries);
  if (row === undefined ? resume === null : resume === row.resume && Object.keys(more).length === 0) return;
  store.mirror.putSyncRow({ ...(row ?? emptySyncRow(remote, MENTIONS_ROW)), ...more, resume });
}

/**
 * Keeps the items the folder found a comment tying to the account, which the record lacks, to ask
 * the remote for: kept in the fold's transaction, so a poll given up before the ask still asks. They go
 * before those kept already, so what is new does not wait behind the many a whole read may leave.
 */
export function oweItems(store: Store, remote: string, folder: Folder): void {
  const found = folder.itemsOwed.splice(0);
  if (found.length > 0) changeOwed(store, remote, (entries) => mergeOwed([...found, ...entries]));
}

const WHY: Record<OwedReason, string> = { mentioned: "a comment mentions the account on", commented: "the account commented on or reviewed", "team-mentioned": "a comment mentions a team of the account on" };

/**
 * Asks the remote for each item kept as owed, one request an item and MENTION_TAKES_MAX items at
 * most a poll, and folds it in under the filter value of each of its reasons: an item whose kind's
 * filter no longer has any, whose state the setting leaves out, or that only a mention `mentions_from`
 * no longer counts is owed for, is not taken.
 * One taken owes its comments and its details, as any item taken after its comments were read. A
 * failed ask stays kept, behind the others; one that asks for a wait ends the asking and keeps the wait.
 * With `only`, it asks for those items instead, each joined with what is already kept for it, and keeps
 * one only when its ask failed, for the next poll.
 * Returns whether the remote answered each ask.
 */
export async function takeOwedItems({ store, remote, repo, ask, folder, clock }: Late, only?: readonly OwedItem[]): Promise<boolean> {
  const row = rowOf(store, remote, MENTIONS_ROW);
  if (row !== undefined && isWaiting(row, clock)) return false;
  let failed = false;
  const queued = owedOf(row);
  // An asked item may hold fewer reasons than its queued entry: the filter must see them all, as the entry goes once asked.
  const asked = only === undefined ? queued : [...queued.filter((entry) => only.some((each) => sameItem(each, entry))), ...only];
  for (const entry of mergeOwed(asked).slice(0, MENTION_TAKES_MAX)) {
    const { kind, number, reasons } = entry;
    const drop = (entries: OwedItem[]) => entries.filter((each) => !sameItem(each, entry));
    const held = kind === "issue" ? store.mirror.issueIdOn(remote, number) : store.mirror.pullRequestIdOn(remote, number);
    if (held !== null) {
      changeOwed(store, remote, drop);
      continue;
    }
    const read = await readItem({ repo, ask, kind, number, now: clock() });
    if (!read.ok) {
      failed = true;
      const why = reasons.length === 0 ? "a comment that may wake a session is on" : reasons.map((reason) => WHY[reason]).join(" and ");
      changeOwed(store, remote, (entries) => [...drop(entries), entry], { lastError: `${read.cannot}: the ${kind === "issue" ? "issue" : "pull request"} ${number} ${why}: ${read.why}`.slice(0, 1000), waitUntil: read.waitUntil });
      if (read.waitUntil !== null) return false;
      continue;
    }
    const item = read.gone ? null : (read.item as RemoteIssue | RemotePullRequest);
    // One that moved to another repository is that repository's item.
    if (item !== null && item.remote.toLowerCase() === remote.toLowerCase()) {
      folder.takeAsOwed(item.remoteId, entry);
      const changes = kind === "issue" ? { issues: [item as RemoteIssue], pullRequests: [] } : { issues: [], pullRequests: [item as RemotePullRequest] };
      takeOwing(store, remote, folder, () => folder.fold({ ...changes, comments: [], milestones: [] }));
    }
    changeOwed(store, remote, drop);
  }
  // A good round clears what an earlier one's refusal left on the row.
  const roundDone = only === undefined || owedOf(rowOf(store, remote, MENTIONS_ROW)).length === 0;
  if (roundDone && row !== undefined && !failed && (row.lastError !== null || row.waitUntil !== null)) changeOwed(store, remote, (entries) => entries, { lastError: null, waitUntil: null });
  return !failed;
}

/** A login whose reviewed pull requests are still to search for: those changed since `from`, or all when it is null. `refused` is why the remote refused the search for good, as for a login it does not know: it is not made again until `oweReviewSearch` drops it. `created` is the reader's SearchPlace's; `Noted` goes with what it finds. */
type SearchOwed = { login: string; from: string | null; created?: string | null; refused?: string } & Noted;

/** The searches still to make, from the reviewed row; none when the row is missing or unreadable. */
function searchesOf(row: SyncRow | undefined): SearchOwed[] {
  try {
    const kept = JSON.parse(row?.resume ?? "[]") as unknown;
    if (!Array.isArray(kept)) return [];
    return kept.filter((entry): entry is SearchOwed => entry !== null && typeof entry === "object" && typeof entry.login === "string" && (entry.from === null || typeof entry.from === "string"));
  } catch {
    return [];
  }
}

/**
 * Keeps a search for the pull requests each login of `logins` reviewed, when one `came` that the record
 * lacks: those changed since the last search, or all on a `whole` read and the first time. Kept
 * in the fold's transaction, so a poll given up before the search still makes it. `logins` null says
 * the filter does not take `commented`, so what was still to search for goes. A search refused for good waits
 * for a `whole` read or an account that `changed`. One kept from an earlier poll keeps its note, and `noted` is a new one's.
 */
export function oweReviewSearch(store: Store, remote: string, logins: ReadonlySet<string> | null, { came, whole, changed, now, noted }: { came: boolean; whole: boolean; changed: boolean; now: Date; noted: Noted }): void {
  const row = rowOf(store, remote, REVIEWED_ROW);
  const before = searchesOf(row)
    .filter((entry) => logins?.has(entry.login) === true)
    .map(({ refused, ...entry }): SearchOwed => ({ ...entry, ...(refused === undefined || whole || changed ? {} : { refused }) }));
  const all = whole || row === undefined || row.since === null;
  const from = all ? null : inSeconds(Date.parse(row.since!) - SEARCH_OVERLAP_MS);
  const searches = !came || logins === null ? before : [...logins].map((login): SearchOwed => {
    const kept = before.find((entry) => entry.login === login);
    const next = kept === undefined || (from !== null && kept.from !== null && kept.from > from) ? from : from === null ? null : kept.from;
    const { created, ...rest } = kept ?? {};
    // A place inside one second holds only while the search goes on from that second.
    return { ...rest, login, from: next, ...(created === undefined || next !== kept?.from ? {} : { created }), ...(kept === undefined ? noted : {}) };
  });
  const resume = searches.length === 0 ? null : JSON.stringify(searches);
  const since = came && logins !== null ? now.toISOString() : (row?.since ?? null);
  const lastError = searches.length === 0 ? null : (row?.lastError ?? null);
  if (resume === (row?.resume ?? null) && since === (row?.since ?? null) && lastError === (row?.lastError ?? null)) return;
  store.mirror.putSyncRow({ ...(row ?? emptySyncRow(remote, REVIEWED_ROW)), resume, since, lastError });
}

/**
 * Makes the searches kept, one a login, and keeps each pull request found that the record lacks as
 * one the account reviewed, for `takeOwedItems` to ask for. A search cut short or refused goes on
 * from where it stopped at the next poll; one that asks for a wait ends the searching and keeps the wait; one refused
 * for good is not made, and its reason stays on the row.
 */
export async function searchReviewed({ store, remote, repo, ask, folder, clock }: Late, state: SyncState, pageLimit: number | undefined): Promise<void> {
  const row = rowOf(store, remote, REVIEWED_ROW);
  if (row === undefined || isWaiting(row, clock)) return;
  let refused = false;
  for (const { login, from, created, ...search } of searchesOf(row).filter((entry) => entry.refused === undefined)) {
    const { numbers, left, refusal, forGood } = await readReviewed({ repo, ask, login, state, since: from, created, now: clock(), pageLimit });
    refused ||= refusal !== null && !forGood;
    const said = refusal === null ? null : `${refusal.cannot}: the pull requests ${login} reviewed: ${refusal.why}`.slice(0, 1000);
    store.transaction(() => {
      const found = numbers.filter((number) => store.mirror.pullRequestIdOn(remote, number) === null).map((number): OwedItem => {
        folder.old.note("pull_request", number, notedOf(search));
        return { kind: "pull_request", number, reasons: ["commented"], ...folder.old.noteFor("pull_request", number) };
      });
      // All a login ever reviewed waits behind what is new.
      if (found.length > 0) changeOwed(store, remote, (entries) => mergeOwed(from === null ? [...entries, ...found] : [...found, ...entries]));
      const now = rowOf(store, remote, REVIEWED_ROW) ?? row;
      const searches = searchesOf(now).flatMap((entry) => (entry.login !== login ? [entry] : left === null ? [] : [{ login, from: left.since, ...(left.created === undefined ? {} : { created: left.created }), ...notedOf(search), ...(forGood && said !== null ? { refused: said } : {}) }]));
      const error = refusal === null ? {} : { lastError: said, waitUntil: refusal.waitUntil };
      store.mirror.putSyncRow({ ...now, resume: searches.length === 0 ? null : JSON.stringify(searches), ...error });
    });
    if (refusal !== null && refusal.waitUntil !== null) return;
  }
  // A good round clears what an earlier one's refusal left on the row, but for one refused for good.
  const now = rowOf(store, remote, REVIEWED_ROW) ?? row;
  const lastError = searchesOf(now).find((entry) => entry.refused !== undefined)?.refused ?? null;
  if (!refused && (now.lastError !== lastError || now.waitUntil !== null)) store.mirror.putSyncRow({ ...now, lastError, waitUntil: null });
}
