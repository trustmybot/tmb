// What failed inside a failed check (trustmybot/tmb#897): the names of the failed tests, from a GitHub Actions
// job's log, or a code scan's alert titles, from the check run's annotations. Asked for after the failed checks,
// one at a time, each kept as soon as it is read. A failure that gives no answer stays unread and goes behind the
// others, so it costs them nothing. A log is read and let go, never stored.
import type { FailedCheck, Store } from "../engine/index.ts";
import { keepPending, pendingOf } from "./failed-checks.ts";
import { syncerActor } from "./fold.ts";
import { ANNOTATIONS_QUERY, GRAPHQL_PATH, jobLogPath, type Repo, remoteName } from "./github.ts";
import { graphqlBody, type Refusal, refusalOf } from "./reader.ts";
import { type Answer, type Ask, lacksLogFlag } from "./transport.ts";

/** The sync_state row of this ask: its last error and wait, with the record ids of the failed checks asked for and not read in `resume`, the longest ago first. */
export const FAILURES_ROW = "failed_check_failures";
/** The most failed checks one poll asks about. */
export const FAILURES_ASKS_MAX = 10;
/** The most names one failed check keeps, the first in its log, and the most characters of each. */
export const FAILURE_NAMES_MAX = 100;
export const FAILURE_NAME_CHARS_MAX = 300;

/** How long after its check ended a log that is not found may still come. */
const LOG_LATE_MS = 60 * 60_000;

