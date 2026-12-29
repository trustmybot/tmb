// The failed checks of pull requests (trustmybot/tmb#864, trustmybot/tmb#886), and the passed ones of those linked to
// local work, which the same ask brings (trustmybot/tmb#1005): asked for after the batched
// ask, in queries of their own, so a refusal never costs that ask, and recorded as rows never removed. What
// was read is kept even when the rest of an ask fails, and a pull request not read to its end is asked
// for again at a later poll. A pull request that holds a failure with no known ending is also asked for the
// later passes of that check. An open one whose checks are not known to have passed is read again at each
// poll, in turns, as a check that finishes does not change it. Those linked to its work before the first such poll
// are read once, a few a poll. One too large for one request is read in parts, over several polls, and
// pull-request-parts.ts keeps how far that came.
import { emptySyncRow, type MirroredRow, type NewFailedCheck, type NewPassedCheck, type Store, type SyncRow } from "../engine/index.ts";
import { syncerActor } from "./fold.ts";
import { type CheckFieldName, type ChecksQuery, checksQuery, COMMIT_CHECKS_BATCH, commitChecksQuery, COMMITS_PAGE, GRAPHQL_PATH, isPendingResult, isPullRequestSuite, isQueryUnknown, isStatusRunning, isSuiteRunning, lackedCheckFields, moreRunsQuery, moreSuitesQuery, type NamedPass, PASS_NAMES_MAX, PULL_REQUEST_COMMITS_QUERY, type Repo, remoteName, runAliases, runAsFailedCheck, runAsPass, runAsPassedCheck, statusAsFailedCheck, statusAsPass, statusAsPassedCheck, type SuiteSource, suiteSource } from "./github.ts";
import { type CommitId, dropPartsBut, isHeldBack, isUnchanged, keepParts, type PartsKept, partsOf, passesAround, PlaceInRead, type PullRequestNow } from "./pull-request-parts.ts";
import { graphqlBody, leaveOut, type Refusal, refusalOf } from "./reader.ts";
import { endsAsking, isRetryDue, RequestSize, type Retry } from "./request-parts.ts";
import type { Ask } from "./transport.ts";
import type { RemoteDetails } from "./types.ts";

export { passesAround } from "./pull-request-parts.ts";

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
/**
 * Once the asks for one pull request made this many requests in one poll, the next poll goes on. Only the further pages of one request's
 * suites and runs are read to their end past it, and the passes of a pull request read in one request.
 */
export const PULL_REQUEST_REQUESTS_MAX = 10;

type Json = Record<string, any>;

/**
 * What one read of a pull request's checks found. `failure` is null once it was read to its end; `answered` says the remote gave the pull
 * request at all, and `refused` that it answered an ask with errors about what was asked for, or about the query when `query`. `older` is
 * where the commits go on after a read of one page, null at their end.
 */
type ChecksRead<T> = { found: T[]; commits: string[]; failure: Refusal | null; answered: boolean; refused: "query" | "part" | null; older: string | null };
/** The failed checks found, and the passed ones. */
export type FailedChecksRead = ChecksRead<NewFailedCheck> & { passed: NewPassedCheck[]; seen: ReadonlyMap<string, CommitSeen> };
/** A commit as a read found it: its node id, the result of all its checks in the remote's words, null when not asked for, and whether any has not ended. */
type CommitSeen = { id: string; checks: string | null; isRunning: boolean };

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
  /** Which suites are read, all when left out. */
  isOwnSuite?: (source: SuiteSource) => boolean;
  /** Whether the commit statuses are left out. */
  skipsStatuses?: boolean;
  /** Whether only the first page of commits is read, with all their suites and runs. */
  isOnePage?: boolean;
};

type CommitReadOptions = Omit<ReadOptions, "id" | "commitCount">;

type FinishedCheck = { failed: NewFailedCheck | null; passed: NewPassedCheck | null };

const finishedRun = (run: Json | null, commit: string, source: SuiteSource): FinishedCheck => ({ failed: runAsFailedCheck(run, commit, source), passed: runAsPassedCheck(run, commit, source) });
const finishedStatus = (status: Json | null, commit: string): FinishedCheck => ({ failed: statusAsFailedCheck(status, commit), passed: statusAsPassedCheck(status, commit) });

/** Reads every failed and passed attempt on every commit of one pull request, by its remote id, in one read. Never throws. */
export const readFailedChecks = (options: ReadOptions): Promise<FailedChecksRead> => readFinished(options, pullRequestCommits(options, null));

async function readFinished(options: CommitReadOptions, source: CommitSource): Promise<FailedChecksRead> {
  const seen = new Map<string, CommitSeen>();
  const noted: CommitSource = {
    ...source,
    pageIn: (data) => {
      const page = source.pageIn(data);
      for (const commit of page?.commits ?? []) {
        if (typeof commit?.oid !== "string") continue;
        const checks = typeof commit.statusCheckRollup?.state === "string" ? commit.statusCheckRollup.state.toLowerCase() : null;
        seen.set(commit.oid, { id: String(commit.id), checks, isRunning: isPendingResult(checks) });
      }
      return page;
    },
    seeSuite: (suite, commit) => {
      if (isSuiteRunning(suite)) seen.get(commit)!.isRunning = true;
    },
  };
  const ofStatus = (status: Json | null, commit: string): FinishedCheck => {
    if (isStatusRunning(status)) seen.get(commit)!.isRunning = true;
    return finishedStatus(status, commit);
  };
  const { found, ...read } = await readChecks<FinishedCheck>(options, noted, null, finishedRun, ofStatus);
  return { ...read, found: found.flatMap(({ failed }) => failed ?? []), passed: found.flatMap(({ passed }) => passed ?? []), seen };
}

