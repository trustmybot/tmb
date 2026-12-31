// The session listener (trustmybot/tmb#70; TRAJECTORY.md "The listener lives only while a session
// is open"): while a session is open, one process per project waits for the remote's events on the
// open pull requests of tmb's own feature branches and tasks, and each event makes the syncer ask
// about that pull request at once. It lives only on a lease an open session's hook renews, and for
// 24 hours at most, unless a comment may wake an idle session (`wake_from`): then it stays for as
// long as a planner session is open. Its state is the `listener` row of the origin remote's sync_state.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import {
  type ActivityProbe,
  type BotobServiceProvider,
  emptySyncRow,
  githubRepoOf,
  isCompiledEntry,
  NewerRecordError,
  issueRemoteOf,
  issueRepoOf,
  plannerSessionsNow,
  type ProjectConnections,
  reposByValue,
  type Settings,
  settingsSynced,
  signsOf,
  syncerRuns,
  syncOf,
  openProjectStore,
  PROJECT_DIR_NAME,
  readSettings,
  repoDirOf,
  type SessionWakers,
  type Store,
  type SyncRow,
  wakeForComments,
  withoutSessionMarkers,
  type WokenFor,
  workingRepos,
  workspaceRepos,
} from "../engine/index.ts";
import { type Repo, remoteName } from "./github.ts";
import { FLOOR_MS } from "./reader.ts";
import { baseBranchOf, foldPullRequest, listsSynced, type PullRequestFold, type SyncOutcome, syncProject } from "./sync.ts";
import { remoteIssueWriter } from "./writer.ts";
import { type Ask, askThroughGh } from "./transport.ts";

/** The sync_state row of the session listener, on the origin remote. */
export const LISTENER_ROW = "listener";
/** The longest a listener runs on its subscriptions: the remote's expire after 24 hours. */
export const LISTENER_MAX_MS = 24 * 60 * 60_000;
/** How often a running listener re-reads its row and the record. */
export const LISTENER_CHECK_MS = 60_000;
/** The listener's log, in the project's .tmb folder: its stdout and stderr, so the spawner holds neither. */
export const LISTENER_LOG = "listener.log";
/** The lists a running listener also reads every FLOOR_MS: the issue and pull request conversations, not their state. */
export const LISTENED_COMMENT_LISTS = ["comments", "review_comments"] as const;
/** The events a listener subscribes to: a merge or a close, a review, a finished check suite. */
export const LISTENED_EVENTS = [
  "com.github.pull_request.state.changed.v1",
  "com.github.pull_request.review.submitted.v1",
  "com.github.pull_request.check_suite.status.changed.v1",
] as const;

/** Starts `command` detached in `cwd`, its output to `logFile`; returns its pid, or null when it did not start. */
export type SpawnListener = (command: readonly string[], options: { cwd: string; logFile: string; env?: NodeJS.ProcessEnv }) => number | null;

export type ListenerControlOptions = {
  /** How long a start or a renew holds the lease; the host adapter names it. */
  leaseMs: number;
  now?: () => Date;
  /** How the listener process is started; detached, through the OS, unless a test stands in. */
  spawn?: SpawnListener;
  /** The command of the build running the hook, never the installed file the wiring names; this process's own command unless the caller names it. */
  command?: readonly string[];
  /** Whether a process on this machine is alive; the OS's answer unless a test stands in. */
  alive?: (pid: number) => boolean;
  /** The version of the build running the hook; a listener of an older one is replaced. Without it none is. */
  build?: string;
  /** How a replaced listener is asked to stop; SIGTERM unless a test stands in. */
  kill?: (pid: number) => void;
  /** A process's command line, which tells whether it is a listener; `ps` unless a test stands in. */
  commandOf?: (pid: number) => string | null;
};

/** What a start or a renew did: started a listener, renewed a live one, or why it did neither. */
export type ListenerStart =
  | { started: true; pid: number }
  | { started: false; why: "renewed" | "off" | "not_github" | "no_record" | "failed" | "last_failed"; detail: string };

/** How a listener ended: its lease ran out, its claim was taken or cleared, its 24 hours ran out, no child could run, it was stopped, or it never had anything to do. */
export type ListenerEnd = "lease" | "claim" | "max_age" | "no_child" | "stopped" | "off" | "not_github" | "no_record";

