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
import { type CheckFieldName, type ChecksQuery, checksQuery, COMMIT_CHECKS_BATCH, commitChecksQuery, COMMITS_PAGE, GRAPHQL_PATH, isPendingResult, isPullRequestSuite, isStatusRunning, isSuiteRunning, lackedCheckFields, moreRunsQuery, moreSuitesQuery, type NamedPass, PASS_NAMES_MAX, type Repo, remoteName, runAliases, runAsFailedCheck, runAsPass, runAsPassedCheck, statusAsFailedCheck, statusAsPass, statusAsPassedCheck, type SuiteSource, suiteSource } from "./github.ts";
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
  /** Which suites are read, all when left out. */
  isOwnSuite?: (source: SuiteSource) => boolean;
  /** Whether the commit statuses are left out. */
  skipsStatuses?: boolean;
};

type FinishedCheck = { failed: NewFailedCheck | null; passed: NewPassedCheck | null };

const finishedRun = (run: Json | null, commit: string, source: SuiteSource): FinishedCheck => ({ failed: runAsFailedCheck(run, commit, source), passed: runAsPassedCheck(run, commit, source) });
const finishedStatus = (status: Json | null, commit: string): FinishedCheck => ({ failed: statusAsFailedCheck(status, commit), passed: statusAsPassedCheck(status, commit) });