/**
 * The finished checks of one commit: its failures and its passes, with the result of all its checks in the remote's words, which is red as
 * soon as one failed. `isRunning` says whether any has not ended, so that more may come.
 */
export type CommitChecks = { failed: NewFailedCheck[]; passes: CheckResult[]; checks: string | null; isRunning: boolean };
/** How long the checks of a commit that still run are waited for: one canceled without an end is given up then. */
const RUNNING_MS = 24 * 60 * 60_000;
/** Whether a commit whose checks still run is read again, by when the wait for them began. */
export const isWaitedFor = (since: string, now: Date): boolean => now.getTime() - Date.parse(since) < RUNNING_MS;
/** A pass of a check, told apart from one of the same name by its workflow. */
export type CheckResult = NamedPass & { workflow: string | null };
/** Whether two results are of one check: one name in one workflow. */
export const isSameCheck = (a: { name: string; workflow?: string | null }, b: { name: string; workflow?: string | null }): boolean => a.name === b.name && (a.workflow ?? null) === (b.workflow ?? null);

/** Some commits by their node ids, or one by its id in git. */
export type CommitsWanted = { ids: readonly string[] } | { oid: string };
/** What a read of some commits gave, by commit; one the remote no longer has is left out. All or nothing: `failure` says why there is nothing. */
export type CommitChecksRead = { commits: Map<string, CommitChecks>; failure: Refusal | null; answered: boolean };

/** Reads the finished checks of some commits, whether or not a pull request holds them, as a pull request's are read. Never throws. */
export async function readCommitChecks(options: CommitReadOptions & { of: CommitsWanted }): Promise<CommitChecksRead> {
  const { of, repo } = options;
  const { found, passed, seen, failure, answered } = await readFinished(options, commitsWanted(of, repo));
  if (failure !== null) return { commits: new Map(), failure, answered };
  const commits = new Map<string, CommitChecks>([...seen].map(([commit, { checks, isRunning }]) => [commit, { failed: [], passes: [], checks, isRunning }]));
  for (const failed of found) commits.get(failed.headCommit)!.failed.push(failed);
  for (const { conclusion, name, workflow, headCommit, endedAt } of passed) if (conclusion === "success") commits.get(headCommit)!.passes.push({ name, workflow, commit: headCommit, at: endedAt });
  return { commits, failure: null, answered };
}

/** Reads every passed attempt of the checks with these names on every commit of one pull request. Never throws. */
export async function readPasses(options: ReadOptions, names: readonly string[]): Promise<ChecksRead<NamedPass>> {
  const wanted = new Set(names);
  const all: ChecksRead<NamedPass> = { found: [], commits: [], failure: null, answered: false, refused: null, older: null };
  for (let at = 0; at < names.length; at += PASS_NAMES_MAX) {
    const read = await readChecks(options, pullRequestCommits(options, names.slice(at, at + PASS_NAMES_MAX)), names.slice(at, at + PASS_NAMES_MAX), runAsPass, at === 0 ? statusAsPass : () => null);
    all.found.push(...read.found.filter((pass) => wanted.has(pass.name)));
    if (at === 0) all.commits = read.commits;
    all.answered ||= read.answered;
    // With no answer to this query, nothing more is asked, also when an earlier one was answered.
    if (read.failure !== null) return { ...all, answered: read.answered, failure: read.failure, refused: read.refused };
  }
  return all;
}

/** Where the commits to read come from: the query of one page, its own variables, and the page an answer's data hold, null when they hold none. */
type CommitSource = {
  query: (without: ReadonlySet<CheckFieldName>) => ChecksQuery;
  variables: (before: string | null) => Record<string, unknown>;
  /** `before` is where the older commits go on, as the remote gives it, null for none. `commits` is null when the page has no such list. */
  pageIn: (data: Json) => { commits: (Json | null)[] | null; before: { more: unknown; cursor: unknown } | null } | null;
  /** Told of each check suite of a commit, whatever its runs. */
  seeSuite?: (suite: Json | null, commit: string) => void;
};

/** These commits, all in one page. */
const commitsWanted = (of: CommitsWanted, repo: Repo): CommitSource => ({
  query: (without) => ({ query: commitChecksQuery("ids" in of ? "ids" : "oid", without), variables: {} }),
  variables: () => ("ids" in of ? { commits: of.ids } : { owner: repo.owner, repo: repo.name, oid: of.oid }),
  pageIn: (data) => {
    const commits = "ids" in of ? data.nodes : data.repository === undefined || data.repository === null ? null : [data.repository.object ?? null];
    return Array.isArray(commits) ? { commits, before: null } : null;
  },
});

/** How many commits the first request for a pull request asks for. */
const firstPageOf = (commitCount: number | undefined): number => Math.min(COMMITS_PAGE, Math.max(1, commitCount ?? COMMITS_PAGE));