/** What one `gh event listen` child reports: an event line on stdout, a status line on stderr, and its end with why. */
export type GhListenHandlers = { event(line: string): void; status(line: string): void; exit(code: number | null, why: string): void };

/** Runs one `gh event listen` child with these arguments; `kill` ends it. */
export type GhListen = (args: readonly string[], cwd: string, on: GhListenHandlers) => { kill(): void };

export type RunListenerOptions = {
  /** How each `gh event listen` child runs; the user's own gh unless a test stands in. */
  gh?: GhListen;
  /** How a repo's remote is asked about a pull request; the user's own gh unless a test records the answers. */
  askFor?: (repoDir: string) => Ask;
  /** How the comment lists are read, one repo after another; syncProject on those two lists through askFor unless a test records the reads. */
  readComments?: (projectDir: string) => Promise<readonly SyncOutcome[]>;
  now?: () => Date;
  /** Calls `tick` every `ms` until the returned stop is called; setInterval unless a test drives the ticks. */
  every?: (ms: number, tick: () => void) => () => void;
  /** How often the row and the record are re-read; LISTENER_CHECK_MS unless a test shortens it. */
  checkMs?: number;
  /** The listener's own id, as its row's claimed_by names it; this process's unless a test names one. */
  id?: string;
  /** What tells which sessions are open, read only while `wake_from` may keep the listener or a comment may wake a session; a recent event in the record when left out. */
  signs?: { activity?: ActivityProbe; connections?: ProjectConnections };
  /** The commands that wake a host's idle session; without them only a session whose host watches a wake file is woken. */
  wakers?: SessionWakers;
  /** Delivers the wakes of the sessions bound in BoToB, while the project has that on; without it each is woken by its host's own way. */
  botob?: BotobServiceProvider;
  /** Ends the listener when it aborts, as a termination signal does. */
  signal?: AbortSignal;
  /** Where the listener says what it did, one line at a time. */
  log?: (line: string) => void;
};

const iso = (date: Date): string => date.toISOString();

/** A listener's id: its pid and its machine, so a pid is only looked up on the machine that has it. */
export const listenerId = (pid: number, host: string = os.hostname()): string => `${pid}@${host}`;

/** The pid and machine a listener id names, or null for an id that is not a listener's. */
function parseListenerId(id: string | null): { pid: number; host: string } | null {
  const found = id === null ? null : /^(\d+)@(.+)$/.exec(id);
  return found === null ? null : { pid: Number(found[1]), host: found[2]! };
}

/** Whether the process is alive, by the OS: a pid that exists but is not ours to signal is alive too. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Whether the row shows a live listener: a claim whose lease has not run out, held by a process
 * that is alive. A process on another machine cannot be looked up, so its lease alone decides.
 */
export function listenerRuns(row: SyncRow | undefined, now: Date, alive: (pid: number) => boolean = processAlive): boolean {
  if (row === undefined || row.claimUntil === null || Date.parse(row.claimUntil) <= now.getTime()) return false;
  const holder = parseListenerId(row.claimedBy);
  if (holder === null) return false;
  return holder.host !== os.hostname() || alive(holder.pid);
}

/** The command that runs this tmb: the executable, plus the entry file when run from source. */
function ownCommand(): string[] {
  const main = process.argv[1] ?? "";
  return main === "" || isCompiledEntry(main) ? [process.execPath] : [process.execPath, main];
}

/** Starts a command of tmb's, such as the listener or the price copy, detached and unref'd, its stdout and stderr to the log file, so this process holds neither. */
export const spawnDetached: SpawnListener = (command, { cwd, logFile, env }) => {
  mkdirSync(path.dirname(logFile), { recursive: true });
  const out = openSync(logFile, "a");
  try {
    const child = spawn(command[0]!, command.slice(1), { cwd, env, detached: true, stdio: ["ignore", out, out] });
    // A command that cannot start reports it here; the row's missing pid already says so.
    child.on("error", () => undefined);
    child.unref();
    return child.pid ?? null;
  } finally {
    closeSync(out);
  }
};