const LOG_TIME = /^\uFEFF?\d{4}-\d{2}-\d{2}T[\d:.]+Z /;
const COLOUR_CODES = /\u001B\[[0-9;:?]*[ -/]*[@-~]/g;
/** Bun's line for a failed test; its time is no part of the name. */
const BUN_FAILED = /^\(fail\) (.+?)(?: \[[\d.]+ ?[a-zµ]+\])?$/;
/** Rust's line for a failed test. */
const RUST_FAILED = /^test (.+) \.\.\. FAILED$/;
/** What Bun prints for a failure outside any test, such as a hook at the top of a file: it names nothing. */
const BUN_UNNAMED = "(unnamed)";

/** The names as the record keeps them: on one line, cut to length, each once, in their order. */
function namesKept(names: readonly string[]): string[] {
  const kept = names.map((name) => Array.from(name.replace(/[\s\p{Cc}]+/gu, " ").trim()).slice(0, FAILURE_NAME_CHARS_MAX).join(""));
  return [...new Set(kept.filter((name) => name !== ""))].slice(0, FAILURE_NAMES_MAX);
}

/** The names of the failed tests a job's log gives, in Bun's or Rust's words; empty when it gives none. */
export function failedTestsIn(log: string): string[] {
  const names: string[] = [];
  for (const raw of log.split("\n")) {
    const line = raw.replace(LOG_TIME, "").replace(COLOUR_CODES, "").trimEnd();
    const name = (BUN_FAILED.exec(line) ?? RUST_FAILED.exec(line))?.[1];
    if (name !== undefined && name !== BUN_UNNAMED) names.push(name);
  }
  return namesKept(names);
}

/** What one ask gave: the names, empty when they can no longer be read, or why there was no answer. */
type FailuresRead = { names: string[] } | { refusal: Refusal };

/** Statuses that say the remote will not give it later either: gone, or refused. A 403 that is a rate limit is a wait before it is this. */
const GONE_STATUSES: readonly number[] = [403, 404, 410];
const GONE_ERRORS: readonly unknown[] = ["NOT_FOUND", "FORBIDDEN"];

const noAnswer = (why: string): FailuresRead => ({ refusal: { cannot: "failed", why, waitUntil: null } });

/** Why an answer holds no body to read: null when it does. */
function refused(answer: Answer, repo: Repo, now: Date): FailuresRead | null {
  const refusal = refusalOf(answer, repo, now);
  if (refusal === null) return null;
  return answer.sent && refusal.waitUntil === null && GONE_STATUSES.includes(answer.status) ? { names: [] } : { refusal };
}

function readLog(answer: Answer, repo: Repo, now: Date, endedAt: string | null): FailuresRead {
  if (lacksLogFlag(answer)) return noAnswer("this gh is too old to print a job's log; update gh");
  if (answer.sent && answer.status === 404 && endedAt !== null && now.getTime() - Date.parse(endedAt) < LOG_LATE_MS) return noAnswer("the job's log is not there yet");
  const none = refused(answer, repo, now);
  if (none !== null) return none;
  const { body } = answer as Extract<Answer, { sent: true }>;
  // A log is never empty: its body was held back.
  return body.trim() === "" ? noAnswer("the job's log came with no text") : { names: failedTestsIn(body) };
}

function readAnnotations(answer: Answer, repo: Repo, now: Date): FailuresRead {
  const none = refused(answer, repo, now);
  if (none !== null) return none;
  const { body, errors, said, limited } = graphqlBody(answer as Extract<Answer, { sent: true }>, now);
  if (limited !== null) return { refusal: limited };
  const node = body?.data?.node;
  if ((node === null || node === undefined) && errors.length > 0 && errors.every((error) => GONE_ERRORS.includes(error?.type))) return { names: [] };
  const annotations = node?.annotations?.nodes as unknown;
  if (errors.length > 0 || !Array.isArray(annotations)) return noAnswer(`the remote's answer held no annotations${said === "" ? "" : `: ${said}`}`);
  return { names: namesKept(annotations.flatMap((each) => (each?.annotationLevel === "FAILURE" && typeof each.title === "string" ? [each.title] : []))) };
}

export type AskFailuresOptions = {
  store: Store;
  repo: Repo;
  ask: Ask;
  /** Only the failed checks of this pull request, by its remote id, as for a listener's event. */
  pullRequest?: string;
  clock: () => Date;
};

/**
 * Reads what failed inside the failed checks not read yet, the newest first and those an earlier ask gave no
 * answer for last, at most FAILURES_ASKS_MAX. Each goes behind the others before its ask, so one that always errs, or
 * that a poll is given up on, holds none back. A wait on any row of the remote, one asked for here included, ends the
 * asking; so does a remote that cannot be reached. A gh that cannot print a log ends the asking for logs alone. A
 * failed ask is kept on its row and never thrown.
 */
export async function askFailures({ store, repo, ask, pullRequest, clock }: AskFailuresOptions): Promise<void> {
  const remote = remoteName(repo);
  const rows = store.mirror.syncRows(remote);
  if (rows.some((row) => row.waitUntil !== null && Date.parse(row.waitUntil) > clock().getTime())) return;
  const row = rows.find((each) => each.list === FAILURES_ROW);
  const unread = new Map(store.failedChecks.unreadFailures(remote, pullRequest ?? null).map((check) => [check.id, check]));
  const behind = pendingOf(row).filter((id) => unread.has(id));
  const waiting = new Set(behind);
  const order = [...[...unread.keys()].filter((id) => !waiting.has(id)), ...behind].map((id) => unread.get(id)!);

  let lastError: string | null = null;
  let logs = true;
  let asked = 0;
  for (const check of order) {
    if (asked >= FAILURES_ASKS_MAX) return;
    const log = jobLogPath(check.url, repo);
    if (log !== null && !logs) continue;
    asked += 1;
    keepPending(store, remote, FAILURES_ROW, (ids) => [...ids.filter((id) => id !== check.id), check.id]);
    const { read, answer } = await readOne(check, log, repo, ask, clock);
    if ("names" in read) store.failedChecks.recordFailures(syncerActor(null), check.id, read.names);
    else lastError ??= `${read.refusal.cannot}: what failed in a check: ${withoutQueries(read.refusal.why)}`.slice(0, 1000);
    const waitUntil = "names" in read ? null : read.refusal.waitUntil;
    keepPending(store, remote, FAILURES_ROW, (ids) => ("names" in read ? ids.filter((id) => id !== check.id) : ids), { waitUntil, lastError });
    // Looked at first: the usage text an older gh prints can read as one that is not signed in.
    if (answer !== null && lacksLogFlag(answer)) logs = false;
    else if (waitUntil !== null || (answer !== null && !answer.sent && answer.why !== "failed")) return;
  }
  // Nothing is left to ask, so an older error or wait is over.
  if (order.length === 0 && row !== undefined && pullRequest === undefined) keepPending(store, remote, FAILURES_ROW, () => [], { waitUntil: null, lastError: null });
}

/** One ask and what it gave; `answer` is null when the ask itself threw. */
async function readOne(check: FailedCheck, log: string | null, repo: Repo, ask: Ask, clock: () => Date): Promise<{ read: FailuresRead; answer: Answer | null }> {
  try {
    const answer = await ask(log === null ? { host: repo.host, path: GRAPHQL_PATH, graphql: { query: ANNOTATIONS_QUERY, variables: { id: check.remoteId } } } : { host: repo.host, path: log, log: true });
    return { read: log === null ? readAnnotations(answer, repo, clock()) : readLog(answer, repo, clock(), check.endedAt), answer };
  } catch (error) {
    return { read: noAnswer(error instanceof Error ? error.message : String(error)), answer: null };
  }
}

/** A log's ask is sent on to an address signed in its query, which gh names in an error and the record must not keep. */
const withoutQueries = (said: string): string => said.replace(/\?[^\s"]*/g, "");
