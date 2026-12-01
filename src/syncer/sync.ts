// One poll of the project's remotes into the record (trustmybot/tmb#70): for each repo whose
// origin is on GitHub, take the short claim, read what changed since the kept tags, fold it in as
// events, and keep where the read stopped. It fails soft: no gh, no GitHub origin, no network or a
// rate limit leaves the record as it is, and the reason is kept for tmb doctor, never thrown.
import os from "node:os";
import {
  emptySyncRow,
  githubRepoOf,
  issueSyncOf,
  openProjectStore,
  readSettings,
  repoDirOf,
  type Store,
  type SyncRow,
  workingRepos,
  workspaceRepos,
} from "../engine/index.ts";
import { type DetailsWanted, Folder, type FoldCount, numberInUrl, syncerActor } from "./fold.ts";
import type { Repo } from "./github.ts";
import { FLOOR_MS, readDetails, readItem, readRemote } from "./reader.ts";
import { type Ask, askThroughGh } from "./transport.ts";
import { type Cannot, type DetailsAnswer, type Kept, LISTS, type ListName, type ReadAnswer, type RemoteIssue } from "./types.ts";

/** How often the issues, pull requests and milestones are read whole, to find what was deleted. */
export const FULL_PASS_MS = 7 * 24 * 60 * 60_000;
/** How many held items one poll asks for one by one, to learn whether each is gone. */
export const GONE_CHECKS_MAX = 50;
/**
 * The sync_state row of the batched ask: not a list, but where its last error and wait are kept,
 * with the items it missed in `resume`, asked for again at the next read.
 */
export const DETAILS_ROW = "details";
/** The lists a full pass reads from the start. Comments are found gone only with their issue. */
const FULL_PASS_LISTS: readonly ListName[] = ["issues", "pull_requests", "milestones"];

export type SyncOptions = {
  /** Skips the floor between reads, never a live claim or the remote's own wait. */
  force?: boolean;
  now?: () => Date;
  /** How a repo's remote is asked; the user's own gh unless a test records the answers. */
  askFor?: (repoDir: string) => Ask;
  pageLimit?: number;
  /** Who holds the claim while the poll runs. */
  by?: string;
};

/** What one poll did for one repo. `off` is the Human's setting; `held` is another poll's claim or the floor, until the time it names. */
export type SyncOutcome =
  | { repo: string; remote: string; ok: true; changed: boolean; count: FoldCount; incomplete: ListName[]; fullPass: boolean }
  | { repo: string; remote: string | null; ok: false; cannot: "held"; why: string; until: string }
  | { repo: string; remote: string | null; ok: false; cannot: Cannot | "off" | "no_record"; why: string };

const iso = (date: Date): string => date.toISOString();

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

/** The kept read state of one remote's lists, from their sync_state rows. */
export function keptOf(rows: readonly SyncRow[]): Kept {
  const kept: Kept = { lists: {}, notBefore: null, waitUntil: null };
  for (const row of rows) {
    // Only a list's own wait holds the lists back; the batched ask's row holds back only that ask.
    if (!(LISTS as readonly string[]).includes(row.list)) continue;
    kept.lists[row.list as ListName] = { tag: row.tag, since: row.since, resume: row.resume };
    if (row.waitUntil !== null && (kept.waitUntil === null || row.waitUntil > kept.waitUntil)) kept.waitUntil = row.waitUntil;
  }
  return kept;
}

/**
 * Whether the remote is due a full pass: never had one, the last one started a week ago, or the
 * Human chose all issues since it, so the closed ones an import of the open ones left out come in.
 */
function fullPassDue(rows: readonly SyncRow[], now: Date, allChosenAt: string | null): boolean {
  const started = rows.find((row) => row.list === "issues")?.fullPassAt ?? null;
  return started === null || now.getTime() - Date.parse(started) >= FULL_PASS_MS || (allChosenAt !== null && allChosenAt > started);
}

