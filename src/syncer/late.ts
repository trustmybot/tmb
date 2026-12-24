// What a poll owes after its fold, kept on the details row until the remote answered: the items the
// batched ask missed, the comments of an item taken after they were written, and the open blockers,
// parents and duplicated issues the `sync` setting's state and filter leave out.
import { emptySyncRow, type Store, type SyncRow } from "../engine/index.ts";
import type { DetailsWanted, Folder } from "./fold.ts";
import { type Repo, remoteName } from "./github.ts";
import { readItem, readItemComments } from "./reader.ts";
import type { Ask } from "./transport.ts";
import type { DetailsAnswer, Kept, RemoteIssue } from "./types.ts";

/**
 * The sync_state row of the batched ask: not a list, but where its last error and wait are kept,
 * with the items it missed in `resume`, asked for again at the next read.
 */
export const DETAILS_ROW = "details";
/** How many items one poll asks the own comments of. */
export const COMMENT_ASKS_MAX = 20;
/** How many open blockers, parents and duplicated issues left out by the setting one poll takes in. */
export const LINKED_TAKES_MAX = 20;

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
    const { comments, details, ...plain } = before ?? entry;
    const owed = comments ?? entry.comments;
    const answered = details === false && entry.details === false;
    merged.set(entry.remoteId, { ...plain, close: entry.close || (before?.close ?? false), ...(owed === undefined ? {} : { comments: owed }), ...(answered ? { details: false as const } : {}) });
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
    return [{ kind: item.kind, remoteId: item.remoteId, close: false, comments: item.number, details: false }];
  });
  if (owed.length > 0) changeMissed(store, remote, (entries) => mergeWanted([...entries, ...owed]));
}

/**
 * Runs `take`, which folds items the poll's read passed over, and keeps each one it made a row for as
 * owing its comments and its details, in the same transaction: the read skipped its comments as
 * those of an item not held.
 */
export function takeOwing(store: Store, remote: string, folder: Folder, take: () => void): void {
  store.transaction(() => {
    const before = folder.taken.length;
    take();
    const owed = folder.taken.slice(before).map(({ kind, remoteId, number }): DetailsWanted => ({ kind, remoteId, close: false, comments: number }));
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
          const { comments: _, ...rest } = entry;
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
