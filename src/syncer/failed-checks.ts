// The failed checks of the pull requests tmb opened (trustmybot/tmb#864): asked for after the batched
// ask, in queries of their own, so a refusal never costs that ask, and recorded as rows only added. What
// was read is kept even when the rest of an ask fails, and a pull request not read to its end is asked
// for again at a later poll.
import { emptySyncRow, type NewFailedCheck, type Store, type SyncRow } from "../engine/index.ts";
import { syncerActor } from "./fold.ts";
import { FAILED_CHECKS_QUERY, GRAPHQL_PATH, MORE_RUNS_QUERY, MORE_SUITES_QUERY, type Repo, remoteName, runAsFailedCheck, statusAsFailedCheck } from "./github.ts";
import { graphqlBody, type Refusal, refusalOf } from "./reader.ts";
import type { Ask } from "./transport.ts";

/**
 * The sync_state row of the ask for failed checks: not a list, but where its last error and wait are
 * kept, with the remote ids of the pull requests still to ask in `resume`.
 */
export const FAILED_CHECKS_ROW = "failed_checks";
/** The most pull requests one poll asks about; the rest wait for the next. */
export const FAILED_CHECKS_ASKS_MAX = 10;

type Json = Record<string, any>;

/** What one pull request's ask found. `failure` is null once it was read to its end; `answered` says the remote gave the pull request at all. */
export type FailedChecksRead = { found: NewFailedCheck[]; failure: Refusal | null; answered: boolean };