/** Reads every failed and passed attempt on every commit of one pull request, by its remote id, in one read. Never throws. */
export async function readFailedChecks(options: ReadOptions): Promise<FailedChecksRead> {
  const { found, ...read } = await readChecks<FinishedCheck>(options, pullRequestCommits(options, null), null, finishedRun, finishedStatus);
  return { ...read, found: found.flatMap(({ failed }) => failed ?? []), passed: found.flatMap(({ passed }) => passed ?? []) };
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

/** Some commits by their node ids, at most COMMIT_CHECKS_BATCH, or one by its id in git. */
export type CommitsWanted = { ids: readonly string[] } | { oid: string };
/** What a read of some commits gave, by commit; one the remote no longer has is left out. All or nothing: `failure` says why there is nothing. */
export type CommitChecksRead = { commits: Map<string, CommitChecks>; failure: Refusal | null; answered: boolean };

/** Reads the finished checks of some commits, whether or not a pull request holds them, as a pull request's are read. Never throws. */
export async function readCommitChecks(options: Omit<ReadOptions, "id" | "commitCount"> & { of: CommitsWanted }): Promise<CommitChecksRead> {
  const { of, repo } = options;
  const states = new Map<string, string | null>();
  const running = new Set<string>();
  const source: CommitSource = {
    query: (without) => ({ query: commitChecksQuery("ids" in of ? "ids" : "oid", without), variables: {} }),
    variables: () => ("ids" in of ? { commits: of.ids } : { owner: repo.owner, repo: repo.name, oid: of.oid }),
    pageIn: (data) => {
      const commits = "ids" in of ? data.nodes : data.repository === undefined || data.repository === null ? null : [data.repository.object ?? null];
      if (!Array.isArray(commits)) return null;
      for (const commit of commits) if (typeof commit?.oid === "string") states.set(commit.oid, typeof commit.statusCheckRollup?.state === "string" ? commit.statusCheckRollup.state.toLowerCase() : null);
      return { commits, before: null };
    },
    seeSuite: (suite, commit) => {
      if (isSuiteRunning(suite)) running.add(commit);
    },
  };
  const ofStatus = (status: Json | null, commit: string): FinishedCheck => {
    if (isStatusRunning(status)) running.add(commit);
    return finishedStatus(status, commit);
  };
  const { found, failure, answered } = await readChecks<FinishedCheck>(options, source, null, finishedRun, ofStatus);
  if (failure !== null) return { commits: new Map(), failure, answered };
  const commits = new Map<string, CommitChecks>([...states].map(([commit, checks]) => [commit, { failed: [], passes: [], checks, isRunning: running.has(commit) || isPendingResult(checks) }]));
  for (const { failed, passed } of found) {
    if (failed !== null) commits.get(failed.headCommit)!.failed.push(failed);
    if (passed !== null && passed.conclusion === "success") commits.get(passed.headCommit)!.passes.push({ name: passed.name, workflow: passed.workflow, commit: passed.headCommit, at: passed.endedAt });
  }
  return { commits, failure: null, answered };
}

/** Reads every passed attempt of the checks with these names on every commit of one pull request. Never throws. */
export async function readPasses(options: ReadOptions, names: readonly string[]): Promise<ChecksRead<NamedPass>> {
  const wanted = new Set(names);
  const all: ChecksRead<NamedPass> = { found: [], commits: [], failure: null, answered: false };
  for (let at = 0; at < names.length; at += PASS_NAMES_MAX) {
    const read = await readChecks(options, pullRequestCommits(options, names.slice(at, at + PASS_NAMES_MAX)), names.slice(at, at + PASS_NAMES_MAX), runAsPass, at === 0 ? statusAsPass : () => null);
    all.found.push(...read.found.filter((pass) => wanted.has(pass.name)));
    if (at === 0) all.commits = read.commits;
    all.answered ||= read.answered;
    // With no answer to this query, nothing more is asked, also when an earlier one was answered.
    if (read.failure !== null) return { ...all, answered: read.answered, failure: read.failure };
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

/** The commits of one pull request, the newest page first. */
function pullRequestCommits({ id, commitCount }: ReadOptions, names: readonly string[] | null): CommitSource {
  const last = Math.min(COMMITS_PAGE, Math.max(1, commitCount ?? COMMITS_PAGE));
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
  options: Omit<ReadOptions, "id" | "commitCount">,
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
  do {
    const { node, gone } = await partOf(source.query, source.variables(before), source.pageIn);
    // A pull request the remote no longer has is answered with nothing.
    if (gone && node === null) return { found, commits, failure, answered: true };
    if (node === null) return { found, commits, failure, answered };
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
  } while (before !== null);

  for (const commit of longCommits) {
    let after: string | null = commit.after;
    while (after !== null) {
      const { node } = await partOf((lacking) => moreSuitesQuery(names, lacking), { id: commit.id, after }, nodeIn);
      if (node === null) return { found, commits, failure: failure ?? failed(`commit ${commit.oid} is gone`), answered };
      takeSuites(node.checkSuites, commit.oid);
      after = next(node.checkSuites?.pageInfo?.hasNextPage, node.checkSuites?.pageInfo?.endCursor, after);
    }
  }
  for (const suite of longSuites) {
    let after: string | null = suite.after;
    while (after !== null) {
      const { node } = await partOf((lacking) => moreRunsQuery(suite.list.names, lacking), { id: suite.id, after }, nodeIn);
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

/** Reads one pull request's failures, and its passes when it is linked to local work, into the record, then the passes of the failures whose ending is not known yet. */
async function readInto(store: Store, options: ReadOptions, firstReadAt: string | null, baseBranch: string | null): Promise<Omit<FailedChecksRead, "found" | "passed">> {
  const remote = remoteName(options.repo);
  const lacked = lackedFieldsOf(store, remote);
  const own = ownChecksOf(store.mirror.findMirrored("pull_request", options.id), remote, baseBranch, lacked.without);
  const { found, passed, ...read } = await readFailedChecks({ ...options, ...lacked, ...own });
  const held = store.mirror.findMirrored("pull_request", options.id);
  if (held === null) return read;
  const isPast = (check: NewFailedCheck): boolean => firstReadAt !== null && check.endedAt !== null && Date.parse(check.endedAt) < Date.parse(firstReadAt);
  if (found.length > 0) store.recordFailedChecks(syncerActor(null), held.id, found.map((check) => (isPast(check) ? { ...check, past: true } : check)));
  if (passed.length > 0) store.passedChecks.recordPassedChecks(syncerActor(null), held.id, passed);
  // One the remote no longer has gives no commit, and says nothing about how its failures ended.
  if (read.failure !== null || read.commits.length === 0) return read;
  // A failure of the base branch that this pull request holds from before stays as it is.
  const unended = store.failedChecks.unendedFailedChecks(held.id).filter((check) => own.isOwnSuite === undefined || found.some(({ remoteId }) => remoteId === check.remoteId));
  if (unended.length === 0) return read;
  const passes = await readPasses({ ...options, ...lackedFieldsOf(store, remote), ...own, commitCount: read.commits.length }, [...new Set(unended.map((check) => check.name))]);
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
  if (waitLasts(rows, now)) return;

  const firstFailures = new Map<string, Refusal>();
  let commitsAgain = 0;
  for (const { id, list } of placesOf({ due, again, past }, (list) => rowOf(list)?.since ?? "")) {
    if (list === OPEN_FAILED_CHECKS_ROW && commitsAgain >= FAILED_CHECKS_AGAIN_COMMITS_MAX) continue;
    const read = await readInto(store, { repo, ask, id, now: clock(), commitCount: details?.get(id)?.commitCount }, firstReadAt, options.baseBranch ?? null);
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