/** The commits of one pull request, the newest page first. */
function pullRequestCommits({ id, commitCount }: ReadOptions, names: readonly string[] | null): CommitSource {
  const last = firstPageOf(commitCount);
  return {
    query: (without) => checksQuery(names, without),
    variables: (before) => ({ id, last, before }),
    pageIn: ({ node }) => {
      if (node === null || node === undefined) return null;
      const { nodes, pageInfo } = (node.commits ?? {}) as Json;
      return { commits: Array.isArray(nodes) ? nodes.map((entry) => entry?.commit ?? null) : null, before: { more: pageInfo?.hasPreviousPage, cursor: pageInfo?.startCursor } };
    },
  };
}

/**
 * Reads the check runs and commit statuses of every commit of `source`: the failed and passed runs when `names`
 * is null, else the passed runs of those names. `commits` are its commits, oldest first.
 */
async function readChecks<T>(
  options: CommitReadOptions,
  source: CommitSource,
  names: readonly string[] | null,
  ofRun: (run: Json | null, commit: string, source: SuiteSource) => T | null,
  ofStatus: (status: Json | null, commit: string) => T | null,
): Promise<ChecksRead<T>> {
  const { repo, ask } = options;
  const { seeSuite } = source;
  const now = options.now ?? new Date();
  const found: T[] = [];
  let commits: string[] = [];
  let failure: Refusal | null = null;
  let refused: ChecksRead<T>["refused"] = null;
  const without = new Set(options.without);
  const failed = (why: string): Refusal => ({ cannot: "failed", why, waitUntil: null });

  const nodeIn = (data: Json): Json | null => (data.node ?? null) as Json | null;
  /** What a query asks for, as `partIn` finds it in the answer's data, null when none came. One refused for a field the remote lacks is asked again without it. What went wrong is kept in `failure`, the first of each read, a wait before all. */
  const partOf = async <Part>(queryWithout: (without: ReadonlySet<CheckFieldName>) => ChecksQuery, own: Record<string, unknown>, partIn: (data: Json) => Part | null): Promise<{ node: Part | null; gone: boolean }> => {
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
      const node = body?.data === null || body?.data === undefined ? null : partIn(body.data as Json);
      // A commit missing from a list of them is a null in it; an error inside a node leaves that node in part.
      const gone = errors.length > 0 && errors.every((error) => error?.type === "NOT_FOUND" && (node === null || error.path?.[0] === "nodes"));
      const lacked = node === null && limited === null ? leaveOut(without, lackedCheckFields(errors)) : [];
      if (lacked.length > 0) {
        options.onLacked?.(lacked);
        return await partOf(queryWithout, own, partIn);
      }
      if (limited !== null) fail(limited);
      else if (gone) return { node, gone };
      if (limited === null && errors.length > 0) refused ??= isQueryUnknown(errors) ? "query" : "part";
      if (limited === null && (node === null || errors.length > 0)) fail(failed(`the remote's answer ${node === null ? "held nothing" : "was partial"}${said === "" ? "" : `: ${said}`}`));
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
      if (options.isOwnSuite?.(source) === false) continue;
      seeSuite?.(suite, oid);
      for (const list of lists) {
        const runs = suite?.[list.alias] as Json | null | undefined;
        takeRuns(runs, oid, source);
        const after = next(runs?.pageInfo?.hasNextPage, runs?.pageInfo?.endCursor, null);
        if (after !== null) longSuites.push({ id: String(suite.id), oid, source, after, list });
      }
    }
  };

  let answered = false;
  let before: string | null = null;
  const readSoFar = (): ChecksRead<T> => ({ found, commits, failure, answered, refused, older: before });
  do {
    const { node, gone } = await partOf(source.query, source.variables(before), source.pageIn);
    // A pull request the remote no longer has is answered with nothing.
    if (gone && node === null) return { ...readSoFar(), answered: true };
    if (node === null) return readSoFar();
    answered = true;
    const page: string[] = [];
    for (const commit of node.commits ?? []) {
      if (typeof commit?.oid !== "string") continue;
      page.push(commit.oid);
      for (const status of options.skipsStatuses === true ? [] : (commit.status?.contexts ?? [])) add(ofStatus(status, commit.oid));
      takeSuites(commit.checkSuites, commit.oid);
      const after = next(commit.checkSuites?.pageInfo?.hasNextPage, commit.checkSuites?.pageInfo?.endCursor, null);
      if (after !== null) longCommits.push({ id: String(commit.id), oid: commit.oid, after });
    }
    commits = [...page, ...commits];
    if (node.commits === null) failure ??= failed("the remote's answer held no commits");
    before = next(node.before?.more, node.before?.cursor, before);
  } while (before !== null && options.isOnePage !== true);

  for (const commit of longCommits) {
    let after: string | null = commit.after;
    while (after !== null) {
      const { node } = await partOf((lacking) => moreSuitesQuery(names, lacking), { id: commit.id, after }, nodeIn);
      if (node === null) return { ...readSoFar(), failure: failure ?? failed(`commit ${commit.oid} is gone`) };
      takeSuites(node.checkSuites, commit.oid);
      after = next(node.checkSuites?.pageInfo?.hasNextPage, node.checkSuites?.pageInfo?.endCursor, after);
    }
  }
  for (const suite of longSuites) {
    let after: string | null = suite.after;
    while (after !== null) {
      const { node } = await partOf((lacking) => moreRunsQuery(suite.list.names, lacking), { id: suite.id, after }, nodeIn);
      if (node === null) return { ...readSoFar(), failure: failure ?? failed(`a check suite of commit ${suite.oid} is gone`) };
      // Asked for alone, a list is the first of its query, whatever its place was in the suite.
      const runs = node[runAliases(suite.list.names)[0]!.alias] as Json | null | undefined;
      takeRuns(runs, suite.oid, suite.source);
      after = next(runs?.pageInfo?.hasNextPage, runs?.pageInfo?.endCursor, after);
    }
  }
  return readSoFar();
}