/** When the Human last chose all issues, or null when the current choice is not all. */
function allChosenAt(store: Store): string | null {
  const change = store.newestSettingChange("issue_sync", null, true);
  return change !== null && issueSyncOf(readSettings(store)) === "all" ? change.createdAt : null;
}

/** Polls every repo of the project tmb works in. Never throws. */
export async function syncProject(projectDir: string, options: SyncOptions = {}): Promise<SyncOutcome[]> {
  let opened: ReturnType<typeof openProjectStore>;
  try {
    opened = openProjectStore(projectDir, { create: false });
  } catch (error) {
    return [{ repo: ".", remote: null, ok: false, cannot: "no_record", why: String(error) }];
  }
  if (!opened.ok) return [{ repo: ".", remote: null, ok: false, cannot: "no_record", why: opened.error.message }];
  const store = opened.store;
  try {
    const mode = issueSyncOf(readSettings(store));
    if (mode === "off") return [{ repo: ".", remote: null, ok: false, cannot: "off", why: "issue sync is off" }];
    const policies = workspaceRepos(store);
    const repos = policies === null ? [{ path: ".", dir: projectDir }] : workingRepos(policies).map((name) => ({ path: name, dir: repoDirOf(projectDir, name) }));
    const outcomes: SyncOutcome[] = [];
    for (const repo of repos) outcomes.push(await syncRepo(store, repo.path, repo.dir, options, mode === "open"));
    return outcomes;
  } catch (error) {
    return [{ repo: ".", remote: null, ok: false, cannot: "failed", why: error instanceof Error ? error.message : String(error) }];
  } finally {
    store.close();
  }
}