/** Runs `work` on the project's record; null when the project has none. */
function withProjectStore<T>(projectDir: string, work: (store: Store) => T): T | null {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return null;
  try {
    return work(opened.store);
  } finally {
    opened.store.close();
  }
}

const pullRequestsSynced = (settings: Settings): boolean => syncOf(settings).pull_requests.enabled;

const commentsSynced = (settings: Settings): boolean => listsSynced(settings, LISTENED_COMMENT_LISTS).length > 0;

/** Whether a comment may wake an idle session: `wake_from` names someone, and some repo's comments are read. */
const commentsMayWake = (settings: Settings): boolean => (settings.wake_from ?? []).length > 0 && reposByValue(settings, commentsSynced).has(true);

/** The origin remote whose sync_state keeps the listener's row, or why the project has no listener. */
function listenerRemote(store: Store, projectDir: string): { remote: string } | { why: "off" | "not_github"; detail: string } {
  const settings = readSettings(store);
  // The one listener follows every repo's pull requests, so it is off only when no repo has them on and no comment may wake a session.
  if (!reposByValue(settings, syncerRuns).has(true)) return { why: "off", detail: "sync is off" };
  if (!reposByValue(settings, pullRequestsSynced).has(true) && !commentsMayWake(settings)) return { why: "off", detail: "pull requests are not synced" };
  const origin = githubRepoOf(projectDir);
  if (origin === null) return { why: "not_github", detail: "origin names no GitHub repository" };
  return { remote: remoteName(origin) };
}

/** The length of the lease the last hook gave, which the listener's row keeps in `resume`; null when it holds none. */
function leaseLengthOf(row: SyncRow): number | null {
  const length = Number(row.resume);
  return length > 0 ? length : null;
}

/** The build and the listener a row's `tag` names, together: a build from before it names none and keeps the column when it starts its own, which the listener named then tells. */
const buildTag = (build: string, holder: string): string => `${build} ${holder}`;

/** The version of the build that runs the row's listener; null when the row names none for it, as an older build's. */
function buildOf(row: SyncRow): string | null {
  const [build, holder] = row.tag?.split(" ") ?? [];
  return build !== undefined && holder === row.claimedBy ? build : null;
}

/**
 * Whether a hook of `build` replaces the running listener: only when its version is the newer one, by semantic-version
 * order, so the hooks of two builds, such as a session's from before an update and one's from after, never replace each
 * other's in turn. A row that names no build is older than any; a version that is none replaces nothing.
 */
function replaces(build: string | undefined, row: SyncRow): boolean {
  if (build === undefined) return false;
  const running = buildOf(row);
  try {
    return running === null || Bun.semver.order(build, running) > 0;
  } catch {
    return false;
  }
}

const listenerRowOf = (store: Store, remote: string): SyncRow | undefined => store.mirror.syncRows(remote).find((row) => row.list === LISTENER_ROW);

/**
 * Starts the project's listener when none is running: when the row shows a live listener, only
 * its lease moves, unless an older build runs it: that one is stopped and replaced. Otherwise `tmb sync listen` is spawned detached, with the command of the build
 * running the hook and this process's environment without the markers of its session, and the row names its pid, its lease and when it started. Nothing starts while sync
 * is off or origin is not on GitHub. Never throws.
 */
