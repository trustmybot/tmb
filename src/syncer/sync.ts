// One poll of the project's remotes into the record (trustmybot/tmb#70): for each repo whose
// origin is on GitHub, take the short claim, read what changed since the kept tags, fold it in as
// events, and keep where the read stopped. It fails soft: no gh, no GitHub origin, no network or a
// rate limit leaves the record as it is, and the reason is kept for tmb doctor, never thrown.
import { execFile } from "node:child_process";
import os from "node:os";
import {
  accountTeams,
  detectBaseBranch,
  emptySyncRow,
  githubRepoOf,
  gitFailure,
  issueRemoteOf,
  issueRepoOf,
  loginsByRepo,
  commentMayWake,
  loginsOf,
  syncDeciders,
  syncNoEffect,
  syncTakesMore,
  type SyncInForce,
  syncerRuns,
  syncOf,
  openProjectStore,
  type PendingPost,
  readSettings,
  repoDirOf,
  repoOfRow,
  runGit,
  type Settings,
  settingsOf,
  type Store,
  type RemoteIssueLookup,
  type RemoteIssueReader,
  type RemoteIssueWriter,
  sendPendingChanges,
  dropPostsNotNamed,
  postCounts,
  type SyncRow,
  workingRepos,
  workspaceRepos,
} from "../engine/index.ts";
import { isMention } from "./mentions.ts";
import { beforeBackfillFold, countBackfills } from "./backfill.ts";
import { askFailedChecks, keepFailedChecksToAsk, openToReadAgain } from "./failed-checks.ts";
import { askBaseFailures, historyAlong } from "./base-failures.ts";
import { askFailures } from "./failures.ts";
import { askQueueFailures, PASSED_PLACES_KEPT, passedToReadAgain } from "./queue-failures.ts";
import type { HistoryAlong } from "./reader.ts";
import { keepingSignIn } from "./signed-in.ts";
import { type DetailsWanted, Folder, type FoldCount, syncerActor } from "./fold.ts";
import { DETAILS_BATCH, type Repo, remoteName } from "./github.ts";
import { explainHeldComments, holdComments, postComments } from "./comment-posts.ts";
import { awaitsIssue, explainHeldIssues, postIssues, readBackTo } from "./issue-posts.ts";
import { afterAsking, askOwedComments, DETAILS_ROW, mergeWanted, missedOf, oweComments, noteWaiting, oweIssueDetails, oweItems, oweReviewSearch, searchReviewed, takeLinked, takeOwedItems, takeOwing } from "./late.ts";
import { followLists } from "./lists.ts";
import { OldItems } from "./old-items.ts";
import { remoteClock, signInOnce, takeAnswered } from "./posts.ts";
import { sendKeptTexts } from "./kept-texts.ts";
import { remoteEditSettler } from "./remote-edits.ts";
import { numberInUrl } from "./remote-values.ts";
import { readDetailsInScope } from "./project-scope.ts";
import { FLOOR_MS, FULL_PASS_MS, readItem, readRemote } from "./reader.ts";
import { followTeams, teamJoined } from "./teams.ts";
import { remoteIssueWriter } from "./writer.ts";
import { type Ask, askThroughGh, type Send, sendThroughGh } from "./transport.ts";
import { type Cannot, type DetailsAnswer, type Kept, LISTS, type ListName, type ReadAnswer, RELEASE_LISTS, type RemoteComment, type RemoteIssue, type RemotePullRequest } from "./types.ts";

/** How many held items one poll asks for one by one, to learn whether each is gone. */
export const GONE_CHECKS_MAX = 50;
/** The lists a full pass reads from the start. Comments are found gone only with their issue. */
const FULL_PASS_LISTS: readonly ListName[] = ["issues", "pull_requests", "milestones"];
/**
 * The sync_state row of the fetch of the base branch after a poll that records a merge: not a
 * list, but where a failed fetch's error is kept, so tmb doctor shows it.
 */
export const FETCH_ROW = "fetch";
/** How the error of a refused lookup of one item names it, after what the remote could not do. */
const LOOKUP_OF = "the lookup of";
const REFUSED_LOOKUP = new RegExp(`^\\w+: ${LOOKUP_OF} `);
/** How long the fetch after a merge may run before git is stopped: short, so a trigger never waits long on it. */
export const FETCH_TIMEOUT_MS = 15_000;
/**
 * The sync_state row of what was in force at the last poll: not a list, but the `sync` values and
 * the account in `resume`, with the teams it was in, compared with the ones in force now to find a widening however it was made,
 * and in `since` when the last poll that read the lists to their end began.
 */
export const SETTINGS_ROW = "settings";

export { DETAILS_ROW, missedOf };

type GitResult = ReturnType<typeof runGit>;

/** Runs one git command without blocking the event loop; `signal` stops git when it aborts. */
export type FetchGit = (cwd: string, args: readonly string[], signal: AbortSignal) => Promise<GitResult>;

/** The git on this machine, run asynchronously: the engine's runGit is spawnSync and would hold the event loop through the fetch. */
export const fetchThroughGit: FetchGit = (cwd, args, signal) =>
  new Promise((resolve) => {
    execFile("git", [...args], { cwd, signal, encoding: "utf8" }, (error, stdout, stderr) => {
      const status = error === null ? 0 : typeof error.code === "number" ? error.code : null;
      // A git that never ran or was stopped says nothing on stderr; the error then says why.
      resolve({ ok: error === null, stdout: stdout.trim(), stderr: stderr.trim() || (error?.message ?? ""), status });
    });
  });

export type SyncOptions = {
  /** Skips the floor between reads, never a live claim or the remote's own wait. */
  force?: boolean;
  now?: () => Date;
  /** How a repo's remote is asked; the user's own gh unless a test records the answers. */
  askFor?: (repoDir: string) => Ask;
  issueWriterFor?: (repoDir: string) => RemoteIssueWriter;
  /** How a queued local issue is sent; the user's own gh, and with `askFor` alone nothing is. */
  sendFor?: (repoDir: string) => Send;
  pageLimit?: number;
  /** Who holds the claim while the poll runs. */
  by?: string;
  /**
   * The comments, by remote id, whose item the remote was asked for, and answered, so that they can wake a session; the caller keeps it. With it, a read of some
   * lists asks once for the item the record lacks of each comment that may wake one, and for no other. Without it, for none.
   */
  askedToWake?: Set<string>;
  /** How git runs for the fetch after a poll that records a merge; the git on this machine unless a test stands in. */
  fetchGit?: FetchGit;
  /** How long that fetch may run before it is stopped and kept as failed; FETCH_TIMEOUT_MS unless a test shortens it. */
  fetchTimeoutMs?: number;
  /**
   * Reads only these lists, such as the listener's tick of the comment lists. Such a read claims
   * and keeps only these lists, makes no full pass and no batched ask, and keeps a comment list's
   * old place when a comment was skipped, so one whose parent is not held yet comes again.
   */
  lists?: readonly ListName[];
};

/**
 * What one poll did for one repo. `off` is the Human's setting; `held` is another poll's claim or the floor, until the time it names.
 * `posted` is how many queued local issues it opened there, and `postedComments` how many queued notes and decisions it posted, each left out for none.
 * `refusedPosts` and `waitingPosts` count what is queued of the repo's own issues, notes and decisions and is not on the remote after it, each left out for none.
 * `noEffect` is one line that says the repo's `sync` has no effect on what is read, when another repo decides otherwise for its remote.
 */
export type SyncOutcome = (
  | { repo: string; remote: string; ok: true; changed: boolean; count: FoldCount; incomplete: ListName[]; fullPass: boolean; posted?: number; postedComments?: number }
  | { repo: string; remote: string | null; ok: false; cannot: "held"; why: string; until: string }
  | { repo: string; remote: string | null; ok: false; cannot: Cannot | "off" | "no_record"; why: string }
) & { noEffect?: string; refusedPosts?: number; waitingPosts?: number };

const iso = (date: Date): string => date.toISOString();