/** `openOnly`: the Human chose only the open issues, so closed ones never held are not copied in. */
async function syncRepo(store: Store, path: string, dir: string, options: SyncOptions, openOnly: boolean): Promise<SyncOutcome> {
  const clock = options.now ?? (() => new Date());
  const repo: Repo | null = githubRepoOf(dir);
  if (repo === null) return { repo: path, remote: null, ok: false, cannot: "not_github", why: "origin names no GitHub repository" };
  const remote = `${repo.host}/${repo.owner}/${repo.name}`;
  const started = clock();
  const by = options.by ?? `${process.pid}@${os.hostname()}`;
  // The remote's row names the repo polled for it (trustmybot/tmb#467).
  store.mirror.remoteOf(syncerActor(null), remote, path);
  const refused = store.mirror.claim(remote, LISTS, by, iso(new Date(started.getTime() + FLOOR_MS)), iso(started), options.force === true);
  if (refused !== null) return { repo: path, remote, ok: false, cannot: "held", why: `${refused.held} until ${refused.until}`, until: refused.until };

  const rows = store.mirror.syncRows(remote);
  const fullPass = fullPassDue(rows, started, allChosenAt(store));
  const kept = keptOf(rows);
  if (fullPass) for (const list of FULL_PASS_LISTS) delete kept.lists[list];
  const ask = (options.askFor ?? askThroughGh)(dir);
  let answer: ReadAnswer;
  try {
    // The claim already kept the floor, so the reader is not asked to keep it again.
    answer = await readRemote({ repo, kept, ask, now: started, force: true, pageLimit: options.pageLimit, openIssuesOnly: openOnly });
  } catch (error) {
    answer = { ok: false, cannot: "failed", why: error instanceof Error ? error.message : String(error), keep: kept };
  }
  const floor = iso(new Date(clock().getTime() + FLOOR_MS));
  const byList = new Map(rows.map((row) => [row.list, row]));
  if (!answer.ok) {
    for (const list of LISTS) {
      const row = byList.get(list) ?? emptySyncRow(remote, list);
      store.mirror.putSyncRow({ ...row, waitUntil: answer.keep.waitUntil, claimedBy: null, claimUntil: floor, lastError: `${answer.cannot}: ${answer.why}` });
    }
    return { repo: path, remote, ok: false, cannot: answer.cannot, why: answer.why };
  }

  const folder = new Folder(store, path, openOnly);
  const detailsRow = byList.get(DETAILS_ROW);
  // A wait on the batched ask's own row holds back only the batched ask, never the lists.
  const detailsWait = detailsRow?.waitUntil != null && Date.parse(detailsRow.waitUntil) > clock().getTime() ? detailsRow.waitUntil : null;
  const askFor = async (ids: readonly string[]): Promise<DetailsAnswer> =>
    ids.length === 0 ? notAsked([], null)
    : detailsWait !== null ? notAsked(ids, { cannot: "too_soon", why: `the remote asked for a wait until ${detailsWait}`, waitUntil: detailsWait })
    : readDetails({ repo, ask, ids, now: clock() });
  const missedBefore = missedOf(detailsRow);
  let wanted: ReturnType<Folder["wanted"]> = { beforeFold: [], afterFold: [] };
  let first: DetailsAnswer = notAsked([], null);
  let lastError: string | null = null;
  try {
    // A held item's close or merge is asked for before the fold, so the event that writes it names
    // who did it. Its failure never holds the fold back: what it missed is kept and asked again.
    wanted = folder.wanted(answer);
    first = await askFor(wanted.beforeFold.map((entry) => entry.remoteId));
    folder.fold(answer, first.found);
    if (fullPass && !FULL_PASS_LISTS.some((list) => answer.incomplete.includes(list))) await checkGone(store, folder, repo, remote, ask, answer, iso(clock()), openOnly);
  } catch (error) {
    lastError = `failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  // The folded lists are kept before any ask after the fold, so a poll given up during it keeps them.
  keepLists(store, remote, byList, answer, lastError, fullPass ? iso(started) : null, floor, iso(clock()));
  if (lastError !== null) return { repo: path, remote, ok: false, cannot: "failed", why: lastError };

  try {
    // Then what only a new item needs, and what an earlier ask missed. They are kept as missed
    // before the ask, so a poll given up during it asks for them at the next one.
    const askedFirst = new Set(wanted.beforeFold.map((entry) => entry.remoteId));
    const later = [...wanted.afterFold, ...missedBefore.filter((entry) => !askedFirst.has(entry.remoteId))];
    const missedFirst = new Set(first.missed);
    const pending = [...wanted.beforeFold.filter((entry) => missedFirst.has(entry.remoteId)), ...later];
    if (later.length > 0) store.mirror.putSyncRow({ ...(detailsRow ?? emptySyncRow(remote, DETAILS_ROW)), resume: JSON.stringify(pending), claimedBy: null, claimUntil: floor });
    const laterIds = later.map((entry) => entry.remoteId);
    const second = first.failure !== null ? notAsked(laterIds, null) : await askFor(laterIds);
    const found = new Map([...first.found, ...second.found]);
    folder.settle([...wanted.afterFold, ...missedBefore], found);
    const details: DetailsAnswer = {
      found,
      missed: [...first.missed, ...second.missed],
      requests: first.requests + second.requests,
      failure: second.failure ?? first.failure,
      rejected: [...first.rejected, ...second.rejected],
    };
    const row = store.mirror.syncRows(remote).find((each) => each.list === DETAILS_ROW);
    keepDetails(store, remote, row, [...wanted.beforeFold, ...later], details, floor, iso(clock()));
  } catch (error) {
    const failed = `failed: ${error instanceof Error ? error.message : String(error)}`;
    for (const row of store.mirror.syncRows(remote)) if ((LISTS as readonly string[]).includes(row.list)) store.mirror.putSyncRow({ ...row, lastError: failed });
    return { repo: path, remote, ok: false, cannot: "failed", why: failed };
  }
  return { repo: path, remote, ok: true, changed: answer.changed, count: folder.count, incomplete: answer.incomplete, fullPass };
}

/** A batched ask not made: every id missed, with why, or none when there was nothing to ask. */
function notAsked(ids: readonly string[], failure: DetailsAnswer["failure"]): DetailsAnswer {
  return { found: new Map(), missed: [...ids], requests: 0, failure, rejected: [] };
}

/**
 * Keeps where each list's read stopped, once its changes are folded. A failed fold keeps the old
 * place, so the next read asks again; so does comments while issues were cut short, as a comment
 * whose issue is not in the record yet comes again with the next read, not never.
 */
function keepLists(store: Store, remote: string, byList: ReadonlyMap<string, SyncRow>, answer: Extract<ReadAnswer, { ok: true }>, lastError: string | null, fullPassAt: string | null, floor: string, finished: string): void {
  for (const list of LISTS) {
    const row = byList.get(list) ?? emptySyncRow(remote, list);
    const keepOld = lastError !== null || (list === "comments" && answer.incomplete.includes("issues"));
    const next = keepOld ? { tag: row.tag, since: row.since, resume: row.resume } : (answer.keep.lists[list] ?? { tag: null, since: null });
    store.mirror.putSyncRow({
      ...row,
      tag: next.tag,
      since: next.since,
      resume: next.resume ?? null,
      syncedAt: lastError === null ? finished : row.syncedAt,
      fullPassAt: fullPassAt !== null && lastError === null ? fullPassAt : row.fullPassAt,
      waitUntil: answer.keep.waitUntil,
      claimedBy: null,
      claimUntil: floor,
      lastError,
    });
  }
}

/**
 * Keeps what the batched ask missed, with its error and wait, on its own sync_state row, so a
 * failed or held ask never undoes the fold and the next read asks again. An id the remote rejected
 * even alone is not kept: its error names it. A remote that never had an item to ask after the
 * fold, nor missed one, gets no row.
 */
function keepDetails(store: Store, remote: string, row: SyncRow | undefined, asking: readonly DetailsWanted[], details: DetailsAnswer, floor: string, at: string): void {
  const unanswered = new Set(details.missed);
  const missed = new Map<string, DetailsWanted>();
  for (const entry of asking) {
    if (!unanswered.has(entry.remoteId)) continue;
    const before = missed.get(entry.remoteId);
    missed.set(entry.remoteId, { ...entry, close: entry.close || (before?.close ?? false) });
  }
  if (row === undefined && missed.size === 0 && details.rejected.length === 0) return;
  const failure = details.failure;
  const errors = [
    ...(failure === null ? [] : [`${failure.cannot}: ${failure.why}`]),
    ...details.rejected.map((entry) => `failed: the remote rejected ${entry.id}: ${entry.why}`),
  ];
  store.mirror.putSyncRow({
    ...(row ?? emptySyncRow(remote, DETAILS_ROW)),
    resume: missed.size === 0 ? null : JSON.stringify([...missed.values()]),
    syncedAt: failure === null ? at : (row?.syncedAt ?? null),
    waitUntil: failure?.waitUntil ?? null,
    claimedBy: null,
    claimUntil: floor,
    lastError: errors.length === 0 ? null : errors.join("; ").slice(0, 1000),
  });
}

/**
 * After a whole read, the held rows the remote no longer listed: each issue and pull request is asked
 * for directly, since only that tells deleted from moved, up to GONE_CHECKS_MAX a poll. A milestone
 * missing from the whole list is gone. When only the open issues were read, a held closed issue is
 * not looked for, and one held open that is there and closed takes its close.
 */
async function checkGone(store: Store, folder: Folder, repo: Repo, remote: string, ask: Ask, answer: Extract<ReadAnswer, { ok: true }>, at: string, openOnly: boolean): Promise<void> {
  const seen = new Set([...answer.issues, ...answer.pullRequests, ...answer.milestones].map((item) => item.remoteId));
  for (const milestone of store.mirror.presentMirrored("milestone", remote)) {
    if (!seen.has(milestone.remoteId)) folder.markGone("milestone", milestone.id, at);
  }
  let asked = 0;
  for (const kind of ["issue", "pull_request"] as const) {
    for (const held of store.mirror.presentMirrored(kind, remote)) {
      if (seen.has(held.remoteId) || (openOnly && kind === "issue" && held.state !== "open")) continue;
      const number = numberInUrl(held.url);
      if (number === null || asked >= GONE_CHECKS_MAX) continue;
      asked += 1;
      const item = await readItem({ repo, ask, kind, number });
      if (!item.ok) return;
      if (item.gone) folder.markGone(kind, held.id, at);
      else if (item.item.remote !== remote) folder.moved(kind, held.id, item.item);
      else if (kind === "issue") folder.fold({ issues: [item.item as RemoteIssue], comments: [], pullRequests: [], milestones: [] });
    }
  }
}

/**
 * Runs polls for one process at most one at a time and no more often than the floor, so a trigger
 * on every read of the record costs nothing between polls. Each trigger returns the poll in flight.
 * A poll held back by the record's floor or another session's claim waits only until that ends:
 * a session started inside another's floor must not add a floor of its own (trustmybot/tmb#513).
 */
export function syncTrigger(options: SyncOptions = {}): (projectDir: string) => Promise<void> {
  let running: Promise<void> | null = null;
  let nextAt = 0;
  return (projectDir) => {
    if (running !== null) return running;
    if (Date.now() < nextAt) return Promise.resolve();
    running = syncProject(projectDir, options)
      .then(
        (outcomes) => {
          // The soonest any repo may be read again: a held one when its hold ends, any other a floor from now.
          const floor = Date.now() + FLOOR_MS;
          nextAt = Math.min(floor, ...outcomes.map((outcome) => (!outcome.ok && outcome.cannot === "held" ? Date.parse(outcome.until) || floor : floor)));
        },
        () => {
          nextAt = Date.now() + FLOOR_MS;
        },
      )
      .finally(() => {
        running = null;
      });
    return running;
  };
}

/** A poll a short-lived process waited for: whether it has ended, and how to give it up. */
export type BriefSync = {
  /** True once the poll ended, whatever it found. */
  readonly ended: () => boolean;
  /** What the poll did for each repo once it ended; null while it runs or when it failed to start. */
  readonly outcomes: () => readonly SyncOutcome[] | null;
  /**
   * Gives up a poll that has not ended: stops its ask of the remote and gives its claim back, so
   * the next trigger polls at once. Returns false, and does nothing, when the poll had ended. Never throws.
   */
  readonly giveUp: () => boolean;
};

/**
 * One poll for a process that ends soon, such as a hook: under the same floor and claim as any
 * other, waited for `waitMs` at most. The caller gives up one still running before it ends itself,
 * so nothing runs on after it. Never throws.
 */
export async function syncBriefly(projectDir: string, waitMs: number, options: SyncOptions = {}): Promise<BriefSync> {
  const stop = new AbortController();
  const by = options.by ?? `${process.pid}@${os.hostname()}`;
  let ended = false;
  let outcomes: SyncOutcome[] | null = null;
  const poll = syncProject(projectDir, { askFor: (repoDir) => askThroughGh(repoDir, stop.signal), ...options, by }).then(
    (done) => {
      outcomes = done;
      ended = true;
    },
    () => void (ended = true),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([poll, new Promise<void>((resolve) => void (timer = setTimeout(resolve, waitMs)))]);
  clearTimeout(timer);
  return {
    ended: () => ended,
    outcomes: () => outcomes,
    giveUp: () => {
      if (ended) return false;
      stop.abort();
      try {
        const opened = openProjectStore(projectDir, { create: false });
        if (opened.ok) {
          try {
            opened.store.mirror.releaseClaims(by);
          } finally {
            opened.store.close();
          }
        }
      } catch {
        // A claim left behind runs out by itself.
      }
      return true;
    },
  };
}
