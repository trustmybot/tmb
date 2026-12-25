// The failed checks of pull requests (trustmybot/tmb#864, trustmybot/tmb#886), and the passed ones of those linked to
// local work, which the same ask brings (trustmybot/tmb#1005): asked for after the batched
// ask, in queries of their own, so a refusal never costs that ask, and recorded as rows never removed. What
// was read is kept even when the rest of an ask fails, and a pull request not read to its end is asked
// for again at a later poll. A pull request that holds a failure with no known ending is also asked for the
// later passes of that check. An open one whose checks are not known to have passed is read again at each
// poll, in turns, as a check that finishes does not change it. Those linked to its work before the first such poll
// are read once, a few a poll.
import { type CheckPass, emptySyncRow, type FailedCheck, type MirroredRow, type NewFailedCheck, type NewPassedCheck, type PassesAround, type Store, type SyncRow } from "../engine/index.ts";
import { syncerActor } from "./fold.ts";
import { type CheckFieldName, type ChecksQuery, checksQuery, COMMITS_PAGE, GRAPHQL_PATH, lackedCheckFields, moreRunsQuery, moreSuitesQuery, type NamedPass, PASS_NAMES_MAX, type Repo, remoteName, runAliases, runAsFailedCheck, runAsPass, runAsPassedCheck, statusAsFailedCheck, statusAsPass, statusAsPassedCheck, type SuiteSource, suiteSource } from "./github.ts";
import { graphqlBody, leaveOut, type Refusal, refusalOf } from "./reader.ts";
import type { Ask } from "./transport.ts";
import type { RemoteDetails } from "./types.ts";

/**
 * The sync_state row of the ask for failed checks: not a list, but where its last error and wait are
 * kept, with the remote ids of the pull requests still to ask in `resume`. On this row and the two below,
 * `since` is when its last ask failed, null after a good one.
 */
export const FAILED_CHECKS_ROW = "failed_checks";
/** The sync_state row of the open pull requests read again at each poll; `resume` holds the remote ids whose turn comes next. */
export const OPEN_FAILED_CHECKS_ROW = "failed_checks_open";
/**
 * The sync_state row of the past: `fullPassAt` is when the pull requests tmb linked to a feature branch or a task were listed, once, and
 * `resume` holds the remote ids still to ask, newest first.
 */
export const PAST_FAILED_CHECKS_ROW = "failed_checks_past";
/** The sync_state row of what the remote cannot answer of a check: not a list, but the names of the fields it refused, in `resume`, which no later ask asks for. */
export const CHECK_FIELDS_ROW = "failed_checks_fields";
/** The most pull requests one poll asks about, the past ones included; the rest wait for the next. */
export const FAILED_CHECKS_ASKS_MAX = 10;
/** The places in a poll kept for the open ones read again, and as many for the past, so a long list of changed ones holds back neither. */
export const FAILED_CHECKS_PLACES_KEPT = 2;
/**
 * Once the open ones read again in one poll held this many commits, the rest wait for their next turn. They are
 * asked for at every poll, so this bounds what they cost: about 42 rate-limit points a poll with one failed name, of GitHub's 5,000 an hour.
 */
export const FAILED_CHECKS_AGAIN_COMMITS_MAX = 100;

type Json = Record<string, any>;

/** What one read of a pull request's checks found. `failure` is null once it was read to its end; `answered` says the remote gave the pull request at all. */
type ChecksRead<T> = { found: T[]; commits: string[]; failure: Refusal | null; answered: boolean };
/** The failed checks found, and the passed ones. */
export type FailedChecksRead = ChecksRead<NewFailedCheck> & { passed: NewPassedCheck[] };

type ReadOptions = {
  repo: Repo;
  ask: Ask;
  id: string;
  now?: Date;
  /** How many commits it holds, when known. */
  commitCount?: number;
  /** The fields the remote is known to lack, not asked for. */
  without?: ReadonlySet<CheckFieldName>;
  /** Told of each field the remote refuses in this read, which then goes on without it. */
  onLacked?: (fields: readonly CheckFieldName[]) => void;
};

type FinishedCheck = { failed: NewFailedCheck | null; passed: NewPassedCheck | null };