type ListedCommit = { id: string; oid: string; cursor: string };

/** Lists one page of a pull request's commits, oldest first, with no checks. `isGone`: the remote no longer has the pull request. */
async function listCommits(options: ReadOptions, before: string | null): Promise<Pick<ChecksRead<never>, "failure" | "answered" | "refused"> & { commits: ListedCommit[]; hasOlder: boolean; isGone: boolean }> {
  let commits: ListedCommit[] = [];
  let hasOlder = false;
  let isGone = true;
  const source: CommitSource = {
    query: () => ({ query: PULL_REQUEST_COMMITS_QUERY, variables: {} }),
    variables: () => ({ id: options.id, last: COMMITS_PAGE, before }),
    pageIn: ({ node }) => {
      if (node === null || node === undefined) return null;
      isGone = false;
      const { edges, pageInfo } = (node.commits ?? {}) as Json;
      if (!Array.isArray(edges)) return { commits: null, before: null };
      commits = edges.map((edge) => ({ id: String(edge?.node?.commit?.id), oid: String(edge?.node?.commit?.oid), cursor: String(edge?.cursor) }));
      hasOlder = pageInfo?.hasPreviousPage === true;
      return { commits: [], before: null };
    },
  };
  const { failure, answered, refused } = await readChecks<never>(options, source, null, () => null, () => null);
  return { commits, hasOlder, isGone, failure, answered, refused };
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
  /** The repo's base branch, when known: of a pull request from it, only the checks its own events started are read. */
  baseBranch?: string | null;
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

/** The fields of a check the remote is known to lack, for a read to leave out, and where a read tells of more. */
export const lackedFieldsOf = (store: Store, remote: string): Required<Pick<ReadOptions, "without" | "onLacked">> => ({
  without: new Set(pendingOf(store.mirror.syncRows(remote).find((row) => row.list === CHECK_FIELDS_ROW)) as CheckFieldName[]),
  onLacked: (fields) => keepPending(store, remote, CHECK_FIELDS_ROW, (held) => [...held, ...fields]),
});

/** Whether the remote's wait on any of these rows lasts. */
export const waitLasts = (rows: readonly SyncRow[], now: Date): boolean => rows.some((row) => row.waitUntil !== null && Date.parse(row.waitUntil) > now.getTime());

/**
 * What to ask of the commits owed, in requests: those not asked for before, at most COMMIT_CHECKS_BATCH together, then the one that
 * failed longest ago by itself, so a commit the remote always refuses costs one request and holds none of the others back.
 */
export function commitTurns(owed: readonly string[], behind: readonly string[]): string[][] {
  const failed = behind.filter((commit) => owed.includes(commit));
  return [owed.filter((commit) => !failed.includes(commit)).slice(0, COMMIT_CHECKS_BATCH), failed.slice(0, 1)].filter((turn) => turn.length > 0);
}
/** The commits behind the others after a run: those left of before, then those whose ask failed in it. */
export const stillBehind = (behind: readonly string[], owed: readonly string[], done: ReadonlySet<string>, failed: ReadonlySet<string>): string[] => [
  ...behind.filter((commit) => owed.includes(commit) && !done.has(commit) && !failed.has(commit)),
  ...failed,
];

/** What a row keeps of an ask's end: its error and its wait, both null after a good one. `of` names what was asked for. */
export function endOfAsk(failure: Refusal | null, of: string, now: Date): Pick<SyncRow, "lastError" | "waitUntil" | "since"> {
  return failure === null ? { lastError: null, waitUntil: null, since: null } : { lastError: `${failure.cannot}: ${of}: ${failure.why}`.slice(0, 1000), waitUntil: failure.waitUntil, since: now.toISOString() };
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

/**
 * What is read of a pull request: all, but of one whose head is the repo's own base branch only what its own events started. The commit
 * statuses and the other suites there are the base branch's, which base-failures.ts reads. A remote that names no event cannot tell them apart,
 * and on one that cannot give the branch's history nothing else reads them, so there all of them are the pull request's.
 */
function ownChecksOf(held: MirroredRow | null, remote: string, baseBranch: string | null, without: ReadonlySet<string>): Pick<ReadOptions, "isOwnSuite" | "skipsStatuses"> {
  const isFromBase = baseBranch !== null && held?.head_branch === baseBranch && String(held.head_remote).toLowerCase() === remote.toLowerCase();
  return isFromBase && !["workflowRun", "runEvent", "baseHistory"].some((name) => without.has(name)) ? { isOwnSuite: isPullRequestSuite, skipsStatuses: true } : {};
}

/** How one poll's asks for one pull request ended: `isDone` once it was read to its end, `isWaiting` when only commits that could not be read even alone are left. `commits` is how many were read. */
type PullRequestRead = { isDone: boolean; isWaiting: boolean; failure: Refusal | null; answered: boolean; commits: number };

/**
 * Reads one pull request's checks into the record and how its failures ended: in one request, and one more for the passes, when it answers
 * that, else in parts, over several polls when need be.
 */
async function readInto(options: ReadOptions & { store: Store; now: Date }, held: MirroredRow, firstReadAt: string | null, baseBranch: string | null, isAnew: boolean): Promise<PullRequestRead> {
  const { store, id, repo, now } = options;
  const remote = remoteName(repo);
  const pullRequest = nowOf(held);
  const before = partsOf(store, remote)[id];
  const isSame = before?.isOpen === pullRequest.isOpen;
  const place = isSame && !(isAnew && before?.place?.isOver === true) ? before?.place : undefined;
  const kept: PartsKept = { ...pullRequest, ...(before?.size === undefined ? {} : { size: before.size }), ...(before?.unread === undefined ? {} : { unread: before.unread }), ...(place === undefined ? {} : { place }) };
  const isChanged = before === undefined || !isUnchanged(before, pullRequest);
  const retry = isChanged ? undefined : before.retry;
  const reads = new PullRequestReads(options, held, firstReadAt, baseBranch, kept, isChanged);
  const read = await reads.read();
  if (read.isDone) reads.finish();
  else if (read.failure !== null && read.commits === 0 && !read.isWaiting && !endsAsking(read.failure) && !reads.isQueryUnknown) reads.keep({ since: retry?.since ?? now.toISOString(), last: now.toISOString() });
  else if (read.commits > 0 || read.isWaiting || read.failure === null) reads.keep();
  return read;
}

const nowOf = (held: MirroredRow): PullRequestNow => ({
  head: textOf(held.head_commit),
  isOpen: held.state === "open",
  changedAt: textOf(held.remote_updated_at),
  checks: textOf(held.checks),
});
const textOf = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));