/** Reads every failed attempt on every commit of one pull request, by its remote id. Never throws. */
export async function readFailedChecks(options: { repo: Repo; ask: Ask; id: string; now?: Date }): Promise<FailedChecksRead> {
  const { repo, ask } = options;
  const now = options.now ?? new Date();
  const found: NewFailedCheck[] = [];
  let failure: Refusal | null = null;
  const failed = (why: string): Refusal => ({ cannot: "failed", why, waitUntil: null });

  /** The node a query asks for, null when none came; what went wrong is kept in `failure`, the first of each read, a wait before all. */
  const nodeOf = async (query: string, variables: Record<string, unknown>): Promise<{ node: Json | null; gone: boolean }> => {
    const fail = (refusal: Refusal): void => {
      if (failure === null || refusal.waitUntil !== null) failure = refusal;
    };
    try {
      const answer = await ask({ host: repo.host, path: GRAPHQL_PATH, graphql: { query, variables } });
      const refusal = refusalOf(answer, repo, now);
      if (refusal !== null || !answer.sent) {
        if (refusal !== null) fail(refusal);
        return { node: null, gone: false };
      }
      const { body, errors, said, limited } = graphqlBody(answer, now);
      const node = (body?.data?.node ?? null) as Json | null;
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
  const add = (check: NewFailedCheck | null): void => {
    if (check !== null) found.push(check);
  };

  const longCommits: { id: string; oid: string; after: string }[] = [];
  const longSuites: { id: string; oid: string; after: string }[] = [];
  const takeRuns = (runs: Json | null | undefined, oid: string): void => {
    for (const run of runs?.nodes ?? []) add(runAsFailedCheck(run, oid));
  };
  const takeSuites = (suites: Json | null | undefined, oid: string): void => {
    for (const suite of suites?.nodes ?? []) {
      takeRuns(suite?.checkRuns, oid);
      const after = next(suite?.checkRuns?.pageInfo?.hasNextPage, suite?.checkRuns?.pageInfo?.endCursor, null);
      if (after !== null) longSuites.push({ id: String(suite.id), oid, after });
    }
  };

  let answered = false;
  let before: string | null = null;
  do {
    const { node, gone } = await nodeOf(FAILED_CHECKS_QUERY, { id: options.id, before });
    // A pull request the remote no longer has is answered with nothing.
    if (gone) return { found, failure, answered: true };
    if (node === null) return { found, failure, answered };
    answered = true;
    for (const entry of node.commits?.nodes ?? []) {
      const commit = entry?.commit as Json | null | undefined;
      if (typeof commit?.oid !== "string") continue;
      for (const status of commit.status?.contexts ?? []) add(statusAsFailedCheck(status, commit.oid));
      takeSuites(commit.checkSuites, commit.oid);
      const after = next(commit.checkSuites?.pageInfo?.hasNextPage, commit.checkSuites?.pageInfo?.endCursor, null);
      if (after !== null) longCommits.push({ id: String(commit.id), oid: commit.oid, after });
    }
    if (!Array.isArray(node.commits?.nodes)) failure ??= failed("the remote's answer held no commits");
    before = next(node.commits?.pageInfo?.hasPreviousPage, node.commits?.pageInfo?.startCursor, before);
  } while (before !== null);

  for (const commit of longCommits) {
    let after: string | null = commit.after;
    while (after !== null) {
      const { node } = await nodeOf(MORE_SUITES_QUERY, { id: commit.id, after });
      if (node === null) return { found, failure: failure ?? failed(`commit ${commit.oid} is gone`), answered };
      takeSuites(node.checkSuites, commit.oid);
      after = next(node.checkSuites?.pageInfo?.hasNextPage, node.checkSuites?.pageInfo?.endCursor, after);
    }
  }
  for (const suite of longSuites) {
    let after: string | null = suite.after;
    while (after !== null) {
      const { node } = await nodeOf(MORE_RUNS_QUERY, { id: suite.id, after });
      if (node === null) return { found, failure: failure ?? failed(`a check suite of commit ${suite.oid} is gone`), answered };
      takeRuns(node.checkRuns, suite.oid);
      after = next(node.checkRuns?.pageInfo?.hasNextPage, node.checkRuns?.pageInfo?.endCursor, after);
    }
  }
  return { found, failure, answered };
}

/** The pull requests still to ask, from the row; none when it is missing or unreadable. */
function pendingOf(row: SyncRow | undefined): string[] {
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
  /** The remote ids of the pull requests whose details were asked for; one tmb did not open is left out. */
  wanted: readonly string[];
  /** Whether to ask again for what earlier asks left, as a poll does and a listener's event does not. */
  retryMissed: boolean;
  clock: () => Date;
};

/**
 * Asks for the failed checks of the pull requests wanted that tmb opened, one at a time, and records
 * them. All are kept as still to ask before the first ask and each is taken off once read to its end, so
 * a run given up loses none. One that failed goes behind the others. A failure with no answer at all,
 * as with no network, a wait, or a server that does not know the query, ends the asking, so it costs one
 * request a poll; one that answered in part ends only its own. While the remote's wait on any row of it
 * lasts, nothing is asked. A failed ask is kept on the row and never thrown.
 */
export async function askFailedChecks(options: AskFailedChecksOptions): Promise<void> {
  const { store, repo, ask, clock } = options;
  const remote = remoteName(repo);
  const rows = store.mirror.syncRows(remote);
  const rowNow = (): SyncRow | undefined => store.mirror.syncRows(remote).find((row) => row.list === FAILED_CHECKS_ROW);
  const keep = (pending: (held: string[]) => string[], changes: Partial<SyncRow> = {}): void =>
    store.transaction(() => {
      const row = rowNow();
      const ids = [...new Set(pending(pendingOf(row)))];
      store.mirror.putSyncRow({ ...(row ?? emptySyncRow(remote, FAILED_CHECKS_ROW)), ...changes, resume: ids.length === 0 ? null : JSON.stringify(ids) });
    });

  const ours = options.wanted.filter((remoteId) => {
    const held = store.mirror.findMirrored("pull_request", remoteId);
    return held !== null && (held.feature_id !== null || held.task_id !== null);
  });
  const asking = [...new Set([...ours, ...(options.retryMissed ? pendingOf(rows.find((row) => row.list === FAILED_CHECKS_ROW)) : [])])];
  if (asking.length === 0) return;
  keep((held) => [...asking, ...held]);
  const now = clock().getTime();
  if (rows.some((row) => row.waitUntil !== null && Date.parse(row.waitUntil) > now)) return;

  let firstFailure: Refusal | null = null;
  for (const id of asking.slice(0, FAILED_CHECKS_ASKS_MAX)) {
    const read = await readFailedChecks({ repo, ask, id, now: clock() });
    const held = store.mirror.findMirrored("pull_request", id);
    if (held !== null && read.found.length > 0) store.recordFailedChecks(syncerActor(null), held.id, read.found);
    firstFailure ??= read.failure;
    const waitUntil = read.failure?.waitUntil ?? null;
    const lastError = firstFailure === null ? null : `${firstFailure.cannot}: the failed checks: ${firstFailure.why}`.slice(0, 1000);
    keep((pending) => [...pending.filter((each) => each !== id), ...(read.failure === null ? [] : [id])], { waitUntil, lastError });
    if (read.failure !== null && (!read.answered || waitUntil !== null)) return;
  }
}