/** Reads every failed and passed attempt on every commit of one pull request, by its remote id, in one read. Never throws. */
export async function readFailedChecks(options: ReadOptions): Promise<FailedChecksRead> {
  const { found, ...read } = await readChecks<FinishedCheck>(
    options,
    null,
    (run, commit, source) => ({ failed: runAsFailedCheck(run, commit, source), passed: runAsPassedCheck(run, commit, source) }),
    (status, commit) => ({ failed: statusAsFailedCheck(status, commit), passed: statusAsPassedCheck(status, commit) }),
  );
  return { ...read, found: found.flatMap(({ failed }) => failed ?? []), passed: found.flatMap(({ passed }) => passed ?? []) };
}

/** Reads every passed attempt of the checks with these names on every commit of one pull request. Never throws. */
export async function readPasses(options: ReadOptions, names: readonly string[]): Promise<ChecksRead<NamedPass>> {
  const wanted = new Set(names);
  const all: ChecksRead<NamedPass> = { found: [], commits: [], failure: null, answered: false };
  for (let at = 0; at < names.length; at += PASS_NAMES_MAX) {
    const read = await readChecks(options, names.slice(at, at + PASS_NAMES_MAX), runAsPass, at === 0 ? statusAsPass : () => null);
    all.found.push(...read.found.filter((pass) => wanted.has(pass.name)));
    if (at === 0) all.commits = read.commits;
    all.answered ||= read.answered;
    // With no answer to this query, nothing more is asked, also when an earlier one was answered.
    if (read.failure !== null) return { ...all, answered: read.answered, failure: read.failure };
  }
  return all;
}

/**
 * Reads the check runs and commit statuses of every commit of one pull request: the failed and passed runs when `names`
 * is null, else the passed runs of those names. `commits` are its commits, oldest first.
 */