/** One poll's asks for one pull request. */
class PullRequestReads {
  isQueryUnknown = false;
  private readonly remote: string;
  private readonly asks: ReadOptions;
  private readonly size: RequestSize;
  private readonly unread: Map<string, Retry & { id: string }>;
  /** The remote ids of the failures found, null when all the pull request holds are its own. */
  private readonly own: Set<string> | null;
  private place: PlaceInRead | null;
  private asked = 0;
  private commits = 0;
  private answered = false;
  /** Why a commit could not be read even alone in this poll, the first one. */
  private givenUp: Refusal | null = null;
  private readonly refusedNow = new Set<string>();
  private readonly readNow = new Set<string>();

  constructor(private readonly options: ReadOptions & { store: Store; now: Date }, private readonly held: MirroredRow, private readonly firstReadAt: string | null, baseBranch: string | null, private readonly before: PartsKept, isChanged: boolean) {
    const { store, repo, ask, now } = options;
    this.remote = remoteName(repo);
    const { onLacked, without: lacked } = lackedFieldsOf(store, this.remote);
    const without = new Set(lacked);
    const own = ownChecksOf(held, this.remote, baseBranch, without);
    this.asks = {
      ...options,
      ...own,
      without,
      onLacked: (fields) => {
        for (const field of fields) without.add(field);
        onLacked(fields);
      },
      ask: (request) => {
        this.asked += 1;
        return ask(request);
      },
    };
    this.size = new RequestSize(COMMITS_PAGE, before.size, now, before.place?.trial);
    this.unread = new Map(Object.entries(before.unread ?? {}));
    this.own = own.isOwnSuite === undefined ? null : new Set(before.place?.own);
    this.place = null;
    if (before.place === undefined) return;
    this.place = new PlaceInRead(before.place, this.unended(), [...this.unread.keys()]);
    if (isChanged) this.place.lookAgain();
  }

  async read(): Promise<PullRequestRead> {
    const { commitCount } = this.options;
    const fits = this.size.worked === null || (commitCount !== undefined && commitCount <= this.size.worked.commits);
    if (this.place === null && fits && this.unread.size === 0) {
      const read = await this.readAtOnce();
      if (read !== null) return read;
    }
    this.place ??= new PlaceInRead(undefined, [], []);
    return this.readParts(this.place);
  }