export function startListener(projectDir: string, options: ListenerControlOptions): ListenerStart {
  try {
    const answer = withProjectStore(projectDir, (store): ListenerStart => {
      const where = listenerRemote(store, projectDir);
      if (!("remote" in where)) return { started: false, why: where.why, detail: where.detail };
      const now = (options.now ?? (() => new Date()))();
      const lease = iso(new Date(now.getTime() + options.leaseMs));
      const row = listenerRowOf(store, where.remote);
      const running = listenerRuns(row, now, options.alive);
      if (running && !replaces(options.build, row!)) {
        store.mirror.putSyncRow({ ...row!, claimUntil: lease, resume: String(options.leaseMs) });
        return { started: false, why: "renewed", detail: `${row!.claimedBy} holds the lease until ${lease}` };
      }
      if (running) signalHolder(row!, options);
      const command = [...(options.command ?? ownCommand()), "sync", "listen"];
      const logFile = path.join(projectDir, PROJECT_DIR_NAME, LISTENER_LOG);
      let pid: number | null;
      let why = "it gave no pid";
      try {
        pid = (options.spawn ?? spawnDetached)(command, { cwd: projectDir, logFile, env: withoutSessionMarkers(process.env) });
      } catch (error) {
        pid = null;
        why = error instanceof Error ? error.message : String(error);
      }
      const base = row ?? emptySyncRow(where.remote, LISTENER_ROW);
      if (pid === null) {
        const failed = `could not start ${command.join(" ")}: ${why}`.slice(0, 1000);
        store.mirror.putSyncRow({ ...base, claimedBy: null, claimUntil: null, syncedAt: iso(now), lastError: failed });
        return { started: false, why: "failed", detail: failed };
      }
      const holder = listenerId(pid);
      store.mirror.putSyncRow({ ...base, tag: options.build === undefined ? null : buildTag(options.build, holder), claimedBy: holder, claimUntil: lease, resume: String(options.leaseMs), syncedAt: iso(now), waitUntil: null, lastError: null });
      return { started: true, pid };
    });
    return answer ?? { started: false, why: "no_record", detail: "the project has no record" };
  } catch (error) {
    return { started: false, why: "failed", detail: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Moves the listener's lease to now + leaseMs; when no live listener holds the row, starts one,
 * exactly as startListener does. Only an open session's hook calls it. Never throws.
 *
 * A listener whose last run or start failed (its row has last_error and no live claim) is not
 * restarted by a renew: only a start hook tries again. This is the planner's call on
 * trustmybot/tmb#70, so a missing gh or an account outside the preview does not spawn a process
 * on every tool call. While a comment may wake a session, a renew restarts it, as it then stays up
 * for the comments alone; one that failed again waits FLOOR_MS from its last start, for the same reason.
 */
export function renewListener(projectDir: string, options: ListenerControlOptions): ListenerStart {
  try {
    const heldBack = withProjectStore(projectDir, (store): ListenerStart | null => {
      const where = listenerRemote(store, projectDir);
      if (!("remote" in where)) return null;
      const row = listenerRowOf(store, where.remote);
      if (row?.lastError === null || row?.lastError === undefined) return null;
      const now = (options.now ?? (() => new Date()))();
      if (listenerRuns(row, now, options.alive)) return null;
      const mayWake = commentsMayWake(readSettings(store));
      if (mayWake && (row.syncedAt === null || now.getTime() - Date.parse(row.syncedAt) >= FLOOR_MS)) return null;
      return { started: false, why: "last_failed", detail: `the last listener failed (${row.lastError}); ${mayWake ? "it was started less than two minutes ago" : "only a session start tries again"}` };
    });
    if (heldBack !== null) return heldBack;
  } catch (error) {
    return { started: false, why: "failed", detail: error instanceof Error ? error.message : String(error) };
  }
  return startListener(projectDir, options);
}

/** The command line of a process on this machine; null when the OS does not say, as on Windows. */
function commandLineOf(pid: number): string | null {
  if (process.platform === "win32") return null;
  const said = spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 5_000 });
  return said.status === 0 ? said.stdout : null;
}

/** A command line that runs tmb's listener: tmb's program, or its entry file when run from source, with `sync listen`. */
const LISTENER_COMMAND = /(?:^|\/)(?:tmb[^/\s]*|src\/cli\/index\.ts) sync listen\s*$/;

type HolderSeams = Pick<ListenerControlOptions, "kill" | "alive" | "commandOf">;

/**
 * Asks the listener that holds the row to stop, when it is alive on this machine; returns whether it was signalled. A pid whose
 * process is not known to be a listener gets no signal: the system may have given it to another program, and a listener that lost its row ends by itself.
 */
function signalHolder(row: SyncRow, options: HolderSeams): boolean {
  const holder = parseListenerId(row.claimedBy);
  if (holder === null || holder.host !== os.hostname() || !(options.alive ?? processAlive)(holder.pid)) return false;
  if (!LISTENER_COMMAND.test((options.commandOf ?? commandLineOf)(holder.pid) ?? "")) return false;
  try {
    (options.kill ?? ((pid) => process.kill(pid, "SIGTERM")))(holder.pid);
    return true;
  } catch {
    // A process that ended meanwhile needs no signal.
    return false;
  }
}

/**
 * Ends the project's listener: SIGTERM to its pid when that is a listener on this machine, and its claim
 * cleared, so it exits at its next check if the signal did not reach it. The caller decides
 * whether other sessions are still open. Returns whether a live listener was signalled. Never throws.
 */
export function stopListener(projectDir: string, options: HolderSeams = {}): boolean {
  try {
    return (
      withProjectStore(projectDir, (store) => {
        // Stopped even while sync is off: one started before it was turned off still runs.
        const origin = githubRepoOf(projectDir);
        if (origin === null) return false;
        const row = listenerRowOf(store, remoteName(origin));
        if (row === undefined) return false;
        const signalled = signalHolder(row, options);
        store.mirror.putSyncRow({ ...row, claimedBy: null, claimUntil: null });
        return signalled;
      }) ?? false
    );
  } catch {
    return false;
  }
}

/** The arguments of one pull request's `gh event listen` child. */
export function listenArgs(url: string): string[] {
  return ["event", "listen", "--resource", url, "--event", LISTENED_EVENTS.join(","), "--follow"];
}

/** The user's own `gh event listen`: each stdout line an event, each stderr line a status line, and why it ended. */
export const listenThroughGh: GhListen = (args, cwd, on) => {
  const child = spawn("gh", [...args], { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GH_PROMPT_DISABLED: "1" } });
  let last = "";
  let ended = false;
  const exit = (code: number | null, why: string): void => {
    if (ended) return;
    ended = true;
    on.exit(code, why);
  };
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (line.trim() !== "") on.event(line);
  });
  createInterface({ input: child.stderr }).on("line", (line) => {
    if (line.trim() === "") return;
    last = line.trim();
    on.status(last);
  });
  child.on("error", (error: NodeJS.ErrnoException) => exit(null, error.code === "ENOENT" ? "gh is not installed" : error.message));
  child.on("close", (code, signal) => exit(code, `gh event listen ended with ${code ?? signal}${last === "" ? "" : `: ${last}`}`));
  return {
    kill: () => {
      if (!ended) child.kill("SIGTERM");
    },
  };
};