async function readChecks<T>(
  options: ReadOptions,
  names: readonly string[] | null,
  ofRun: (run: Json | null, commit: string, source: SuiteSource) => T | null,
  ofStatus: (status: Json | null, commit: string) => T | null,
): Promise<ChecksRead<T>> {
  const { repo, ask } = options;
  const now = options.now ?? new Date();
  const found: T[] = [];
  let commits: string[] = [];
  let failure: Refusal | null = null;
  const without = new Set(options.without);
  const failed = (why: string): Refusal => ({ cannot: "failed", why, waitUntil: null });

  /** The node a query asks for, null when none came. One refused for a field the remote lacks is asked again without it. What went wrong is kept in `failure`, the first of each read, a wait before all. */
  const nodeOf = async (queryWithout: (without: ReadonlySet<CheckFieldName>) => ChecksQuery, own: Record<string, unknown>): Promise<{ node: Json | null; gone: boolean }> => {
    const fail = (refusal: Refusal): void => {
      if (failure === null || refusal.waitUntil !== null) failure = refusal;
    };
    try {
      const { query, variables: used } = queryWithout(without);
      const answer = await ask({ host: repo.host, path: GRAPHQL_PATH, graphql: { query, variables: { ...own, ...used } } });
      const refusal = refusalOf(answer, repo, now);
      if (refusal !== null || !answer.sent) {
        if (refusal !== null) fail(refusal);
        return { node: null, gone: false };
      }
      const { body, errors, said, limited } = graphqlBody(answer, now);
      const node = (body?.data?.node ?? null) as Json | null;
      const lacked = node === null && limited === null ? leaveOut(without, lackedCheckFields(errors)) : [];
      if (lacked.length > 0) {
        options.onLacked?.(lacked);
        return await nodeOf(queryWithout, own);
      }
      if (limited !== null) fail(limited);
      else if (node === null && errors.length > 0 && errors.every((error) => error?.type === "NOT_FOUND")) return { node, gone: true };
      else if (node === null || errors.length > 0) fail(failed(`the remote's answer ${node === null ? "held nothing" : "was partial"}${said === "" ? "" : `: ${said}`}`));
      return { node, gone: false };
    } catch (error) {
      fail(failed(error instanceof Error ? error.message : String(error)));
      return { node: null, gone: false };
    }
  };
  /** Where a list goes on, or null at its end; a cursor that does not move is a failure, not an endless read. */
  const next = (more: unknown, cursor: unknown, last: string | null): string | null => {
    if (more !== true) return null;
    if (typeof cursor === "string" && cursor !== "" && cursor !== last) return cursor;
    failure ??= failed("a list goes on, but the remote gave no place to go on from");
    return null;
  };
  const add = (check: T | null): void => {
    if (check !== null) found.push(check);
  };

  const longCommits: { id: string; oid: string; after: string }[] = [];
  const longSuites: { id: string; oid: string; source: SuiteSource; after: string; list: (typeof lists)[number] }[] = [];
  const lists = runAliases(names);
  const takeRuns = (runs: Json | null | undefined, oid: string, source: SuiteSource): void => {
    for (const run of runs?.nodes ?? []) add(ofRun(run, oid, source));
  };
  const takeSuites = (suites: Json | null | undefined, oid: string): void => {
    for (const suite of suites?.nodes ?? []) {
      const source = suiteSource(suite);
      for (const list of lists) {
        const runs = suite?.[list.alias] as Json | null | undefined;
        takeRuns(runs, oid, source);
        const after = next(runs?.pageInfo?.hasNextPage, runs?.pageInfo?.endCursor, null);
        if (after !== null) longSuites.push({ id: String(suite.id), oid, source, after, list });
      }
    }
  };

  const last = Math.min(COMMITS_PAGE, Math.max(1, options.commitCount ?? COMMITS_PAGE));
  let answered = false;
  let before: string | null = null;
  do {
    const { node, gone } = await nodeOf((lacking) => checksQuery(names, lacking), { id: options.id, last, before });
    // A pull request the remote no longer has is answered with nothing.
    if (gone) return { found, commits, failure, answered: true };
    if (node === null) return { found, commits, failure, answered };
    answered = true;
    const page: string[] = [];
    for (const entry of node.commits?.nodes ?? []) {
      const commit = entry?.commit as Json | null | undefined;
      if (typeof commit?.oid !== "string") continue;
      page.push(commit.oid);
      for (const status of commit.status?.contexts ?? []) add(ofStatus(status, commit.oid));
      takeSuites(commit.checkSuites, commit.oid);
      const after = next(commit.checkSuites?.pageInfo?.hasNextPage, commit.checkSuites?.pageInfo?.endCursor, null);
      if (after !== null) longCommits.push({ id: String(commit.id), oid: commit.oid, after });
    }
    commits = [...page, ...commits];
    if (!Array.isArray(node.commits?.nodes)) failure ??= failed("the remote's answer held no commits");
    before = next(node.commits?.pageInfo?.hasPreviousPage, node.commits?.pageInfo?.startCursor, before);
  } while (before !== null);

  for (const commit of longCommits) {
    let after: string | null = commit.after;
    while (after !== null) {
      const { node } = await nodeOf((lacking) => moreSuitesQuery(names, lacking), { id: commit.id, after });
      if (node === null) return { found, commits, failure: failure ?? failed(`commit ${commit.oid} is gone`), answered };
      takeSuites(node.checkSuites, commit.oid);
      after = next(node.checkSuites?.pageInfo?.hasNextPage, node.checkSuites?.pageInfo?.endCursor, after);
    }
  }
  for (const suite of longSuites) {
    let after: string | null = suite.after;
    while (after !== null) {
      const { node } = await nodeOf((lacking) => moreRunsQuery(suite.list.names, lacking), { id: suite.id, after });
      if (node === null) return { found, commits, failure: failure ?? failed(`a check suite of commit ${suite.oid} is gone`), answered };
      // Asked for alone, a list is the first of its query, whatever its place was in the suite.
      const runs = node[runAliases(suite.list.names)[0]!.alias] as Json | null | undefined;
      takeRuns(runs, suite.oid, suite.source);
      after = next(runs?.pageInfo?.hasNextPage, runs?.pageInfo?.endCursor, after);
    }
  }
  return { found, commits, failure, answered };
}

/**
 * The passes of a failure's own check around it: the first that ended after it, and the last before it. A
 * commit's place in the pull request decides, and the time only on one commit, or when the failing commit was
 * pushed away: a pass on an earlier commit that ended late fixes nothing.
 */