  /** The first request, for as many commits as one may hold, and the one for the passes when it brought them all. Null when the read is to go on in parts. */
  private async readAtOnce(): Promise<PullRequestRead | null> {
    const read = await readFailedChecks({ ...this.asks, isOnePage: true });
    this.record(read);
    this.answered = read.answered || read.refused === "part";
    if (read.failure !== null) return this.canAskLess(read, firstPageOf(this.options.commitCount)) ? null : this.ended(read.failure);
    if (read.older !== null) {
      this.place = new PlaceInRead(undefined, [], []);
      this.commits = read.commits.length;
      // This request does not ask for the commit's overall result, which alone says that a check runs on a server that gives no suite's status.
      const head = read.seen.get(this.before.head ?? "");
      if (head !== undefined && isPendingResult(this.before.checks)) head.isRunning = true;
      this.advance(this.place, read.commits, read.older, read);
      return null;
    }
    this.commits = read.commits.length;
    // One the remote no longer has gives no commit, and says nothing about how its failures ended.
    const unended = read.commits.length === 0 ? [] : this.unended();
    if (unended.length === 0) return this.done();
    const isOpen = this.options.store.mirror.rowOf("pull_request", this.held.id)?.state === "open";
    const passes = await readPasses({ ...this.asks, commitCount: read.commits.length }, [...new Set(unended.map((check) => check.name))]);
    if (passes.failure !== null) {
      this.answered = passes.answered || passes.refused === "part";
      this.commits = 0;
      return this.canAskLess(passes, read.commits.length) ? null : this.ended(passes.failure);
    }
    this.options.store.transaction(() => {
      for (const check of unended) this.settle(check.id, passesAround(check, passes.found, passes.commits), isOpen);
    });
    return this.done();
  }

  /** Lists the commits still to read and reads their checks by the commits' ids, as many a request as the remote answers, then again those on which a check still ran at an earlier poll, and last those that could not be read before. */
  private async readParts(place: PlaceInRead): Promise<PullRequestRead> {
    for (let { gap } = place; gap !== null; { gap } = place) {
      if (this.asked >= PULL_REQUEST_REQUESTS_MAX) return this.stopped();
      const page = await listCommits(this.asks, gap.before);
      this.answered ||= page.answered || page.refused === "part";
      if (page.failure !== null) {
        this.isQueryUnknown = page.refused === "query";
        return this.ended(page.failure);
      }
      // One the remote no longer has says nothing about how its failures ended.
      if (page.isGone) return this.done();
      const until = page.commits.findIndex(({ oid }) => oid === gap.until);
      const left = page.commits.slice(until + 1);
      while (left.length > 0) {
        const { wanted, count } = this.batchOf(left);
        if (wanted.length > 0 && this.asked >= PULL_REQUEST_REQUESTS_MAX) return this.stopped();
        const read = wanted.length === 0 ? NOTHING_READ : await this.readCommits(wanted);
        if (read === "less") continue;
        if ("cannot" in read) return this.ended(read);
        const taken = left.splice(-count);
        this.advance(place, taken.map(({ oid }) => oid), taken[0]!.cursor, read);
        // A remote that gave none of the commits yet may give no other either.
        if (this.commits === 0 && this.givenUp !== null) return this.stopped();
      }
      if (until !== -1 || !page.hasOlder) {
        place.close(until !== -1);
        this.keep();
      } else if (page.commits.length === 0) return this.ended({ cannot: "failed", why: "the remote's list of commits goes on, but held none", waitUntil: null });
    }
    this.size.endTrial();
    const running = place.runningToRead.filter(({ oid }) => !this.readNow.has(oid));
    while (running.length > 0) {
      if (this.asked >= PULL_REQUEST_REQUESTS_MAX) return this.stopped();
      const batch = running.slice(0, this.size.current);
      const read = await this.readCommits(batch);
      if (read === "less") continue;
      if ("cannot" in read) return this.ended(read);
      running.splice(0, batch.length);
      place.takeLate(batch.map(({ oid }) => oid), successesOf(read.passed));
      place.readAgain(batch, runningOf(read));
      this.keep();
    }
    for (const oid of this.unread.keys()) if (!place.holds(oid)) this.unread.delete(oid);
    for (const [oid, { id, ...retry }] of [...this.unread]) {
      if (this.refusedNow.has(oid) || !isRetryDue(retry, this.options.now)) continue;
      if (this.asked >= PULL_REQUEST_REQUESTS_MAX) return this.stopped();
      const read = await this.readCommits([{ id, oid }]);
      if (read === "less") continue;
      if ("cannot" in read) return this.ended(read);
      place.takeLate([oid], successesOf(read.passed));
      place.noteRunning(runningOf(read));
      this.keep();
    }
    place.end(this.unread.size > 0);
    this.keep();
    return this.unread.size === 0 ? this.done() : { ...this.stopped(), isWaiting: true };
  }

  /** The newest of these commits that one request may ask for; those known as not to be read are passed over, and counted in `count`. */
  private batchOf(commits: readonly ListedCommit[]): { wanted: ListedCommit[]; count: number } {
    const wanted: ListedCommit[] = [];
    let count = 0;
    for (const commit of commits.toReversed()) {
      const isWanted = !this.unread.has(commit.oid);
      if (isWanted && wanted.length === this.size.current) break;
      if (isWanted) wanted.push(commit);
      count += 1;
    }
    return { wanted, count };
  }