/** One pull request the listener follows: where its repo is, and its child while it runs. */
type Followed = {
  url: string;
  number: number;
  repo: Repo;
  path: string;
  dir: string;
  kill: () => void;
  asking: Promise<void> | null;
  again: boolean;
};

const PULL_REQUEST_URL = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)$/;

const sameRepo = (a: Repo, b: Repo): boolean =>
  a.host.toLowerCase() === b.host.toLowerCase() && a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();

/** The pull requests to follow: the record's open ones of tmb's own work, each with the project repo whose issue remote it is on; none of a repo whose pull requests are not synced. */
function pullRequestsToFollow(store: Store, projectDir: string): Omit<Followed, "kill" | "asking" | "again">[] {
  const settings = readSettings(store);
  const inForce = settingsSynced(projectDir, settings);
  const policies = workspaceRepos(store);
  const repos = (policies === null ? [{ path: ".", dir: projectDir }] : workingRepos(policies).map((name) => ({ path: name, dir: repoDirOf(projectDir, name) }))).flatMap((each) => {
    const name = policies === null ? null : each.path;
    const repo = pullRequestsSynced(inForce(name)) ? issueRepoOf(each.dir, issueRemoteOf(settings, name)) : null;
    return repo === null ? [] : [{ ...each, repo }];
  });
  const followed: Omit<Followed, "kill" | "asking" | "again">[] = [];
  for (const { url } of store.mirror.openPullRequestsOfOpenWork()) {
    const found = PULL_REQUEST_URL.exec(url);
    if (found === null) continue;
    const at: Repo = { host: found[1]!, owner: found[2]!, name: found[3]! };
    const repo = repos.find((each) => sameRepo(each.repo, at));
    if (repo !== undefined) followed.push({ url, number: Number(found[4]), repo: repo.repo, path: repo.path, dir: repo.dir });
  }
  return followed;
}