export function passesAround(check: Pick<FailedCheck, "name" | "headCommit" | "endedAt" | "createdAt">, passes: readonly NamedPass[], commits: readonly string[]): Pick<PassesAround, "nextPass" | "lastPass"> {
  const place = new Map(commits.map((commit, index) => [commit, index]));
  const failing = place.get(check.headCommit);
  const ended = Date.parse(check.endedAt ?? check.createdAt);
  const isLater = (pass: NamedPass): boolean => {
    const passing = place.get(pass.commit);
    return failing === undefined || passing === undefined || passing === failing ? Date.parse(pass.at) > ended : passing > failing;
  };
  let nextPass: CheckPass | null = null;
  let lastPass: CheckPass | null = null;
  for (const pass of passes) {
    if (pass.name !== check.name) continue;
    const { commit, at } = pass;
    if (isLater(pass)) {
      if (nextPass === null || Date.parse(at) < Date.parse(nextPass.at)) nextPass = { commit, at };
      continue;
    }
    const further = lastPass === null ? 1 : (place.get(commit) ?? 0) - (place.get(lastPass.commit) ?? 0);
    if (lastPass === null || further > 0 || (further === 0 && Date.parse(at) > Date.parse(lastPass.at))) lastPass = { commit, at };
  }
  return { nextPass, lastPass };
}