  /** Reads these commits into the record: what was found, "less" when fewer are to be asked for, or why nothing more is to be asked. One refused alone is noted as such and gives nothing. */
  private async readCommits(commits: readonly Pick<ListedCommit, "id" | "oid">[]): Promise<CommitsRead | "less" | Refusal> {
    const read = await readFinished(this.asks, commitsWanted({ ids: commits.map(({ id }) => id) }, this.options.repo));
    this.record(read);
    this.answered ||= read.answered || read.refused === "part";
    if (read.failure === null) {
      this.size.took(commits.length);
      this.commits += commits.length;
      for (const { oid } of commits) {
        this.unread.delete(oid);
        this.readNow.add(oid);
      }
      return read;
    }
    if (this.canAskLess(read, commits.length)) return "less";
    if (endsAsking(read.failure) || this.isQueryUnknown) return read.failure;
    const { id, oid } = commits[0]!;
    const now = this.options.now.toISOString();
    this.unread.set(oid, { id, since: this.unread.get(oid)?.since ?? now, last: now });
    this.refusedNow.add(oid);
    this.givenUp ??= { ...read.failure, why: `commit ${oid.slice(0, 12)}: ${read.failure.why}` };
    this.size.restore();
    return NOTHING_READ;
  }

  /** Whether a failed request for this many commits is to be made for fewer, which is then set. */
  private canAskLess({ failure, refused }: Pick<FailedChecksRead, "failure" | "refused">, asked: number): boolean {
    this.isQueryUnknown = refused === "query";
    if (failure === null || endsAsking(failure) || this.isQueryUnknown || asked <= 1) return false;
    this.size.halve(asked);
    return true;
  }

  private advance(place: PlaceInRead, commits: readonly string[], before: string | null, read: CommitsRead): void {
    place.take(commits, before, successesOf(read.passed));
    place.noteRunning(runningOf(read));
    for (const oid of commits) this.readNow.add(oid);
    this.keep();
  }

  /** Records the failures found, and the passes when the pull request is linked to local work. */
  private record({ found, passed }: FailedChecksRead): void {
    const { store } = this.options;
    const { firstReadAt } = this;
    const isPast = (check: NewFailedCheck): boolean => firstReadAt !== null && check.endedAt !== null && Date.parse(check.endedAt) < Date.parse(firstReadAt);
    if (found.length > 0) store.recordFailedChecks(syncerActor(null), this.held.id, found.map((check) => (isPast(check) ? { ...check, past: true } : check)));
    if (passed.length > 0) store.passedChecks.recordPassedChecks(syncerActor(null), this.held.id, passed);
    for (const { remoteId } of found) this.own?.add(remoteId);
  }

  /** The failures with no ending. One of the base branch that this pull request holds from before stays as it is. */
  private unended() {
    return this.options.store.failedChecks.unendedFailedChecks(this.held.id).filter(({ remoteId }) => this.own === null || this.own.has(remoteId));
  }

  private settle(id: string, around: ReturnType<typeof passesAround>, isOpen: boolean): void {
    this.options.store.failedChecks.recordPasses(syncerActor(null), id, { ...around, noPass: !isOpen && around.nextPass === null });
  }

  /** Records how the failures ended that the commits read so far decide, and keeps where the read came to. */
  keep(retry?: Retry): void {
    const { store, id } = this.options;
    // After a poll that gave no commit, the next one begins again with the first request.
    const place = this.place?.hasBegun === true || retry === undefined ? this.place : null;
    store.transaction(() => {
      const missing = new Set(this.unread.keys());
      for (const check of this.unended()) {
        const around = place?.passesOf(check, missing) ?? null;
        // Once an ended pull request's failure is recorded as never passed, no later pass is looked for.
        const isTooSoon = !this.before.isOpen && around?.nextPass === null && place?.isAnyRunning === true;
        if (around !== null && !isTooSoon) this.settle(check.id, around, this.before.isOpen);
      }
      const unended = this.unended();
      keepParts(store, this.remote, id, {
        ...this.pullRequest,
        ...(this.size.worked === null ? {} : { size: this.size.worked }),
        ...(retry === undefined ? {} : { retry }),
        ...(missing.size === 0 ? {} : { unread: Object.fromEntries(this.unread) }),
        ...(place === null
          ? {}
          : {
              place: {
                ...place.kept(unended, [...missing]),
                ...(this.own === null ? {} : { own: unended.map(({ remoteId }) => remoteId) }),
                ...(this.size.trial === null ? {} : { trial: this.size.trial }),
              },
            }),
      });
    });
  }

  /** Drops what was kept of the read; the size that worked stays for the next one of an open pull request. */
  finish(): void {
    this.size.endTrial();
    keepParts(this.options.store, this.remote, this.options.id, this.before.isOpen && this.size.worked !== null ? { ...this.pullRequest, size: this.size.worked } : null);
  }

  private get pullRequest(): PullRequestNow {
    const { head, isOpen, changedAt, checks } = this.before;
    return { head, isOpen, changedAt, checks };
  }

  private done = (): PullRequestRead => ({ isDone: true, isWaiting: false, failure: null, answered: this.answered, commits: this.commits });
  private stopped = (): PullRequestRead => ({ ...this.done(), isDone: false, failure: this.givenUp });
  private ended = (failure: Refusal | null): PullRequestRead => ({ ...this.stopped(), failure });
}

/** What a read of some commits gave, but for the failures, which are in the record. */
type CommitsRead = Pick<FailedChecksRead, "passed" | "seen">;
const NOTHING_READ: CommitsRead = { passed: [], seen: new Map() };
const runningOf = ({ seen }: CommitsRead): CommitId[] => [...seen].flatMap(([oid, { id, isRunning }]) => (isRunning ? [{ id, oid }] : []));
const successesOf = (passed: readonly NewPassedCheck[]): NamedPass[] => passed.filter(({ conclusion }) => conclusion === "success").map(({ name, headCommit, endedAt }) => ({ name, commit: headCommit, at: endedAt }));