/**
 * The body of `tmb sync listen`. It follows the open pull requests of tmb's own feature branches
 * and tasks, one `gh event listen` child each, and on each event, and once a child is attached,
 * asks about that pull request and folds the answer as tmb's syncer. Every `checkMs` it re-reads
 * its row and the record: it exits when its lease ran out, its claim is no longer its own, issue
 * sync is off, or 24 hours after it started; a pull request opened since gets a child and one
 * closed loses its own. A child that fails or dies leaves why in the row's last_error, and is not
 * started again; when none is left running, it exits. While `wake_from` names a login, sync reads
 * comments and a planner session is open, three of these do not end it, so a comment can wake an
 * idle session: it renews its own lease, at 24 hours it subscribes afresh, and with no child left
 * it reads the comments alone. After each comment read and at each check it wakes the sessions such a comment is for. Whenever it exits, it kills its children and clears its claim.
 * Never throws.
 */
export async function runListener(projectDir: string, options: RunListenerOptions = {}): Promise<{ end: ListenerEnd; why: string }> {
  const clock = options.now ?? (() => new Date());
  const id = options.id ?? listenerId(process.pid);
  const gh = options.gh ?? listenThroughGh;
  const askFor = options.askFor ?? ((dir: string) => askThroughGh(dir));
  const log = options.log ?? (() => undefined);
  const readComments =
    options.readComments ?? ((dir: string) => syncProject(dir, { lists: LISTENED_COMMENT_LISTS, askFor, now: clock, by: id, askedToWake }));
  const checkMs = options.checkMs ?? LISTENER_CHECK_MS;
  const startedAt = clock().getTime();
  let subscribedAt = startedAt;
  // The poll that follows a session start reads the comments, so the first listener read is due a floor after it started.
  let commentsReadAt = startedAt;
  let readingComments = false;
  const children = new Map<string, Followed>();
  const failed = new Set<string>();
  const woken: WokenFor = new Map();
  const askedToWake = new Set<string>();
  /** Why the last child ended, while none runs since and only the comment reads go on. */
  let streamless: string | null = null;
  const asking = new Set<Promise<void>>();
  let remote: string | null = null;
  let ended = false;
  let stopTimer: () => void = () => undefined;
  let finish: (result: { end: ListenerEnd; why: string }) => void = () => undefined;
  const done = new Promise<{ end: ListenerEnd; why: string }>((resolve) => (finish = resolve));

  const onRow = (change: (row: SyncRow) => SyncRow | null): void => {
    if (remote === null) return;
    const at = remote;
    try {
      withProjectStore(projectDir, (store) => {
        const row = listenerRowOf(store, at);
        // Only the listener that holds the row writes it: another one may have taken it meanwhile.
        if (row === undefined || row.claimedBy !== id) return;
        const next = change(row);
        if (next !== null) store.mirror.putSyncRow(next);
      });
    } catch {
      // A row that cannot be written now is written by the next check, or runs out by itself.
    }
  };

  /** Whether a comment may wake a session now, so the listener goes on where it would end; read only there, as the signs cost a look at each session. */
  const staysToWake = (store: Store): boolean => {
    try {
      if (!commentsMayWake(readSettings(store))) return false;
      return plannerSessionsNow(store, null, signsOf(projectDir, options.signs ?? {})).open.length > 0;
    } catch (error) {
      log(`open sessions not read: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  };

  /** Wakes the sessions that comments by a login in `wake_from` are for. An error is logged by its name alone, so that no word of a comment reaches the log. */
  const wakeSessions = (): void => {
    if (ended) return;
    try {
      withProjectStore(projectDir, (store) => wakeForComments(store, projectDir, woken, clock(), signsOf(projectDir, options.signs ?? {}), options.wakers, options.botob));
    } catch (error) {
      log(`sessions not woken: ${error instanceof Error ? error.name : "unknown error"}`);
    }
  };

  const end = (result: ListenerEnd, why: string): void => {
    if (ended) return;
    ended = true;
    stopTimer();
    for (const child of children.values()) child.kill();
    children.clear();
    void Promise.allSettled([...asking]).then(() => {
      onRow((row) => ({ ...row, claimedBy: null, claimUntil: null }));
      log(`listener ended (${result}): ${why}`);
      finish({ end: result, why });
    });
  };

  const fold = async (child: Followed): Promise<void> => {
    let result: PullRequestFold | null = null;
    try {
      const opened = openProjectStore(projectDir, { create: false });
      if (!opened.ok) return;
      try {
        result = await foldPullRequest(opened.store, child.path, child.repo, askFor(child.dir), child.number, { now: clock, issueWriter: options.askFor === undefined ? remoteIssueWriter(child.dir) : undefined, baseBranch: () => baseBranchOf(opened.store, projectDir, child.path, child.dir) });
      } finally {
        opened.store.close();
      }
    } catch (error) {
      result = { ok: false, cannot: "failed", why: error instanceof Error ? error.message : String(error) };
    }
    log(result.ok ? `${child.url}: asked, ${result.state}` : `${child.url}: not asked (${result.cannot}: ${result.why})`);
    // A pull request that ended sends no more events worth a child.
    if (result.ok && result.state !== "open" && children.get(child.url) === child) {
      children.delete(child.url);
      child.kill();
    }
  };

  // One ask at a time per pull request; events that come during one make one more after it.
  const askAbout = (child: Followed): void => {
    if (ended) return;
    if (child.asking !== null) {
      child.again = true;
      return;
    }
    const run = (async () => {
      do {
        child.again = false;
        await fold(child);
      } while (child.again && !ended);
    })().finally(() => {
      child.asking = null;
      asking.delete(run);
    });
    child.asking = run;
    asking.add(run);
  };

  const noChildRuns = (reason: string): string => `no gh event listen child can run (${reason})`;

  const childEnded = (child: Followed, why: string): void => {
    // A child the listener killed itself is gone from the map already.
    if (ended || children.get(child.url) !== child) return;
    children.delete(child.url);
    failed.add(child.url);
    const reason = `${child.url}: ${why}`.slice(0, 1000);
    log(`child ended: ${reason}`);
    onRow((row) => ({ ...row, lastError: reason }));
    if (children.size > 0) return;
    let stays = false;
    try {
      stays = withProjectStore(projectDir, staysToWake) ?? false;
    } catch {
      // A record that cannot be opened keeps nothing going.
    }
    if (!stays) return end("no_child", noChildRuns(reason));
    streamless = reason;
    log("no stream is left: reading the comments alone, as wake_from names someone");
  };

  const follow = (target: Omit<Followed, "kill" | "asking" | "again">): void => {
    const child: Followed = { ...target, kill: () => undefined, asking: null, again: false };
    children.set(child.url, child);
    try {
      const handle = gh(listenArgs(child.url), child.dir, {
        event: (line) => {
          try {
            JSON.parse(line);
          } catch {
            return;
          }
          askAbout(child);
        },
        // Events from before the stream attached are never sent, so the pull request is asked about once now.
        status: () => askAbout(child),
        exit: (_code, why) => childEnded(child, why),
      });
      if (children.get(child.url) === child) {
        child.kill = handle.kill;
        streamless = null;
      } else handle.kill();
    } catch (error) {
      childEnded(child, error instanceof Error ? error.message : String(error));
    }
  };

  /** Drops every subscription, so the next reconcile makes them anew, as a new listener would: a stream that failed is tried again. */
  const dropSubscriptions = (): void => {
    for (const child of children.values()) child.kill();
    children.clear();
    failed.clear();
    streamless = null;
    subscribedAt = clock().getTime();
    onRow((row) => ({ ...row, lastError: null }));
    log("24 hours on the same subscriptions: subscribing afresh");
  };

  const reconcile = (store: Store): void => {
    const targets = pullRequestsToFollow(store, projectDir);
    const wanted = new Set(targets.map((target) => target.url));
    for (const [url, child] of children) {
      if (wanted.has(url)) continue;
      children.delete(url);
      child.kill();
    }
    for (const target of targets) if (!ended && !children.has(target.url) && !failed.has(target.url)) follow(target);
  };

  // At most one read per FLOOR_MS, and none while the last one runs. A read another poll's claim holds
  // back is skipped quietly and tried at the next check; any other failure is logged and ends nothing.
  const readCommentsIfDue = (): void => {
    if (ended || readingComments || clock().getTime() - commentsReadAt < FLOOR_MS) return;
    readingComments = true;
    const run = (async () => {
      try {
        // A repo that is off has nothing to read, so it says nothing of the others' read.
        const outcomes = (await readComments(projectDir)).filter((outcome) => outcome.ok || outcome.cannot !== "off");
        const held = outcomes.length > 0 && outcomes.every((outcome) => !outcome.ok && outcome.cannot === "held");
        if (!held) commentsReadAt = clock().getTime();
        for (const outcome of outcomes) {
          if (outcome.ok) {
            if (outcome.count.created + outcome.count.updated > 0) log(`${outcome.remote}: comments read, ${outcome.count.created} new, ${outcome.count.updated} edited`);
          } else if (outcome.cannot !== "held") log(`${outcome.remote ?? outcome.repo}: comments not read (${outcome.cannot}: ${outcome.why})`);
        }
      } catch (error) {
        commentsReadAt = clock().getTime();
        log(`comments not read: ${error instanceof Error ? error.message : String(error)}`);
      }
      wakeSessions();
    })().finally(() => {
      readingComments = false;
      asking.delete(run);
    });
    asking.add(run);
  };

  const check = (): void => {
    if (ended) return;
    try {
      const verdict = withProjectStore(projectDir, (store): [ListenerEnd, string] | "running" => {
        const now = clock();
        let stays: boolean | null = null;
        const staysOn = (): boolean => (stays ??= staysToWake(store));
        const expired = now.getTime() - subscribedAt >= LISTENER_MAX_MS;
        if (expired && !staysOn()) return ["max_age", "it subscribed 24 hours ago, when the remote's subscriptions expire"];
        const where = listenerRemote(store, projectDir);
        if (!("remote" in where)) return [where.why, where.detail];
        const row = listenerRowOf(store, where.remote);
        if (row?.claimedBy !== id) return ["claim", row?.claimedBy == null ? "its claim was cleared" : `${row.claimedBy} holds the claim now`];
        const left = row.claimUntil === null ? 0 : Date.parse(row.claimUntil) - now.getTime();
        const length = leaseLengthOf(row);
        // Renewed before it runs out, so no hook finds it dead between two checks.
        if (left <= checkMs && length !== null && staysOn()) onRow((held) => ({ ...held, claimUntil: iso(new Date(now.getTime() + length)) }));
        else if (left <= 0) return ["lease", `its lease ran out at ${row.claimUntil ?? "no time"}`];
        if (streamless !== null && !staysOn()) return ["no_child", noChildRuns(streamless)];
        if (expired) dropSubscriptions();
        reconcile(store);
        return "running";
      });
      if (verdict === null) end("no_record", "the project has no record");
      else if (verdict !== "running") end(verdict[0], verdict[1]);
      else {
        wakeSessions();
        readCommentsIfDue();
      }
    } catch (error) {
      // A newer build reshaped the record under this listener: stop as at an open that finds one, not a check that fails every minute.
      if (error instanceof NewerRecordError) end("no_record", error.message);
      else log(`check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  let first: [ListenerEnd, string] | "ready";
  try {
    first =
      withProjectStore(projectDir, (store): [ListenerEnd, string] | "ready" => {
        const origin = githubRepoOf(projectDir);
        // The row is known whenever origin is, so a listener that cannot run still clears its claim.
        if (origin !== null) remote = remoteName(origin);
        const where = listenerRemote(store, projectDir);
        return "remote" in where ? "ready" : [where.why, where.detail];
      }) ?? ["no_record", "the project has no record"];
  } catch (error) {
    first = ["no_record", error instanceof Error ? error.message : String(error)];
  }
  if (first !== "ready") {
    end(first[0], first[1]);
    return done;
  }

  options.signal?.addEventListener("abort", () => end("stopped", "it was asked to stop"), { once: true });
  if (options.signal?.aborted === true) end("stopped", "it was asked to stop");
  const every =
    options.every ??
    ((ms: number, tick: () => void) => {
      const timer = setInterval(tick, ms);
      return () => clearInterval(timer);
    });
  if (!ended) {
    stopTimer = every(checkMs, check);
    log(`listener ${id} started`);
    try {
      withProjectStore(projectDir, (store) => reconcile(store));
    } catch (error) {
      log(`first read failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return done;
}