/** The ids still to ask, or the names kept, from the row; none when it is missing or unreadable. */
export function pendingOf(row: SyncRow | undefined): string[] {
  try {
    const kept = JSON.parse(row?.resume ?? "[]") as unknown;
    return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export type AskFailedChecksOptions = {
  store: Store;
  repo: Repo;
  ask: Ask;
  /** The remote ids of the pull requests whose details were asked for as new or changed. */
  wanted: readonly string[];
  /** The remote ids of the open ones to read again though nothing changed them, in turn, as `openToReadAgain` gives them. */
  again?: readonly string[];
  /** What the batched ask of this poll found, by remote id. */
  details?: ReadonlyMap<string, RemoteDetails>;
  /** A poll also asks for what earlier asks left and for the past; a listener's event does not. */
  poll: boolean;
  clock: () => Date;
};

/**
 * The open pull requests a poll reads again though nothing changed them: those whose checks are not known to
 * have all passed, whoever opened them, since a check that finishes does not change its pull request. First
 * come those an earlier poll had no place for, also when their checks passed meanwhile. `wanted` are left out.
 */
export function openToReadAgain(store: Store, remote: string, wanted: readonly string[]): string[] {
  const asked = new Set(wanted);
  const waiting = pendingOf(store.mirror.syncRows(remote).find((row) => row.list === OPEN_FAILED_CHECKS_ROW));
  return [...new Set([...waiting, ...store.mirror.openPullRequestsNotPassed(remote)])].filter((id) => !asked.has(id));
}

/**
 * Of the pull requests wanted, those the record holds, the newest opened first. One tmb linked to no feature branch
 * or task that had ended before failed checks were first read, at `firstReadAt`, is left out: a first sync brings
 * in every pull request of the repo, and those of others are read only from then on.
 */
function heldOf(store: Store, wanted: readonly string[], firstReadAt: string | null): string[] {
  const openedAt = (row: MirroredRow): number => Date.parse(String(row.remote_created_at ?? row.created_at));
  const endedBefore = (row: MirroredRow): boolean =>
    firstReadAt !== null && row.state !== "open" && row.link_source !== "tmb" && Date.parse(String(row.remote_updated_at)) < Date.parse(firstReadAt);
  return [...new Set(wanted)]
    .flatMap((remoteId) => store.mirror.findMirrored("pull_request", remoteId) ?? [])
    .filter((row) => !endedBefore(row))
    .sort((a, b) => openedAt(b) - openedAt(a))
    .map((row) => String(row.remote_id));
}

/** Changes one row's ids still to ask, or the names it keeps, with its other columns, in one transaction. */
export function keepPending(store: Store, remote: string, list: string, pending: (held: string[]) => string[], changes: Partial<SyncRow> = {}): void {
  store.transaction(() => {
    const row = store.mirror.syncRows(remote).find((each) => each.list === list);
    const ids = [...new Set(pending(pendingOf(row)))];
    store.mirror.putSyncRow({ ...(row ?? emptySyncRow(remote, list)), ...changes, resume: ids.length === 0 ? null : JSON.stringify(ids) });
  });
}

/** When failed checks were first read: when the past was listed, else now for the poll that lists it. A listener's event before that has none. */
const firstReadOf = (rows: readonly SyncRow[], poll: boolean, now: Date): string | null => rows.find((row) => row.list === PAST_FAILED_CHECKS_ROW)?.fullPassAt ?? (poll ? now.toISOString() : null);

/**
 * Keeps the pull requests a fold changed as still to ask. Called in the fold's own transaction: a later poll
 * finds them unchanged, so a run given up before `askFailedChecks` would otherwise never ask for an ended one.
 */
export function keepFailedChecksToAsk({ store, remote, wanted, poll, now }: { store: Store; remote: string; wanted: readonly string[]; poll: boolean; now: Date }): void {
  const ids = heldOf(store, wanted, poll ? firstReadOf(store.mirror.syncRows(remote), poll, now) : null);
  if (ids.length > 0) keepPending(store, remote, FAILED_CHECKS_ROW, (held) => [...ids, ...held]);
}

/** Reads one pull request's failures, and its passes when it is linked to local work, into the record, then the passes of the failures whose ending is not known yet. */
async function readInto(store: Store, options: ReadOptions, firstReadAt: string | null): Promise<Omit<FailedChecksRead, "found" | "passed">> {
  const remote = remoteName(options.repo);
  const { found, passed, ...read } = await readFailedChecks({
    ...options,
    without: new Set(pendingOf(store.mirror.syncRows(remote).find((row) => row.list === CHECK_FIELDS_ROW)) as CheckFieldName[]),
    onLacked: (fields) => keepPending(store, remote, CHECK_FIELDS_ROW, (held) => [...held, ...fields]),
  });
  const held = store.mirror.findMirrored("pull_request", options.id);
  if (held === null) return read;
  const isPast = (check: NewFailedCheck): boolean => firstReadAt !== null && check.endedAt !== null && Date.parse(check.endedAt) < Date.parse(firstReadAt);
  if (found.length > 0) store.recordFailedChecks(syncerActor(null), held.id, found.map((check) => (isPast(check) ? { ...check, past: true } : check)));
  if (passed.length > 0) store.passedChecks.recordPassedChecks(syncerActor(null), held.id, passed);
  // One the remote no longer has gives no commit, and says nothing about how its failures ended.
  if (read.failure !== null || read.commits.length === 0) return read;
  const unended = store.failedChecks.unendedFailedChecks(held.id);
  if (unended.length === 0) return read;
  const passes = await readPasses({ ...options, commitCount: read.commits.length }, [...new Set(unended.map((check) => check.name))]);
  if (passes.failure === null) {
    store.transaction(() => {
      for (const check of unended) {
        const around = passesAround(check, passes.found, passes.commits);
        store.failedChecks.recordPasses(syncerActor(null), check.id, { ...around, noPass: held.state !== "open" && around.nextPass === null });
      }
    });
  }
  return { ...read, failure: passes.failure, answered: passes.answered };
}

/**
 * Asks for the failed checks of the pull requests wanted, one at a time, and records them. All are kept as
 * still to ask before the first ask and each is taken off once read to its end, so a run given up loses
 * none. One that failed goes behind the others. Then come the open ones read again and last the past, within
 * the same limit, with a few places kept for each. A failure with no answer at all, as with no network, a
 * wait, or a server that does not know the query, ends the asking, so it costs one request a poll; the next
 * poll then asks the other rows first. One that answered in part ends only its own. While the remote's wait
 * on any row of it lasts, nothing is asked. A failed ask is kept on its row and never thrown.
 */
export async function askFailedChecks(options: AskFailedChecksOptions): Promise<void> {
  const { store, repo, ask, clock, details } = options;
  const remote = remoteName(repo);
  const rows = store.mirror.syncRows(remote);
  const rowOf = (list: string): SyncRow | undefined => rows.find((row) => row.list === list);
  const pendingOn = (list: string): string[] => pendingOf(rowOf(list));
  const keep = (list: string, pending: (held: string[]) => string[], changes: Partial<SyncRow> = {}): void => keepPending(store, remote, list, pending, changes);

  const now = clock();
  const listedAt = rowOf(PAST_FAILED_CHECKS_ROW)?.fullPassAt ?? null;
  const firstReadAt = firstReadOf(rows, options.poll, now);
  const due = [...new Set([...heldOf(store, options.wanted, options.poll ? firstReadAt : null), ...(options.poll ? pendingOn(FAILED_CHECKS_ROW) : [])])];
  if (due.length > 0) keep(FAILED_CHECKS_ROW, (held) => [...due, ...held]);
  let again: string[] = [];
  let past: string[] = [];
  if (options.poll) {
    // One whose head commit has no check at all, as in a repo with no CI, has nothing new to read.
    again = (options.again ?? []).filter((id) => !due.includes(id) && details?.get(id)?.checks !== null);
    if (again.length > 0) keep(OPEN_FAILED_CHECKS_ROW, () => again);
    else if (rowOf(OPEN_FAILED_CHECKS_ROW) !== undefined) keep(OPEN_FAILED_CHECKS_ROW, () => [], { lastError: null, since: null });
    past = (listedAt !== null ? pendingOn(PAST_FAILED_CHECKS_ROW) : store.mirror.pullRequestsTmbOpened(remote)).filter((id) => !due.includes(id) && !again.includes(id));
    // One that is asked for anyway is no longer the past's to ask.
    if (listedAt === null || past.length < pendingOn(PAST_FAILED_CHECKS_ROW).length) keep(PAST_FAILED_CHECKS_ROW, () => past, listedAt === null ? { fullPassAt: now.toISOString() } : {});
  }
  if (rows.some((row) => row.waitUntil !== null && Date.parse(row.waitUntil) > now.getTime())) return;

  const firstFailures = new Map<string, Refusal>();
  let commitsAgain = 0;
  for (const { id, list } of placesOf({ due, again, past }, (list) => rowOf(list)?.since ?? "")) {
    if (list === OPEN_FAILED_CHECKS_ROW && commitsAgain >= FAILED_CHECKS_AGAIN_COMMITS_MAX) continue;
    const read = await readInto(store, { repo, ask, id, now: clock(), commitCount: details?.get(id)?.commitCount }, firstReadAt);
    if (list === OPEN_FAILED_CHECKS_ROW) commitsAgain += read.commits.length;
    if (read.failure !== null && !firstFailures.has(list)) firstFailures.set(list, read.failure);
    const firstFailure = firstFailures.get(list);
    const waitUntil = read.failure?.waitUntil ?? null;
    const lastError = firstFailure === undefined ? null : `${firstFailure.cannot}: the failed checks: ${firstFailure.why}`.slice(0, 1000);
    keep(list, (pending) => [...pending.filter((each) => each !== id), ...(read.failure === null ? [] : [id])], { waitUntil, lastError, since: lastError === null ? null : now.toISOString() });
    if (read.failure !== null && (!read.answered || waitUntil !== null)) return;
  }
}

/**
 * The pull requests one poll asks about, in order: the changed ones, the open ones again, the past. A row whose last ask
 * failed comes after the others, the longest ago first, so one the remote always refuses holds none of them back.
 */
function placesOf({ due, again, past }: { due: string[]; again: string[]; past: string[] }, failedAt: (list: string) => string): { id: string; list: string }[] {
  const kept = (ids: string[]): number => Math.min(ids.length, FAILED_CHECKS_PLACES_KEPT);
  const dueNow = due.slice(0, FAILED_CHECKS_ASKS_MAX - kept(again) - kept(past));
  const againNow = again.slice(0, FAILED_CHECKS_ASKS_MAX - dueNow.length - kept(past));
  const pastNow = past.slice(0, FAILED_CHECKS_ASKS_MAX - dueNow.length - againNow.length);
  return [
    { list: FAILED_CHECKS_ROW, ids: dueNow },
    { list: OPEN_FAILED_CHECKS_ROW, ids: againNow },
    { list: PAST_FAILED_CHECKS_ROW, ids: pastNow },
  ]
    .sort((a, b) => failedAt(a.list).localeCompare(failedAt(b.list)))
    .flatMap(({ list, ids }) => ids.map((id) => ({ id, list })));
}