/** Notes that a read begins now, and answers when it did by what `clock` shows at the time of asking: a clock put back meanwhile puts it back too. */
function readBegins(clock: () => Date): () => string {
  const at = clock().getTime();
  const ticks = performance.now();
  return () => iso(new Date(Math.min(at, clock().getTime() - Math.ceil(performance.now() - ticks))));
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

/** When the newest full pass of this remote started, on any list it read; null before the first. */
function lastFullPass(rows: readonly SyncRow[]): string | null {
  return rows.flatMap((row) => ((FULL_PASS_LISTS as readonly string[]).includes(row.list) && row.fullPassAt !== null ? [row.fullPassAt] : [])).sort().at(-1) ?? null;
}

/**
 * Whether one of these lists was read before and has no full pass: an upgrade of the record that
 * added a field forgot it, so that every item is read again (trustmybot/tmb#974).
 */
function fullPassForgotten(rows: readonly SyncRow[], lists: readonly ListName[]): boolean {
  return rows.some((row) => FULL_PASS_LISTS.includes(row.list as ListName) && lists.includes(row.list as ListName) && row.syncedAt !== null && row.fullPassAt === null);
}

/** Whether the remote is due a full pass: never had one, the last one started a week ago, the issues or pull requests take more since it, or one of `lists` forgot its own. */
function fullPassDue(rows: readonly SyncRow[], now: Date, takeMore: boolean, lists: readonly ListName[]): boolean {
  const started = lastFullPass(rows);
  return started === null || now.getTime() - Date.parse(started) >= FULL_PASS_MS || takeMore || fullPassForgotten(rows, lists);
}

/** Whether an earlier poll left one of these lists cut short; the releases and tags aside, which bring in no item. */
const isCutShort = (rows: readonly SyncRow[], lists: readonly ListName[]): boolean => rows.some((row) => row.resume !== null && lists.some((list) => list === row.list && !RELEASE_LISTS.includes(list)));

/**
 * When the last poll that read the lists to their end began. An older tmb kept none: then when its last poll ended, or null
 * when that one was cut short, as what it left is not known. Null before the first poll too.
 */
function lastPoll(rows: readonly SyncRow[]): string | null {
  const ended = rows.flatMap((row) => ((FULL_PASS_LISTS as readonly string[]).includes(row.list) && row.syncedAt !== null ? [row.syncedAt] : [])).sort().at(-1) ?? null;
  return ended === null ? null : (rows.find((row) => row.list === SETTINGS_ROW)?.since ?? (isCutShort(rows, LISTS) ? null : ended));
}

/** The `sync` values, account and teams of the account the last poll kept; null when none were. */
function keptSettingsOf(row: SyncRow | undefined, settings: Settings): { sync: SyncInForce; account: Settings["account"]; teams: string[] } | null {
  try {
    const kept = JSON.parse(row?.resume ?? "null") as { sync?: Settings["sync"]; account?: Settings["account"]; teams?: string[] } | null;
    return kept?.sync == null ? null : { sync: syncOf({ ...settings, sync: kept.sync }), account: kept.account ?? null, teams: kept.teams ?? [] };
  } catch {
    return null;
  }
}

/** Whether all issues were chosen since the last full pass, the one widening told by the settings history, for a remote with no values kept. */
function allChosenSinceFullPass(store: Store, rows: readonly SyncRow[], settings: Settings): boolean {
  const started = lastFullPass(rows);
  if (started === null || syncOf(settings).issues.state !== "all") return false;
  return ["issue_sync", "sync"].some((key) => (store.newestSettingChange(key, null, true)?.createdAt ?? "") > started);
}

/**
 * What the `sync` setting and the account take now that they did not at the last poll. `items`:
 * issues or pull requests, so the items skipped before come in by a full pass, whose comments are
 * older than the comment lists' kept times, so those are read from the start too
 * (trustmybot/tmb#548); a login or a team of the account not counted before is such a change under a filter. `account`: whether its logins changed. `milestones` and `labels`: a kind turned on, which reads only its own list.
 */
function widening(store: Store, remote: string, rows: readonly SyncRow[], settings: Settings): { items: boolean; milestones: boolean; labels: boolean; account: boolean } {
  const kept = keptSettingsOf(rows.find((row) => row.list === SETTINGS_ROW), settings);
  if (kept === null) return { items: allChosenSinceFullPass(store, rows, settings) || teamJoined(store, remote, settings, []), milestones: false, labels: false, account: false };
  const sync = syncOf(settings);
  const loginsBefore = loginsOf(kept.account);
  const logins = loginsOf(settings.account);
  const loginAdded = [...(logins ?? [])].some((login) => !loginsBefore?.has(login));
  const filtered = sync.issues.filter.length > 0 || sync.pull_requests.filter.length > 0;
  return {
    items: syncTakesMore(kept.sync, sync) || (filtered && loginAdded) || teamJoined(store, remote, settings, kept.teams),
    milestones: sync.milestones.enabled && !kept.sync.milestones.enabled,
    labels: sync.labels.enabled && !kept.sync.labels.enabled,
    account: loginAdded || (loginsBefore?.size ?? 0) !== (logins?.size ?? 0),
  };
}

/** Keeps the `sync` values, account and teams of the account in force, for the next poll to compare with, and `readFrom`, when a poll that read the lists began. */
function keepSettings(store: Store, remote: string, settings: Settings, readFrom?: string): void {
  const row = store.mirror.syncRows(remote).find((each) => each.list === SETTINGS_ROW);
  const teams = [...accountTeams(store, settings, remote)].sort();
  const resume = JSON.stringify({ sync: syncOf(settings), account: settings.account, ...(teams.length === 0 ? {} : { teams }) });
  const since = readFrom ?? row?.since ?? null;
  if (row?.resume !== resume || row.since !== since) store.mirror.putSyncRow({ ...(row ?? emptySyncRow(remote, SETTINGS_ROW)), resume, since });
}

/**
 * Keeps that sync is off in the repos where it is, for a remote an earlier poll kept values of, so that once sync is on
 * again every kind counts as turned on and is read whole; one never polled is read whole anyway. A remote another repo syncs keeps that repo's values.
 */
function keepReposOff(store: Store, repos: readonly { dir: string; settings: Settings; runs: boolean; issueRemote: string | null }[]): void {
  const turnedOff = repos.filter(({ settings }) => settings.sync?.enabled === false);
  if (turnedOff.length === 0) return;
  const remoteOf = ({ dir, issueRemote }: (typeof repos)[number]): string | null => {
    const repo = issueRepoOf(dir, issueRemote);
    return repo === null ? null : remoteName(repo);
  };
  const synced = new Set(repos.filter(({ runs }) => runs).map((repo) => remoteOf(repo)?.toLowerCase()));
  for (const repo of turnedOff) {
    const remote = remoteOf(repo);
    if (remote === null || synced.has(remote.toLowerCase())) continue;
    if (store.mirror.syncRows(remote).some((row) => row.list === SETTINGS_ROW)) keepSettings(store, remote, repo.settings);
  }
}

/** The lists the `sync` setting has read: the comment lists go with the kinds their comments are on. */
export function listsSynced(settings: Settings, lists: readonly ListName[]): ListName[] {
  const { issues, pull_requests, milestones, releases } = syncOf(settings);
  const read: Record<ListName, boolean> = {
    issues: issues.enabled,
    comments: issues.enabled || pull_requests.enabled,
    review_comments: pull_requests.enabled,
    pull_requests: pull_requests.enabled,
    milestones: milestones.enabled,
    releases: releases.enabled,
    tags: releases.enabled,
  };
  return lists.filter((list) => read[list]);
}

/** The later of two waits the remote asked for; null when neither is set. */
function laterWait(a: string | null, b: string | null): string | null {
  return a === null ? b : b === null || a >= b ? a : b;
}

/** Whether the remote asked for a wait, on any of its rows, that is not over. */
const isWaiting = (store: Store, remote: string, clock: () => Date): boolean => store.mirror.syncRows(remote).some((row) => row.waitUntil !== null && Date.parse(row.waitUntil) > clock().getTime());

/** Keeps a wait the remote asked for on the row of `list`; nothing for none, nor for a list with no row. */
function keepWaitOn(store: Store, remote: string, list: string | undefined, waitUntil: string | null): void {
  const row = waitUntil === null ? undefined : store.mirror.syncRows(remote).find((each) => each.list === list);
  if (row !== undefined) store.mirror.putSyncRow({ ...row, waitUntil: laterWait(row.waitUntil, waitUntil) });
}

/** The outcomes with what is still queued of each repo; one that says for the whole project that sync is off counts every repo's. */
function withPostCounts(store: Store, outcomes: readonly SyncOutcome[]): SyncOutcome[] {
  const counts = [...postCounts(store)];
  if (counts.length === 0) return [...outcomes];
  return outcomes.map((outcome) => {
    const own = outcomes.length === 1 && outcome.repo === "." ? counts : counts.filter(([repo]) => (repo ?? ".") === outcome.repo);
    const [refused, waiting] = [own.reduce((sum, [, each]) => sum + each.refused, 0), own.reduce((sum, [, each]) => sum + each.waiting, 0)];
    return { ...outcome, ...(refused === 0 ? {} : { refusedPosts: refused }), ...(waiting === 0 ? {} : { waitingPosts: waiting }) };
  });
}

/** Polls every repo of the project tmb works in. Never throws. */
export async function syncProject(projectDir: string, options: SyncOptions = {}): Promise<SyncOutcome[]> {
  let opened: ReturnType<typeof openProjectStore>;
  try {
    opened = openProjectStore(projectDir, { create: false, compacts: true });
  } catch (error) {
    return [{ repo: ".", remote: null, ok: false, cannot: "no_record", why: String(error) }];
  }
  if (!opened.ok) return [{ repo: ".", remote: null, ok: false, cannot: "no_record", why: opened.error.message }];
  const store = opened.store;
  try {
    const settings = readSettings(store);
    const policies = workspaceRepos(store);
    const repos = (policies === null ? [{ path: ".", dir: projectDir }] : workingRepos(policies).map((name) => ({ path: name, dir: repoDirOf(projectDir, name) }))).map((repo) => {
      const name = policies === null ? null : repo.path;
      // Each repo is read and folded by the settings in force for it alone.
      const inForce = settingsOf(settings, name);
      return { ...repo, settings: inForce, runs: syncerRuns(inForce), issueRemote: issueRemoteOf(settings, name) };
    });
    keepReposOff(store, repos);
    dropPostsNotNamed(store);
    explainHeldIssues(store);
    explainHeldComments(store);
    const off = (repo: string): SyncOutcome => ({ repo, remote: null, ok: false, cannot: "off", why: "sync is off" });
    if (repos.length === 0 ? !syncerRuns(settings) : !repos.some(({ runs }) => runs)) return withPostCounts(store, [off(".")]);
    // Before any read of the remote, so a changed `account` setting holds even when the remote cannot be read.
    store.accounts.applyOwn(syncerActor(null), loginsByRepo(store, settings));
    const deciderOf = syncDeciders(projectDir, settings);
    const noEffectOf = syncNoEffect(projectDir, settings, deciderOf);
    const outcomes: SyncOutcome[] = [];
    for (const repo of repos) {
      if (!repo.runs) {
        outcomes.push(off(repo.path));
        continue;
      }
      const baseBranch = (): string | null => baseBranchOf(store, projectDir, repo.path, repo.dir);
      // A remote keeps one place of its lists and one row of settings, so each of its repos polls it as the one that decides.
      const decider = repos.find((each) => each.path === deciderOf(repo.path)) ?? repo;
      const outcome = await syncRepo(store, decider.path, repo.dir, options, decider.settings, baseBranch, repo.issueRemote);
      const noEffect = noEffectOf(repo.path)?.line;
      outcomes.push({ ...outcome, repo: repo.path, ...(noEffect === undefined ? {} : { noEffect }) });
    }
    // Again, for one whose send this poll settled as not made.
    dropPostsNotNamed(store);
    return withPostCounts(store, outcomes);
  } catch (error) {
    return [{ repo: ".", remote: null, ok: false, cannot: "failed", why: error instanceof Error ? error.message : String(error) }];
  } finally {
    store.close();
  }
}

/**
 * The repo's base branch, as the code graph reads it: the one the record sets, else, in a
 * single-repo project, the one tmb detects. Null when neither names one.
 */
export function baseBranchOf(store: Store, projectDir: string, path: string, dir: string): string | null {
  const repo = repoOfRow(store, projectDir, { repo: path === "." ? null : path });
  return repo.baseBranch ?? (repo.name === null ? detectBaseBranch(dir) : null);
}

/** The base branch, or null when none is named, as a project that cannot say its base is polled all the same. */
function baseIfNamed(baseBranch: () => string | null): string | null {
  try {
    return baseBranch();
  } catch {
    return null;
  }
}

/** The base branches of the pull requests in this answer that the fold will record as merged: merged on the remote, not yet in the record. */
function mergesIn(store: Store, folder: Folder, answer: Extract<ReadAnswer, { ok: true }>): Set<string> {
  const bases = new Set<string>();
  for (const pullRequest of answer.pullRequests) {
    if (pullRequest.state !== "merged" || pullRequest.baseBranch === null) continue;
    const held = store.mirror.findMirrored("pull_request", pullRequest.remoteId) ?? store.mirror.pullRequestAt(pullRequest.url);
    if (held === null ? folder.takes("pull_request", pullRequest) : held.state !== "merged") bases.add(pullRequest.baseBranch);
  }
  return bases;
}

/**
 * After a poll that recorded a merge into the base branch, fetches that branch from origin once,
 * so the code graph, which reads origin's copy when it is ahead, follows the remote. The fetch runs
 * asynchronously and is stopped after `timeoutMs`. A failed or timed-out fetch is kept on its own
 * sync_state row, with when it failed, and never fails the poll; a good one clears that error.
 */
async function fetchBase(store: Store, remote: string, dir: string, base: string, git: FetchGit, timeoutMs: number, clock: () => Date): Promise<void> {
  const args = ["fetch", "origin", base];
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<GitResult>((resolve) => {
    timer = setTimeout(() => {
      // Answered before the abort, whose own answer from the runner would otherwise win the race.
      resolve({ ok: false, stdout: "", stderr: `timed out after ${timeoutMs} ms, so git was stopped`, status: null });
      controller.abort();
    }, timeoutMs);
  });
  let result: GitResult;
  try {
    result = await Promise.race([git(dir, args, controller.signal), timedOut]);
  } catch (error) {
    result = { ok: false, stdout: "", stderr: error instanceof Error ? error.message : String(error), status: null };
  } finally {
    clearTimeout(timer);
  }
  const lastError = result.ok ? null : fetchFailure(clock(), `git ${args.join(" ")}: ${gitFailure(result)}`);
  const row = store.mirror.syncRows(remote).find((each) => each.list === FETCH_ROW);
  if (row === undefined && lastError === null) return;
  store.mirror.putSyncRow({ ...(row ?? emptySyncRow(remote, FETCH_ROW)), claimedBy: null, claimUntil: null, waitUntil: null, lastError });
}

/** The fetch row's error, with when the fetch failed, so tmb doctor's warning shows how old it is. */
function fetchFailure(at: Date, why: string): string {
  return `fetch_failed at ${iso(at)}: ${why}`.slice(0, 1000);
}

/** Whether `repo` is the repository the checkout's origin names. */
function isOwnRepo(dir: string, repo: Repo): boolean {
  const own = githubRepoOf(dir);
  return own !== null && sameRepo(own, repo);
}

/** Whether two GitHub repositories are the same one; GitHub ignores case in hosts, owners and names. */
function sameRepo(a: Repo, b: Repo): boolean {
  return a.host.toLowerCase() === b.host.toLowerCase() && a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();
}

/**
 * `path`: the repo the items come in under, the one that decides for the remote, and `settings`: those in force for it; their `sync` says which lists are read and which items come in.
 * `baseBranch` names the repo's base branch, whose failed checks a poll reads and which is fetched after a poll that records a merge.
 * `issueRemote`: the repo's issue_remote; one that names no GitHub repository leaves the repo unread, never origin's.
 * The fetch after a merge targets origin's base branch, so it runs only when the issue repo is origin's own:
 * on a fork whose issue_remote names the upstream, the upstream's merges never moved origin's base, so no fetch runs.
 */
async function syncRepo(store: Store, path: string, dir: string, options: SyncOptions, settings: Settings, baseBranch: () => string | null, issueRemote: string | null): Promise<SyncOutcome> {
  const clock = options.now ?? (() => new Date());
  const repo: Repo | null = issueRepoOf(dir, issueRemote);
  if (repo === null) return { repo: path, remote: null, ok: false, cannot: "not_github", why: issueRemote === null ? "origin names no GitHub repository" : `issue_remote ${issueRemote} names no GitHub repository` };
  const remote = `${repo.host}/${repo.owner}/${repo.name}`;
  const started = clock();
  const began = readBegins(clock);
  const by = options.by ?? `${process.pid}@${os.hostname()}`;
  // The remote's row names the repo polled for it (trustmybot/tmb#467).
  store.mirror.remoteOf(syncerActor(null), remote, path);
  const sync = syncOf(settings);
  const openOnly = sync.issues.state === "open";
  const pulls = sync.pull_requests.enabled;
  const lists = listsSynced(settings, options.lists ?? LISTS);
  const subset = options.lists !== undefined;
  const refused = store.mirror.claim(remote, lists, by, iso(new Date(started.getTime() + FLOOR_MS)), iso(started), options.force === true);
  if (refused !== null) return { repo: path, remote, ok: false, cannot: "held", why: `${refused.held} until ${refused.until}`, until: refused.until };

  const rows = store.mirror.syncRows(remote);
  const wider = widening(store, remote, rows, settings);
  // Milestones turned on are read whole by themselves, so they make no full pass due.
  const heldToFullPass = lists.filter((list) => list !== "milestones" || !wider.milestones);
  const fullPass = !subset && lists.some((list) => FULL_PASS_LISTS.includes(list)) && fullPassDue(rows, started, wider.items, heldToFullPass);
  // What takes more is kept only once a poll read it all; anything else is kept at once.
  const keepSettingsLater = !subset && (wider.items || wider.milestones);
  // A remote with nothing kept gets its row only from a poll that read it.
  if (!subset && !keepSettingsLater && rows.some((row) => row.list === SETTINGS_ROW)) keepSettings(store, remote, settings);
  const kept = keptOf(rows);
  if (fullPass) for (const list of FULL_PASS_LISTS) delete kept.lists[list];
  // One read of a whole comments list costs a request per hundred comments, fewer than one
  // request per closed issue the widened pass brings in, and it carries on across polls by its since-time.
  const resetLists = subset ? [] : lists.filter((list) => (COMMENT_LISTS.includes(list) && wider.items && lastFullPass(rows) !== null) || (list === "milestones" && wider.milestones));
  for (const list of resetLists) delete kept.lists[list];
  const heard = remoteClock((options.askFor ?? askThroughGh)(dir));
  const ask = keepingSignIn(store, remote, heard.ask);
  // An issue whose send has no answer may be closed on the remote by now, where a read of the open ones would miss it.
  const openIssuesOnly = openOnly && !awaitsIssue(store, remote);
  // GitHub may list it only after an issue changed later moved the kept time past it. A read cut short goes on from its own place.
  const readBack = readBackTo(store, remote, lastPoll(rows));
  const { issues } = kept.lists;
  if (readBack !== null && issues?.since != null && issues.since > readBack && issues.resume == null) kept.lists.issues = { ...issues, since: readBack };
  let answer: ReadAnswer;
  try {
    // The claim already kept the floor, so the reader is not asked to keep it again.
    answer = await readRemote({ repo, kept, ask, now: started, force: true, pageLimit: options.pageLimit, openIssuesOnly, lists });
  } catch (error) {
    answer = { ok: false, cannot: "failed", why: error instanceof Error ? error.message : String(error), keep: kept };
  }
  const floor = iso(new Date(clock().getTime() + FLOOR_MS));
  const byList = new Map(rows.map((row) => [row.list, row]));
  if (!answer.ok) {
    for (const list of lists) {
      const row = byList.get(list) ?? emptySyncRow(remote, list);
      store.mirror.putSyncRow({ ...row, waitUntil: answer.keep.waitUntil, claimedBy: null, claimUntil: floor, lastError: `${answer.cannot}: ${answer.why}` });
    }
    return { repo: path, remote, ok: false, cannot: answer.cannot, why: answer.why };
  }

  // While the remote asked for a wait, on any of its rows, nothing more is asked of it.
  const waiting = (): boolean => isWaiting(store, remote, clock);
  // A whole read, its comments too, counts the teams as they are now: read after it, a team new in them would start another.
  // Only once the lists answered, so with no network the read of the teams keeps its turn.
  const commentsWhole = !lists.some((list) => COMMENT_LISTS.includes(list) && kept.lists[list]?.since != null);
  if (fullPass && commentsWhole && !waiting()) await followTeams(store, remote, repo, ask, clock(), settings);
  const folder = new Folder(store, path, openOnly, settings, began);
  folder.remote = remote;
  // A whole read cut short is still that read at the next poll.
  const goesOn = !subset && isCutShort(rows, lists);
  const readBefore = lastPoll(rows);
  folder.old = new OldItems(fullPass || goesOn ? readBefore : null);
  noteWaiting(store, remote, folder.old);
  const cutShort = answer.incomplete.some((list) => !RELEASE_LISTS.includes(list));
  const writer = options.issueWriterFor?.(dir) ?? (options.askFor === undefined ? remoteIssueWriter(dir) : undefined);
  const send = options.sendFor?.(dir) ?? (options.askFor === undefined ? sendThroughGh(dir) : undefined);
  let posted = 0;
  let postedComments = 0;
  const backfills = { store, settings, path, remote };
  const detailsRow = byList.get(DETAILS_ROW);
  // Only a filter, state closed, or taking none but those named, leaves an open issue out for good.
  const leavesOpenOut = sync.issues.enabled && (sync.issues.named_only === true || sync.issues.filter.length > 0 || sync.issues.state === "closed");
  const readBase = pulls ? baseIfNamed(baseBranch) : null;
  // The base branch's history comes along with the batched ask of a whole poll.
  const history = readBase !== null && !subset ? historyAlong(store, remote, readBase) : null;
  const askFor = detailsAsker(store, repo, ask, detailsRow, clock, leavesOpenOut, history ?? undefined);
  const missedBefore = missedOf(detailsRow).filter((entry) => entry.details !== false && sync[entry.kind === "issue" ? "issues" : "pull_requests"].enabled);
  let wanted: ReturnType<Folder["wanted"]> = { beforeFold: [], afterFold: [] };
  let first: DetailsAnswer = notAsked([], null);
  let lastError: string | null = null;
  let lookupRefused: Refusal | null = null;
  let merged = new Set<string>();
  try {
    if (!subset) {
      beforeBackfillFold(backfills, clock());
      // After the backfill listed the changes no login is known of: this one is no one's.
      folder.takeHeldPriorities(remote);
    }
    // A held item's close or merge is asked for before the fold, so the event that writes it names
    // who did it. Its failure never holds the fold back: what it missed is kept and asked again.
    wanted = folder.wanted(answer);
    first = await askFor(wanted.beforeFold.map((entry) => entry.remoteId));
    merged = mergesIn(store, folder, answer);
    store.transaction(() => {
      folder.fold(answer, first.found);
      keepFailedChecksToAsk({ store, remote, wanted: pullRequestIds([...wanted.beforeFold, ...wanted.afterFold]), poll: true, now: clock() });
      oweComments(store, remote, folder, kept);
      // A read of the comment lists alone keeps no item to ask for: it keeps its place, so the next whole poll reads the comment again.
      if (!subset) {
        oweItems(store, remote, folder);
        const came = answer.pullRequests.some((pullRequest) => store.mirror.findMirrored("pull_request", pullRequest.remoteId) === null);
        oweReviewSearch(store, remote, pulls && sync.pull_requests.filter.includes("commented") ? loginsOf(settings.account) : null, { came, whole: fullPass, changed: wider.account, now: started, noted: folder.old.noteFor("pull_request") });
      }
    });
    await folder.closeSettledIssues(writer);
    if (fullPass && !FULL_PASS_LISTS.some((list) => answer.incomplete.includes(list))) lookupRefused = await checkGone(store, folder, repo, remote, ask, lists, answer, iso(clock()), openOnly);
  } catch (error) {
    lastError = `failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  // The folded lists are kept before any ask after the fold, so a poll whose process ends during it
  // keeps them. The claim is held through that ask, so no other poll overlaps it; one left behind runs out by itself.
  const lookupHeld = lookupRefused !== null && lookupRefused.waitUntil !== null;
  keepLists(store, remote, byList, lists, subset && folder.count.skipped > 0, answer, lastError, lookupRefused, resetLists, fullPass ? iso(started) : null, floor, iso(clock()), lastError === null ? by : null);
  if (lastError !== null) return { repo: path, remote, ok: false, cannot: "failed", why: lastError };
  if (!subset && !lookupHeld) {
    // A poll cut short keeps the time of the last that was not, so what it left is no older than that; a first import has none before it.
    const first = !rows.some((row) => row.syncedAt !== null && (lists as readonly string[]).includes(row.list));
    keepSettings(store, remote, settings, cutShort && !first ? (readBefore ?? undefined) : iso(started));
  }
  // Counted from the record alone: no poll runs a backfill.
  if (!subset) countBackfills(backfills);
  const keepWait = (waitUntil: string | null): void => keepWaitOn(store, remote, lists.includes("issues") ? "issues" : lists[0], waitUntil);
  const settleEdits = remoteEditSettler({ store, repo, ask, folder, clock });
  /** Asks who made the edits found of the user's texts, which this poll or an earlier one left to ask. */
  const askEdits = async (): Promise<void> => {
    if (!lookupHeld && !waiting()) keepWait(await settleEdits());
  };
  // Only the claims of the lists this poll took: `by` may hold another row, as the listener that reads the comments holds its own.
  const giveBack = (error?: string): void => {
    for (const row of store.mirror.syncRows(remote)) if ((lists as readonly string[]).includes(row.list)) store.mirror.putSyncRow({ ...row, claimedBy: row.claimedBy === by ? null : row.claimedBy, ...(error === undefined ? {} : { lastError: error }) });
  };
  if (subset) {
    try {
      // The comment itself comes with the next read, as its list keeps its place.
      const mayWake = commentMayWake(settings, clock());
      const asked = options.askedToWake;
      const failed = new Set<string>();
      for (const { comment, owed } of asked === undefined ? [] : folder.skipped) {
        if (asked!.has(comment.remoteId) || !mayWake(comment, isMention(comment, loginsOf(settings.account)))) continue;
        const item = `${comment.on.kind} ${comment.on.number}`;
        if (failed.has(item)) continue;
        if (waiting()) break;
        // A failed ask is made again by the next read.
        if (await takeOwedItems({ store, remote, repo, ask, folder, clock }, owed)) asked!.add(comment.remoteId);
        else failed.add(item);
      }
      await askEdits();
      await folder.closeSettledIssues(writer);
    } catch (error) {
      const failed = `failed: ${error instanceof Error ? error.message : String(error)}`;
      giveBack(failed);
      return { repo: path, remote, ok: false, cannot: "failed", why: failed };
    }
    giveBack();
    return { repo: path, remote, ok: true, changed: answer.changed, count: folder.count, incomplete: answer.incomplete, fullPass };
  }
  // Once per poll, never per merge, and only after the fold is kept, so its failure loses nothing.
  if (merged.size > 0) {
    try {
      const base = baseBranch();
      const ownRepo = issueRemote === null || isOwnRepo(dir, repo);
      if (base !== null && merged.has(base) && ownRepo) await fetchBase(store, remote, dir, base, options.fetchGit ?? fetchThroughGit, options.fetchTimeoutMs ?? FETCH_TIMEOUT_MS, clock);
    } catch (error) {
      const row = store.mirror.syncRows(remote).find((each) => each.list === FETCH_ROW) ?? emptySyncRow(remote, FETCH_ROW);
      store.mirror.putSyncRow({ ...row, lastError: fetchFailure(clock(), error instanceof Error ? error.message : String(error)) });
    }
  }

  /** Gives a list of issues that was empty until now its place, so the next read tells what changed of the first one posted, a close too, and not only what is open. */
  const followFrom = (since: string | null): void => {
    const row = store.mirror.syncRows(remote).find((each) => each.list === "issues");
    if (since !== null && row !== undefined && row.since === null) store.mirror.putSyncRow({ ...row, since: iso(new Date(since)), tag: null });
  };
  try {
    // Before anything is sent, as a change to a text waits while an edit of it is not settled.
    await askEdits();
    // Before the waiting changes, so what an issue opened now still owes GitHub goes with them. Only a whole read tells that a lost send never landed.
    if (send !== undefined && lists.includes("issues") && !cutShort && !lookupHeld && !waiting()) {
      const take: Parameters<typeof postIssues>[0]["take"] = (post, issue) =>
        takeAnswered(store, post, issue, {
          tie: (tied) => {
            folder.fold({ issues: [issue], comments: [], milestones: [], pullRequests: [] }, undefined, tied);
            oweIssueDetails(store, remote, issue.remoteId);
          },
          fold: () => void folder.fold({ issues: [issue], comments: [], milestones: [], pullRequests: [] }),
        });
      const posting = { store, repo, ask, send, signedIn: signInOnce(repo, ask, clock), readBegan: Date.parse(began()), clock, since: heard.at };
      const sent = await postIssues({ ...posting, take });
      posted = sent.posted;
      if (posted > 0) followFrom(heard.first());
      keepWait(sent.waitUntil);
      if (sent.stoppedBy !== null) holdComments(store, repo, sent.stoppedBy);
      else {
        const foldComment = (comment: RemoteComment, tied?: PendingPost) => void folder.fold({ issues: [], comments: [comment], milestones: [], pullRequests: [] }, undefined, tied);
        const answered = await postComments({ ...posting, take: (post, comment) => takeAnswered(store, post, comment, { tie: (tied) => foldComment(comment, tied), fold: () => foldComment(comment) }) });
        postedComments = answered.posted;
        keepWait(answered.waitUntil);
      }
    }
    // The issues are read and folded, so a change that waited is judged by what the remote holds now. Still under the claim, so no other
    // poll sends beside this one; with none waiting it asks the remote nothing.
    if (writer !== undefined && lists.includes("issues") && !lookupHeld && !waiting()) {
      keepWait(await sendPendingChanges(store, remote, writer, clock));
    }
    if (send !== undefined && !lookupHeld && !waiting()) keepWait(await sendKeptTexts({ store, repo, ask, send, folder, clock }));
    // A refused lookup's wait holds the batched ask back too: what it would ask is kept as missed.
    const askLater = !lookupHeld ? askFor : async (ids: readonly string[]) => notAsked(ids, ids.length === 0 ? null : lookupRefused);
    // One missed before that is open and not passed is read in its turn below, so a failed batched ask makes no rush of them.
    const inTurn = new Set(store.mirror.openPullRequestsNotPassed(remote));
    const changed = pullRequestIds([...wanted.beforeFold, ...wanted.afterFold, ...missedBefore.filter((entry) => !inTurn.has(entry.remoteId))]);
    // Read again for their overall result too, in the same batched ask; those past one batch wait for their turn.
    const again = pulls ? openToReadAgain(store, remote, changed) : [];
    const askedAnyway = new Set(missedBefore.map((entry) => entry.remoteId));
    const inLine = new Set([...changed, ...again]);
    const passed = pulls ? passedToReadAgain(store, remote).filter((remoteId) => !inLine.has(remoteId)) : [];
    const result = again.slice(0, DETAILS_BATCH - Math.min(passed.length, PASSED_PLACES_KEPT)).filter((remoteId) => !askedAnyway.has(remoteId));
    const placesLeft = DETAILS_BATCH - wanted.afterFold.length - missedBefore.length - result.length;
    const passedNow = passed.slice(0, Math.max(placesLeft, PASSED_PLACES_KEPT));
    const asked = { ...wanted, afterFold: [...wanted.afterFold, ...result.map((remoteId): DetailsWanted => ({ kind: "pull_request", remoteId, close: false }))] };
    const { found: details, missed } = await askAfterFold(store, remote, folder, asked, first, missedBefore, detailsRow, askLater, clock, passedNow);
    if (pulls) {
      await askFailedChecks({ store, repo, ask, wanted: changed, again, details, poll: true, baseBranch: readBase, clock });
      await askQueueFailures({ store, repo, ask, details, poll: true, readAgain: passedNow.findLast((remoteId) => !missed.includes(remoteId)), clock });
      if (history !== null) await askBaseFailures({ store, repo, ask, history, clock });
    }
    if (!lookupHeld) {
      const late = { store, remote, repo, ask, folder, clock };
      if (leavesOpenOut) {
        await takeLinked(late, details, askLater);
      }
      // Before the owed comments, so the comments of an item taken here are asked for by this poll.
      await searchReviewed(late, sync.pull_requests.state, options.pageLimit);
      await takeOwedItems(late);
      await askOwedComments(late, { issue: sync.issues.enabled, pull_request: pulls });
      // Those that came with the comments read late, or with an answer to what was sent.
      await askEdits();
      await folder.closeSettledIssues(writer);
    }
    // Still under the claim, so no other poll reads the lists beside this one.
    if (!lookupHeld && !waiting()) await followLists(store, remote, repo, ask, clock(), sync.labels.enabled, wider.labels);
    // After the settings row kept the teams this poll counted, so a team read now is a change to the next poll.
    if (!lookupHeld && !waiting()) await followTeams(store, remote, repo, ask, clock(), settings);
    // Last, since many unread logs can take long: a poll given up here has done all the rest.
    if (pulls) await askFailures({ store, repo, ask, clock });
  } catch (error) {
    const failed = `failed: ${error instanceof Error ? error.message : String(error)}`;
    giveBack(failed);
    return { repo: path, remote, ok: false, cannot: "failed", why: failed };
  }
  // The claim is given back, and its end stays as the floor.
  giveBack();
  // A lookup refused with no wait leaves the poll ok: the remote was read and the full pass is
  // recorded, so the session start must not say it was unread (unreadReason); the refusal stays in lastError.
  if (lookupHeld && lookupRefused !== null) return { repo: path, remote, ok: false, cannot: lookupRefused.cannot, why: lookupRefused.why };
  return { repo: path, remote, ok: true, changed: answer.changed, count: folder.count, incomplete: answer.incomplete, fullPass, ...(posted === 0 ? {} : { posted }), ...(postedComments === 0 ? {} : { postedComments }) };
}

/** What asking about one pull request did: folded, or why it was not. */
export type PullRequestFold = { ok: true; state: "open" | "closed" | "merged" } | { ok: false; cannot: Cannot | "gone"; why: string };

/**
 * Asks the remote about one pull request now and folds the answer in as tmb's syncer, as a poll's
 * fold and details step do, for a listener's event: the pull request itself, then the batched ask
 * for it, every time, since a finished check suite or a review moves no list. It skips the floor,
 * since an event is new news, but never the remote's wait, on the lists or on the details row.
 * What the batched ask missed is kept on the details row, so the next poll asks again. Last it asks
 * for the pull request's failed checks, those of a merge queue that dropped it included, and what failed inside them, as a poll does. Never throws.
 */
export async function foldPullRequest(store: Store, path: string, repo: Repo, ask: Ask, number: number, options: { now?: () => Date; issueWriter?: RemoteIssueWriter; baseBranch?: () => string | null } = {}): Promise<PullRequestFold> {
  const clock = options.now ?? (() => new Date());
  const remote = remoteName(repo);
  try {
    const rows = store.mirror.syncRows(remote);
    const listWait = keptOf(rows).waitUntil;
    if (listWait !== null && Date.parse(listWait) > clock().getTime()) return { ok: false, cannot: "too_soon", why: `the remote asked for a wait until ${listWait}` };
    const read = await readItem({ repo, ask, kind: "pull_request", number, now: clock() });
    if (!read.ok) return { ok: false, cannot: read.cannot, why: read.why };
    if (read.gone) return { ok: false, cannot: "gone", why: `${remote} has no pull request ${number}` };
    const pullRequest = read.item as RemotePullRequest;
    const changes = { issues: [], comments: [], milestones: [], pullRequests: [pullRequest] };
    const folder = new Folder(store, path, false, settingsOf(readSettings(store), path));
    const held = store.mirror.findMirrored("pull_request", pullRequest.remoteId);
    const detailsRow = rows.find((row) => row.list === DETAILS_ROW);
    // A merge or close an earlier ask missed is still owed its account: the row's close is carried
    // into this fold's entry, so settle names it on a good answer and a miss keeps it.
    const kept = missedOf(detailsRow).find((each) => each.remoteId === pullRequest.remoteId);
    // A held pull request is asked for before the fold, so the event that merges or closes it names who did.
    const closing = held !== null && held.state !== pullRequest.state && pullRequest.state !== "open";
    const entry: DetailsWanted = { kind: "pull_request", remoteId: pullRequest.remoteId, close: closing || kept?.close === true };
    const wanted = held === null ? { beforeFold: [], afterFold: [entry] } : { beforeFold: [entry], afterFold: [] };
    const askFor = detailsAsker(store, repo, ask, detailsRow, clock);
    const first = await askFor(wanted.beforeFold.map((each) => each.remoteId));
    store.transaction(() => {
      folder.fold(changes, first.found);
      keepFailedChecksToAsk({ store, remote, wanted: [pullRequest.remoteId], poll: false, now: clock() });
      oweComments(store, remote, folder, keptOf(rows));
    });
    await folder.closeSettledIssues(options.issueWriter);
    // Passed as missed before, as a poll passes the row's entry, so settle sees it; it is asked
    // before the fold already, so this asks the remote nothing more.
    const missedBefore = held !== null && kept !== undefined ? [entry] : [];
    const { found: details } = await askAfterFold(store, remote, folder, wanted, first, missedBefore, detailsRow, askFor, clock);
    await askFailedChecks({ store, repo, ask, wanted: [pullRequest.remoteId], details, poll: false, baseBranch: baseIfNamed(options.baseBranch ?? (() => null)), clock });
    await askQueueFailures({ store, repo, ask, details, poll: false, clock });
    await askFailures({ store, repo, ask, pullRequest: pullRequest.remoteId, clock });
    return { ok: true, state: pullRequest.state };
  } catch (error) {
    return { ok: false, cannot: "failed", why: error instanceof Error ? error.message : String(error) };
  }
}

/** The longest a request waits for one issue asked for by name. */
export const LOOKUP_WAIT_MS = 5_000;

type LookupOptions = { askFor?: (repoDir: string, stop: AbortSignal) => Ask; now?: () => Date; waitMs?: number };

/**
 * Brings one issue the record lacks in from its remote, as a poll's fold and details step do. It
 * touches no list's kept place, tag or floor, so the next poll reads all it would have. A second
 * lookup of the same issue while one runs waits for that one.
 */
export function remoteIssueReader(options: LookupOptions = {}): RemoteIssueReader {
  const running = new Map<string, Promise<string | null>>();
  return (store, lookup) => {
    const key = `${store.folder} ${remoteName(lookup.remote)}#${lookup.number}`.toLowerCase();
    let found = running.get(key);
    if (found === undefined) {
      found = lookUpWithin(store, lookup, options).finally(() => running.delete(key));
      running.set(key, found);
    }
    return found;
  };
}

/** The lookup, given up after the wait: its `gh` is stopped, and what it had not folded is left to the poll. */
async function lookUpWithin(store: Store, lookup: RemoteIssueLookup, options: LookupOptions): Promise<string | null> {
  const stop = new AbortController();
  const waitMs = options.waitMs ?? LOOKUP_WAIT_MS;
  const asked = `tmb asked ${remoteName(lookup.remote)} for issue ${lookup.number}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((resolve) => {
    timer = setTimeout(() => {
      stop.abort();
      resolve(`the remote did not answer within ${waitMs} ms`);
    }, waitMs);
  });
  try {
    const ask = (options.askFor ?? askThroughGh)(lookup.repo.dir, stop.signal);
    const why = await Promise.race([lookUp(store, lookup, ask, options.now ?? (() => new Date())), late]);
    return why === null ? null : `${asked}: ${why}.`;
  } catch (error) {
    return `${asked}: ${error instanceof Error ? error.message : String(error)}.`;
  } finally {
    clearTimeout(timer);
  }
}

async function lookUp(store: Store, { repo, remote: target, number, openOnly }: RemoteIssueLookup, ask: Ask, clock: () => Date): Promise<string | null> {
  const remote = remoteName(target);
  const rows = store.mirror.syncRows(remote);
  const wait = keptOf(rows).waitUntil;
  if (wait !== null && Date.parse(wait) > clock().getTime()) return `the remote asked for a wait until ${wait}`;
  const began = readBegins(clock);
  const read = await readItem({ repo: target, ask, kind: "issue", number, now: clock() });
  if (!read.ok) return read.why;
  if (read.gone) return "the remote has no issue of that number (a pull request is not an issue)";
  const issue = read.item as RemoteIssue;
  if (issue.remote.toLowerCase() !== remote.toLowerCase()) return `that issue moved to ${issue.remote}`;
  const settings = settingsOf(readSettings(store), repo.path);
  if (openOnly && issue.state === "closed") return "it is closed, and issue sync copies open issues only";
  if (syncOf(settings).issues.state === "closed" && issue.state === "open") return "it is open, and issue sync copies closed issues only";
  store.mirror.remoteOf(syncerActor(null), remote, repo.path);
  const folder = new Folder(store, repo.path, openOnly, settings, began);
  folder.remote = remote;
  folder.takeAnyway(issue.remoteId);
  store.transaction(() => {
    folder.fold({ issues: [issue], comments: [], milestones: [], pullRequests: [] });
    oweComments(store, remote, folder, keptOf(rows));
  });
  const entry: DetailsWanted = { kind: "issue", remoteId: issue.remoteId, close: false };
  const detailsRow = rows.find((row) => row.list === DETAILS_ROW);
  const askDetails = detailsAsker(store, target, ask, detailsRow, clock);
  let linked: string[] = [];
  const askFor = async (ids: readonly string[]): Promise<DetailsAnswer> => {
    const answer = await askDetails(ids);
    const details = answer.found.get(issue.remoteId);
    if (details !== undefined) linked = [...(details.blockedBy ?? []), ...[details.parent, details.duplicateOf].filter((one) => typeof one === "string")];
    return answer;
  };
  await askAfterFold(store, remote, folder, { beforeFold: [], afterFold: [entry] }, notAsked([], null), [], detailsRow, askFor, clock);
  if (!isWaiting(store, remote, clock)) keepWaitOn(store, remote, "issues", await remoteEditSettler({ store, repo: target, ask, folder, clock })());
  // A parent, a blocker or a duplicated issue the record lacks may come with the next poll, which then asks once more and links it.
  if (linked.some((remoteId) => store.mirror.findMirrored("issue", remoteId) === null)) {
    const row = store.mirror.syncRows(remote).find((each) => each.list === DETAILS_ROW) ?? emptySyncRow(remote, DETAILS_ROW);
    store.mirror.putSyncRow({ ...row, resume: JSON.stringify(mergeWanted([...missedOf(row), entry])) });
  }
  return null;
}

/**
 * The batched ask as one remote's fold makes it: nothing asked for no ids, and every id missed
 * while the details row keeps a wait from the remote. A wait on that row holds back only the
 * batched ask, never the lists. `history` comes along with the first that is answered.
 */
function detailsAsker(store: Store, repo: Repo, ask: Ask, detailsRow: SyncRow | undefined, clock: () => Date, linkState = false, history?: HistoryAlong): (ids: readonly string[]) => Promise<DetailsAnswer> {
  const detailsWait = detailsRow?.waitUntil != null && Date.parse(detailsRow.waitUntil) > clock().getTime() ? detailsRow.waitUntil : null;
  return async (ids) =>
    ids.length === 0 ? notAsked([], null)
    : detailsWait !== null ? notAsked(ids, { cannot: "too_soon", why: `the remote asked for a wait until ${detailsWait}`, waitUntil: detailsWait })
    : readDetailsInScope(store, { repo, ask, ids, now: clock(), linkState, history });
}

/**
 * The details step after a fold: asks what only a new item needs, and what an earlier ask missed,
 * settles the answer into the rows the fold wrote, and keeps what it missed on the details row.
 * The items are kept as missed before the ask, so a run given up during it asks for them next time.
 * Returns how both asks ended. `inTurn` are pull requests asked along as no change was seen, last in the ask: one missed
 * is not kept, since its turn comes again.
 */
async function askAfterFold(
  store: Store,
  remote: string,
  folder: Folder,
  wanted: { beforeFold: DetailsWanted[]; afterFold: DetailsWanted[] },
  first: DetailsAnswer,
  missedBefore: readonly DetailsWanted[],
  detailsRow: SyncRow | undefined,
  askFor: (ids: readonly string[]) => Promise<DetailsAnswer>,
  clock: () => Date,
  inTurn: readonly string[] = [],
): Promise<DetailsAnswer> {
  // Then what only a new item needs, and what an earlier ask missed. They are kept as missed
  // before the ask, so a poll given up during it asks for them at the next one.
  const askedFirst = new Set(wanted.beforeFold.map((entry) => entry.remoteId));
  const later = [...wanted.afterFold, ...missedBefore.filter((entry) => !askedFirst.has(entry.remoteId))];
  const missedFirst = new Set(first.missed);
  // A missed item asked again before the fold keeps its earlier close, so the merge is named.
  const asking = [...wanted.beforeFold, ...later, ...missedBefore];
  // What the row holds that this run does not ask for stays, with its close, as keepDetails keeps
  // it after the ask, so a listener's fold never wipes what a poll missed. The items are merged in
  // rather than passed as missedBefore, so a listener never asks the remote for them; a poll passes
  // every item the row holds as missedBefore, so for it this adds nothing.
  const askingIds = new Set(asking.map((entry) => entry.remoteId));
  const heldBefore = afterAsking(missedOf(store.mirror.syncRows(remote).find((each) => each.list === DETAILS_ROW)), askingIds);
  const pending = mergeWanted([...heldBefore, ...asking.filter((entry) => missedFirst.has(entry.remoteId) || !askedFirst.has(entry.remoteId))]);
  if (later.length > 0) store.mirror.putSyncRow({ ...(detailsRow ?? emptySyncRow(remote, DETAILS_ROW)), resume: JSON.stringify(pending), claimedBy: null, claimUntil: null });
  const laterIds = [...later.map((entry) => entry.remoteId), ...inTurn];
  const second = first.failure !== null ? notAsked(laterIds, null) : await askFor(laterIds);
  const found = new Map([...first.found, ...second.found]);
  folder.settle([...wanted.afterFold, ...missedBefore, ...inTurn.map((remoteId): DetailsWanted => ({ kind: "pull_request", remoteId, close: false }))], found);
  const details: DetailsAnswer = {
    found,
    missed: [...first.missed, ...second.missed],
    requests: first.requests + second.requests,
    failure: second.failure ?? first.failure,
    rejected: [...first.rejected, ...second.rejected],
  };
  const row = store.mirror.syncRows(remote).find((each) => each.list === DETAILS_ROW);
  keepDetails(store, remote, row, asking, details, iso(clock()));
  return details;
}

/** The remote ids of the pull requests among the items the batched ask is for. */
const pullRequestIds = (entries: readonly DetailsWanted[]): string[] => entries.filter((entry) => entry.kind === "pull_request").map((entry) => entry.remoteId);

/** A batched ask not made: every id missed, with why, or none when there was nothing to ask. */
function notAsked(ids: readonly string[], failure: DetailsAnswer["failure"]): DetailsAnswer {
  return { found: new Map(), missed: [...ids], requests: 0, failure, rejected: [] };
}

/** The lists of comments, and the lists of the rows a comment sits under. */
const COMMENT_LISTS: readonly string[] = ["comments", "review_comments"];
const PARENT_LISTS: readonly ListName[] = ["issues", "pull_requests"];

/** Why a lookup the remote refused stopped a poll's gone-checks, with the wait it asked for. */
type Refusal = { cannot: Cannot; why: string; waitUntil: string | null };

/**
 * Keeps where each list's read stopped, once its changes are folded. A failed fold keeps the old
 * place, so the next read asks again; so do the comment lists while issues or pull requests were
 * cut short, as a comment whose issue or pull request is not in the record yet comes again with
 * the next read, not never. A list in `resetLists` was read from the start, so its old place is
 * the start. `commentSkipped`: a read of the comment lists alone skipped a comment, as one whose
 * issue is not held yet, so they keep their old place and the next whole read finds it. A lookup `refused` after the fold keeps the lists' places and its error. With a wait,
 * that wait holds the next read back and the poll counts neither as synced nor as a full pass; with
 * none, the poll counts as both, so the next one reads from the kept places, not the start. A list
 * of the full pass read from the start by itself, for the first time or in `resetLists`, takes the
 * other lists' last full pass, so it neither reads as forgotten nor moves the next weekly one.
 */
function keepLists(
  store: Store,
  remote: string,
  byList: ReadonlyMap<string, SyncRow>,
  lists: readonly ListName[],
  commentSkipped: boolean,
  answer: Extract<ReadAnswer, { ok: true }>,
  lastError: string | null,
  refused: Refusal | null,
  resetLists: readonly ListName[],
  fullPassAt: string | null,
  floor: string,
  finished: string,
  claimedBy: string | null,
): void {
  const lastPass = lastFullPass([...byList.values()]);
  for (const list of lists) {
    const row = byList.get(list) ?? emptySyncRow(remote, list);
    const readAlone = FULL_PASS_LISTS.includes(list) && (row.syncedAt === null || resetLists.includes(list));
    const keepOld = lastError !== null || (COMMENT_LISTS.includes(list) && (commentSkipped || PARENT_LISTS.some((parent) => answer.incomplete.includes(parent))));
    const old = resetLists.includes(list) ? { tag: null, since: null, resume: null } : { tag: row.tag, since: row.since, resume: row.resume };
    const next = keepOld ? old : (answer.keep.lists[list] ?? { tag: null, since: null });
    const ok = lastError === null && (refused === null || refused.waitUntil === null);
    store.mirror.putSyncRow({
      ...row,
      tag: next.tag,
      since: next.since,
      resume: next.resume ?? null,
      syncedAt: ok ? finished : row.syncedAt,
      fullPassAt: ok ? (fullPassAt ?? row.fullPassAt ?? (readAlone ? lastPass : null)) : row.fullPassAt,
      waitUntil: laterWait(answer.keep.waitUntil, refused?.waitUntil ?? null),
      claimedBy,
      claimUntil: floor,
      lastError: lastError ?? (refused === null ? null : `${refused.cannot}: ${refused.why}`),
    });
  }
}

/**
 * Why the last poll could not read the remote, from the rows of the `lists` it polls, as `<reason>: <text>`; null when
 * it read them. A poll that read them and was then refused one ask keeps that error too, but its lists were
 * synced no earlier than the floor it left began. A later poll's claim moves that floor, so a refused lookup, asked only
 * after the lists were read, is told by its own words. One list's own read, such as the listener's, is no poll.
 */
export function unreadReason(rows: readonly SyncRow[], lists: readonly ListName[]): string | null {
  const polled = lists.map((list) => rows.find((row) => row.list === list));
  const unread = (row: SyncRow | undefined): boolean =>
    row !== undefined && row.lastError !== null && !(row.waitUntil === null && REFUSED_LOOKUP.test(row.lastError)) && (row.syncedAt === null || row.claimUntil === null || Date.parse(row.syncedAt) < Date.parse(row.claimUntil) - FLOOR_MS);
  return polled.length > 0 && polled.every(unread) ? polled[0]!.lastError : null;
}

/**
 * Keeps what the batched ask missed, with its error and wait, on its own sync_state row, so a
 * failed or held ask never undoes the fold and the next read asks again. An id the remote rejected
 * even alone is not kept: its error names it. An item the row holds that this poll did not ask
 * for, kept by another poll meanwhile, stays. A remote that never had an item to ask after the
 * fold, nor missed one, gets no row.
 */
function keepDetails(store: Store, remote: string, row: SyncRow | undefined, asking: readonly DetailsWanted[], details: DetailsAnswer, at: string): void {
  const unanswered = new Set(details.missed);
  const asked = new Set(asking.map((entry) => entry.remoteId));
  const missed = mergeWanted([...afterAsking(missedOf(row), asked), ...asking.filter((entry) => unanswered.has(entry.remoteId))]);
  const failure = details.failure;
  if (row === undefined && missed.length === 0 && details.rejected.length === 0 && failure === null) return;
  const errors = [
    ...(failure === null ? [] : [`${failure.cannot}: ${failure.why}`]),
    ...details.rejected.map((entry) => `failed: the remote rejected ${entry.id}: ${entry.why}`),
  ];
  store.mirror.putSyncRow({
    ...(row ?? emptySyncRow(remote, DETAILS_ROW)),
    resume: missed.length === 0 ? null : JSON.stringify(missed),
    syncedAt: failure === null ? at : (row?.syncedAt ?? null),
    // With nothing asked, a wait kept for another ask of this row stands.
    waitUntil: failure?.waitUntil ?? (asking.length === 0 ? (row?.waitUntil ?? null) : null),
    // The floor is kept on the lists' rows only, so a poll given up during this ask leaves none.
    claimedBy: null,
    claimUntil: null,
    lastError: errors.length === 0 ? null : errors.join("; ").slice(0, 1000),
  });
}

/**
 * After a whole read of `lists`, the held rows the remote no longer listed: each issue and pull request is asked
 * for directly, since only that tells deleted from moved, up to GONE_CHECKS_MAX a poll. One moved
 * under the same remote id is moved in place; one that came back under a new id is marked gone and
 * the answer held as its own row, an issue's linked to the old as its duplicate. A milestone
 * missing from the whole list is gone. When only the open issues were read, a held closed issue is
 * not looked for, and one held open that is there and closed takes its close. A lookup the remote
 * refuses with a wait ends the checks and is returned with that wait. One refused with no wait, such
 * as a 500, skips only that item, and the first such refusal is returned once the checks end, so its
 * error is kept. Null when none was refused.
 */
async function checkGone(store: Store, folder: Folder, repo: Repo, remote: string, ask: Ask, lists: readonly ListName[], answer: Extract<ReadAnswer, { ok: true }>, at: string, openOnly: boolean): Promise<Refusal | null> {
  const seen = new Set([...answer.issues, ...answer.pullRequests, ...answer.milestones].map((item) => item.remoteId));
  for (const milestone of lists.includes("milestones") ? store.mirror.presentMirrored("milestone", remote) : []) {
    if (!seen.has(milestone.remoteId)) folder.markGone("milestone", milestone.id, at);
  }
  let asked = 0;
  let skipped: Refusal | null = null;
  for (const kind of ["issue", "pull_request"] as const) {
    if (!lists.includes(`${kind}s`)) continue;
    for (const held of store.mirror.presentMirrored(kind, remote)) {
      if (seen.has(held.remoteId) || (openOnly && kind === "issue" && held.state !== "open")) continue;
      const number = numberInUrl(held.url);
      if (number === null || asked >= GONE_CHECKS_MAX) continue;
      asked += 1;
      const item = await readItem({ repo, ask, kind, number });
      if (!item.ok) {
        const refusal: Refusal = { cannot: item.cannot, why: `${LOOKUP_OF} ${kind} ${number}: ${item.why}`, waitUntil: item.waitUntil };
        // A wait ends the checks: the rest would be refused too, and its wait is the poll's. With no
        // wait, holding the full pass back would re-read every list from the start each poll.
        if (refusal.waitUntil !== null) return refusal;
        skipped ??= refusal;
        continue;
      }
      if (item.gone) folder.markGone(kind, held.id, at);
      else if (item.item.remote !== remote && item.item.remoteId !== held.remoteId) takeOwing(store, remote, folder, () => folder.replaced(kind, held.id, item.item, at));
      else if (item.item.remote !== remote) folder.moved(kind, held.id, item.item);
      else if (kind === "issue") folder.fold({ issues: [item.item as RemoteIssue], comments: [], pullRequests: [], milestones: [] });
    }
  }
  return skipped;
}

/** How often a trigger looks whether another process's poll has ended. */
const CLAIM_CHECK_MS = 100;

/** Whether a poll holds a live claim on one of the lists: a finished poll's floor names no holder. */
const isClaimed = (rows: readonly SyncRow[], now: number): boolean =>
  rows.some((row) => (LISTS as readonly string[]).includes(row.list) && row.claimedBy !== null && row.claimUntil !== null && Date.parse(row.claimUntil) > now);

/** The synced lists a session start's brief rests on: the issues and pull requests, or every one of `lists` with neither synced. */
const briefLists = (lists: readonly ListName[]): readonly ListName[] => {
  const state = lists.filter((list) => list === "issues" || list === "pull_requests");
  return state.length > 0 ? state : lists;
};

/** How old a brief from the record is: when the least recently read of the lists it rests on was read; null when one of them never was. */
export function briefSyncedAt(rows: readonly SyncRow[], lists: readonly ListName[]): string | null {
  const read = briefLists(lists).map((list) => rows.find((row) => row.list === list)?.syncedAt ?? null);
  return read.includes(null) ? null : (read.sort()[0] ?? null);
}

/**
 * Whether a poll of `lists` runs at `now`, or can start: another process holds the claim on a list the brief rests
 * on, or no list's claim, floor or wait holds the next poll back. The listener's claim on the comments is no poll.
 */
export function pollRunsOrIsDue(rows: readonly SyncRow[], lists: readonly ListName[], now: Date): boolean {
  if (lists.length === 0) return false;
  const later = (at: string | null): boolean => at !== null && Date.parse(at) > now.getTime();
  const rowsOf = (names: readonly string[]): SyncRow[] => rows.filter((row) => names.includes(row.list));
  return isClaimed(rowsOf(briefLists(lists)), now.getTime()) || !rowsOf(lists).some((row) => later(row.waitUntil) || later(row.claimUntil));
}

/** Resolves once no other process's poll holds a claim on the lists of `remotes`; a claim whose process died runs out by itself. */
async function otherPollsEnd(projectDir: string, remotes: readonly string[]): Promise<void> {
  if (remotes.length === 0) return;
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return;
  try {
    while (remotes.some((remote) => isClaimed(opened.store.mirror.syncRows(remote), Date.now()))) {
      // The wait alone keeps no process alive once its session is gone.
      await new Promise<void>((resolve) => void setTimeout(resolve, CLAIM_CHECK_MS).unref());
    }
  } finally {
    opened.store.close();
  }
}

/**
 * Runs polls for one process at most one at a time and no more often than the floor, so a trigger
 * on every read of the record asks the remote nothing between polls. Each trigger returns the poll in flight,
 * its own or the one another process holds the claim for; a finished poll's floor is not waited for.
 * A poll held back by the record's floor or another session's claim is tried again once that ends:
 * a session started inside another's floor must not add a floor of its own (trustmybot/tmb#513).
 */
export function syncTrigger(options: SyncOptions = {}): (projectDir: string) => Promise<void> {
  let running: Promise<void> | null = null;
  let nextAt = 0;
  /** The remotes of the last try, whose claims another process may hold. */
  let remotes: string[] = [];
  const poll = async (projectDir: string): Promise<void> => {
    if (Date.now() < nextAt) return;
    try {
      const outcomes = await syncProject(projectDir, options);
      remotes = outcomes.flatMap((outcome) => outcome.remote ?? []);
      // The soonest any repo may be read again: a held one when its hold ends, any other a floor from now.
      const floor = Date.now() + FLOOR_MS;
      nextAt = Math.min(floor, ...outcomes.map((outcome) => (!outcome.ok && outcome.cannot === "held" ? Date.parse(outcome.until) || floor : floor)));
    } catch {
      nextAt = Date.now() + FLOOR_MS;
    }
  };
  return (projectDir) => {
    running ??= poll(projectDir)
      .then(() => otherPollsEnd(projectDir, remotes))
      // The record answers as it is.
      .catch(() => undefined)
      .finally(() => {
        running = null;
      });
    return running;
  };
}