/**
 * Asks for the failed checks of the pull requests wanted, one at a time, and records them. All are kept as
 * still to ask before the first ask and each is taken off once read to its end, so a run given up loses
 * none. One that failed goes behind the others. Then come the open ones read again and last the past, within
 * the same limit, with a few places kept for each. A failure with no answer at all, as with no network, a
 * wait, or a server that does not know the query, ends the asking, so it costs one request a poll; the next
 * poll then asks the other rows first. One that answered in part ends only its own. While the remote's wait
 * on any row of it lasts, nothing is asked. A failed ask is kept on its row and never thrown. One the remote refuses for
 * itself is asked for again after waits that grow, and then after the others.
 */
export async function askFailedChecks(options: AskFailedChecksOptions): Promise<void> {
  const { store, repo, clock, details } = options;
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
  const parts = partsOf(store, remote);
  const isAsked = (id: string, isAnew: boolean): boolean => {
    const held = parts[id] === undefined ? null : store.mirror.findMirrored("pull_request", id);
    return held === null || !isHeldBack(parts[id], nowOf(held), isAnew, now);
  };
  const dueNow = due.filter((id) => isAsked(id, false));
  let again: string[] = [];
  let past: string[] = [];
  if (options.poll) {
    // One whose head commit has no check at all, as in a repo with no CI, has nothing new to read.
    again = (options.again ?? []).filter((id) => !dueNow.includes(id) && details?.get(id)?.checks !== null);
    if (again.length > 0) keep(OPEN_FAILED_CHECKS_ROW, () => again);
    else if (rowOf(OPEN_FAILED_CHECKS_ROW) !== undefined) keep(OPEN_FAILED_CHECKS_ROW, () => [], { lastError: null, since: null });
    past = (listedAt !== null ? pendingOn(PAST_FAILED_CHECKS_ROW) : store.mirror.pullRequestsTmbOpened(remote)).filter((id) => !due.includes(id) && !again.includes(id));
    // One that is asked for anyway is no longer the past's to ask.
    if (listedAt === null || past.length < pendingOn(PAST_FAILED_CHECKS_ROW).length) keep(PAST_FAILED_CHECKS_ROW, () => past, listedAt === null ? { fullPassAt: now.toISOString() } : {});
    dropPartsBut(store, remote, new Set([...due, ...again, ...past]), now);
  }
  if (waitLasts(rows, now)) return;

  const errors = new Map<string, string>();
  let commitsAgain = 0;
  let isAnyRead = false;
  const turn = placesOf({ due: dueNow, again: again.filter((id) => isAsked(id, true)), past: past.filter((id) => isAsked(id, false)) }, (list) => rowOf(list)?.since ?? "");
  // One whose last read gave nothing comes after all the others, whatever its row.
  const failedBefore = turn.filter(({ id }) => parts[id]?.retry !== undefined);
  for (const { id, list } of [...turn.filter((each) => !failedBefore.includes(each)), ...failedBefore]) {
    if (list === OPEN_FAILED_CHECKS_ROW && commitsAgain >= FAILED_CHECKS_AGAIN_COMMITS_MAX) continue;
    const held = store.mirror.findMirrored("pull_request", id);
    if (held === null) {
      keep(list, (pending) => pending.filter((each) => each !== id));
      continue;
    }
    const read = await readInto({ store, repo, ask: options.ask, id, now: clock(), commitCount: details?.get(id)?.commitCount }, held, firstReadAt, options.baseBranch ?? null, list === OPEN_FAILED_CHECKS_ROW);
    if (list === OPEN_FAILED_CHECKS_ROW) commitsAgain += read.commits;
    isAnyRead ||= read.failure === null;
    const { failure } = read;
    if (failure !== null && !errors.has(list)) errors.set(list, `${failure.cannot}: the failed checks: ${failure.why}${endsAsking(failure) ? "" : ` (${String(held.url)})`}`.slice(0, 1000));
    const waitUntil = failure?.waitUntil ?? null;
    const lastError = errors.get(list) ?? null;
    // Only commits that could not be read are left of it: those wait on the row of the changed ones, and hold back no other read of it.
    if (read.isWaiting && list !== FAILED_CHECKS_ROW) keep(FAILED_CHECKS_ROW, (pending) => [...pending, id]);
    keep(list, (pending) => [...pending.filter((each) => each !== id), ...(read.isDone || (read.isWaiting && list !== FAILED_CHECKS_ROW) ? [] : [id])], { waitUntil, lastError, since: lastError === null ? null : now.toISOString() });
    if (failure !== null && (!read.answered || waitUntil !== null)) return;
  }
  // What is left on a row is not due yet, and others are read well.
  for (const { list, lastError } of rows) {
    if (isAnyRead && lastError !== null && [FAILED_CHECKS_ROW, OPEN_FAILED_CHECKS_ROW, PAST_FAILED_CHECKS_ROW].includes(list) && !turn.some((each) => each.list === list)) keep(list, (pending) => pending, { lastError: null, since: null });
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
