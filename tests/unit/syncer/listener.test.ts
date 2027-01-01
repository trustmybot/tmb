// The session listener (trustmybot/tmb#70; TRAJECTORY.md "The listener lives only while a session
// is open"): its controls start, renew and stop one detached `tmb sync listen`, and its body follows
// the open pull requests of tmb's own work through `gh event listen`. Every process is a stand-in:
// no real gh, no detached process and no network.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Actor, type BotobServiceProvider, type Store, type SyncRow } from "../../../src/engine/index.ts";
import type { SyncSettings } from "../../../src/engine/workspace/index.ts";
import {
  type Answer,
  Folder,
  type GhListen,
  type GhListenHandlers,
  type ListenerControlOptions,
  listenArgs,
  LISTENER_MAX_MS,
  LISTENER_ROW,
  listenerId,
  renewListener,
  runListener,
  type RunListenerOptions,
  startListener,
  stopListener,
  type SyncOutcome,
} from "../../../src/syncer/index.ts";
import { changes, dir, graphqlStandIn, item, pullRequestNode, type Recording, recordedAsk, REMOTE, setUpEachTest, withStore, dbPath, emptySyncRow, endClaims, set, settings } from "../../lib/sync-fixtures.ts";
import { OldItems } from "../../../src/syncer/old-items.ts";
import { SYNC_OFF } from "../../lib/values.ts";
import { routeOutsideChanges, syncRowOf, takeOutsideChanges } from "../../lib/record.ts";
import { jsonAnswer } from "../../lib/sync-answer.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const T0 = new Date("2026-12-06T10:00:00.000Z");
const LEASE_MS = 10 * 60_000;
const PR = (number: number): string => `https://github.com/trustmybot/tmb/pull/${number}`;

const listenerRow = (): SyncRow | undefined => withStore((store) => syncRowOf(store, REMOTE, LISTENER_ROW));
/** The version the record's schema is at. */
function schemaVersion(): number {
  const db = new Database(dbPath(), { readonly: true });
  try {
    return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  } finally {
    db.close();
  }
}

const putListenerRow = (fields: Partial<SyncRow>): void => withStore((store) => store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, LISTENER_ROW), ...fields }));

/** A spawn stand-in: records each command and answers the next pid. */
function fakeSpawn(firstPid = 4242) {
  const spawned: { command: readonly string[]; cwd: string; logFile: string; env?: NodeJS.ProcessEnv }[] = [];
  let pid = firstPid;
  return {
    spawned,
    spawn: (command: readonly string[], options: { cwd: string; logFile: string; env?: NodeJS.ProcessEnv }) => {
      spawned.push({ command, ...options });
      return pid++;
    },
  };
}

function featureWithPullRequest(store: Store, name: string, url: string, state = "pr_open"): string {
  const id = store.createFeature(PLANNER, { name, baseBranch: "dev", baseCommit: "abc1234" });
  store.updateFeature(PLANNER, id, { prUrl: url, state });
  return id;
}

function taskWithPullRequest(store: Store, url: string, state = "in_review"): string {
  const issueId = store.createIssue(PLANNER, { title: "truest" });
  const taskId = store.appendTask(PLANNER, { issueId, title: "own pull request", state });
  store.updateTask(PLANNER, taskId, { reviewMode: "truest", prUrl: url });
  return taskId;
}

/** The pull request as GitHub's REST API answers it. */
function pullAnswer(number: number, state: "open" | "merged" | "closed", nodeId = `P${number}`): Answer {
  const raw = {
    node_id: nodeId,
    html_url: PR(number),
    updated_at: state === "open" ? "2026-12-06T09:00:00Z" : "2026-12-06T10:05:00Z",
    created_at: "2026-12-06T08:00:00Z",
    number,
    title: "Mirror",
    body: "",
    state: state === "open" ? "open" : "closed",
    merged_at: state === "merged" ? "2026-12-06T10:05:00Z" : null,
    draft: false,
    head: { sha: "abc1234", ref: "feat/mirror", repo: { full_name: "trustmybot/tmb" } },
    base: { ref: "dev", repo: { full_name: "trustmybot/tmb" } },
    user: { login: "octocat" },
    labels: [],
    assignees: [],
  };
  return { sent: true, status: 200, headers: {}, body: JSON.stringify(raw) };
}

type FakeChild = { args: readonly string[]; cwd: string; on: GhListenHandlers; killed: boolean };

/** A `gh event listen` stand-in: records each child; `onStart` may answer at once, as a missing gh does. */
function fakeGh(onStart?: (child: FakeChild) => void) {
  const children: FakeChild[] = [];
  const gh: GhListen = (args, cwd, on) => {
    const child: FakeChild = { args, cwd, on, killed: false };
    children.push(child);
    onStart?.(child);
    return { kill: () => void (child.killed = true) };
  };
  const urlOf = (child: FakeChild): string => child.args[child.args.indexOf("--resource") + 1]!;
  return { gh, children, urlOf, running: () => children.filter((child) => !child.killed).map(urlOf) };
}

/** Timers the test drives: `tick()` runs one check. */
function manualTimer() {
  let check: () => void = () => undefined;
  let stopped = false;
  return {
    every: (_ms: number, tick: () => void) => {
      check = tick;
      return () => void (stopped = true);
    },
    tick: () => check(),
    stopped: () => stopped,
  };
}

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let waited = 0; waited < 5_000; waited += 5) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const OWN_ID = listenerId(4242);
/** The command line of a stand-in process that is a listener of tmb. */
const listening = (): string => "/opt/bun /opt/tmb/src/cli/index.ts sync listen";

/** Starts runListener on stand-ins, holding its row as `OWN_ID` until the lease the test sets. */
function listen(options: Partial<RunListenerOptions> & { answers?: [string, Recording][] } = {}) {
  let now = T0;
  const clock = { set: (at: Date) => void (now = at) };
  const gh = fakeGh();
  const timer = manualTimer();
  const asks = recordedAsk(options.answers ?? []);
  const logs: string[] = [];
  const stop = new AbortController();
  const run = runListener(dir, { gh: gh.gh, askFor: () => asks.ask, now: () => now, every: timer.every, id: OWN_ID, signal: stop.signal, log: (line) => logs.push(line), ...options });
  return { run, gh, timer, asks, logs, clock, stop };
}

describe("startListener and renewListener", () => {
  test("start spawns one detached tmb sync listen and writes the row with its pid, its lease and when it started", () => {
    const fake = fakeSpawn();
    const started = startListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fake.spawn, command: ["/bin/tmb"], alive: () => true });
    expect(started).toEqual({ started: true, pid: 4242 });
    expect(fake.spawned).toMatchObject([{ command: ["/bin/tmb", "sync", "listen"], cwd: dir, logFile: join(dir, ".tmb", "listener.log") }]);
    expect(listenerRow()).toMatchObject({ claimedBy: listenerId(4242), claimUntil: new Date(T0.getTime() + LEASE_MS).toISOString(), syncedAt: T0.toISOString(), lastError: null });
  });

  describe("from the hook of a session with markers", () => {
    const markers = { TMB_START_ID: "s1", TMB_START_OF_A_LATER_BUILD: "1", TMB_LOCAL_SERVER: "http://127.0.0.1:1234", TMB_LOCAL_MODEL: "m", TMB_LOCAL_EFFORT: "high", TMB_UNATTENDED: "1" };
    const kept = { HOME: "/home/ann", BTB_HOME: "/home/ann/btb", TMB_STATE_DIR: "/home/ann/state" };
    const saved = { ...process.env };

    beforeEach(() => void Object.assign(process.env, markers, kept));
    afterEach(() => {
      for (const name of Object.keys({ ...markers, ...kept })) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    });

    for (const [action, control] of [["start", startListener], ["renew", renewListener]] as const) {
      test(`a ${action} passes the listener every variable but the markers, and keeps the hook's own environment`, () => {
        const hookEnv = { ...process.env };
        const fake = fakeSpawn();
        expect(control(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fake.spawn, command: ["/bin/tmb"], alive: () => false })).toMatchObject({ started: true });
        const passed = fake.spawned[0]!.env ?? {};
        // Names alone, as a failure prints what it compares and the environment may hold secrets.
        const changedFromHook = (env: NodeJS.ProcessEnv) => [...new Set([...Object.keys(hookEnv), ...Object.keys(env)])].filter((name) => env[name] !== hookEnv[name]).sort();
        expect(changedFromHook(passed)).toEqual(Object.keys(markers).sort());
        expect({ HOME: passed.HOME, BTB_HOME: passed.BTB_HOME, TMB_STATE_DIR: passed.TMB_STATE_DIR }).toEqual(kept);
        expect(changedFromHook(process.env)).toEqual([]);
      });
    }
  });

  test("called again while that listener is alive, start only moves the lease", () => {
    const fake = fakeSpawn();
    startListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fake.spawn, command: ["/bin/tmb"], alive: () => true });
    const later = new Date(T0.getTime() + 5 * 60_000);
    const again = startListener(dir, { leaseMs: LEASE_MS, now: () => later, spawn: fake.spawn, command: ["/bin/tmb"], alive: () => true });
    expect(again).toMatchObject({ started: false, why: "renewed" });
    expect(fake.spawned).toHaveLength(1);
    expect(listenerRow()).toMatchObject({ claimedBy: listenerId(4242), claimUntil: new Date(later.getTime() + LEASE_MS).toISOString(), syncedAt: T0.toISOString() });
  });

  test("renew on a live listener moves its lease and starts nothing", () => {
    const fake = fakeSpawn();
    startListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fake.spawn, command: ["/bin/tmb"], alive: () => true });
    const later = new Date(T0.getTime() + 60_000);
    expect(renewListener(dir, { leaseMs: LEASE_MS, now: () => later, spawn: fake.spawn, alive: () => true })).toMatchObject({ started: false, why: "renewed" });
    expect(fake.spawned).toHaveLength(1);
    expect(listenerRow()!.claimUntil).toBe(new Date(later.getTime() + LEASE_MS).toISOString());
  });

  test("renew on a dead listener starts a new one, which takes the row", () => {
    const fake = fakeSpawn();
    startListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fake.spawn, command: ["/bin/tmb"], alive: () => true });
    const later = new Date(T0.getTime() + 60_000);
    const renewed = renewListener(dir, { leaseMs: LEASE_MS, now: () => later, spawn: fake.spawn, command: ["/bin/tmb"], alive: () => false });
    expect(renewed).toEqual({ started: true, pid: 4243 });
    expect(fake.spawned).toHaveLength(2);
    expect(listenerRow()).toMatchObject({ claimedBy: listenerId(4243), claimUntil: new Date(later.getTime() + LEASE_MS).toISOString(), syncedAt: later.toISOString() });
  });

  test("a listener whose lease ran out counts as gone, even while its process lives: a new one starts", () => {
    putListenerRow({ claimedBy: listenerId(4000), claimUntil: new Date(T0.getTime() - 1).toISOString() });
    const fake = fakeSpawn();
    expect(renewListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fake.spawn, command: ["/bin/tmb"], alive: () => true })).toEqual({ started: true, pid: 4242 });
  });

  test("nothing starts while sync is off", () => {
    set("sync", SYNC_OFF);
    const fake = fakeSpawn();
    expect(startListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fake.spawn, alive: () => true })).toMatchObject({ started: false, why: "off" });
    expect(fake.spawned).toHaveLength(0);
    expect(listenerRow()).toBeUndefined();
  });

  test("nothing starts when origin names no GitHub repository", () => {
    spawnSync("git", ["-C", dir, "remote", "remove", "origin"]);
    const fake = fakeSpawn();
    expect(startListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fake.spawn, alive: () => true })).toMatchObject({ started: false, why: "not_github" });
    expect(fake.spawned).toHaveLength(0);
  });

  test("a spawn that gives no pid leaves why in last_error and no claim", () => {
    const started = startListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: () => null, command: ["/bin/tmb"], alive: () => true });
    expect(started).toMatchObject({ started: false, why: "failed" });
    expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null, lastError: expect.stringContaining("could not start /bin/tmb sync listen") });
  });
});

describe("a listener that failed, while a comment may wake a session", () => {
  beforeEach(() => set("botob", { deliver_requests: true }));
  const failed = (fields: Partial<SyncRow> = {}) => putListenerRow({ claimedBy: null, claimUntil: null, syncedAt: new Date(T0.getTime() - 3_600_000).toISOString(), lastError: `${PR(3)}: not in the preview`, ...fields });
  const renew = (fake: Pick<ListenerControlOptions, "spawn">, ms = 0) => renewListener(dir, { leaseMs: LEASE_MS, now: () => new Date(T0.getTime() + ms), spawn: fake.spawn, command: ["/bin/tmb"], alive: () => false });

  test("a renew restarts one that ended after a failed stream, and one whose process died", () => {
    set("wake_from", ["octo"]);
    const fake = fakeSpawn();
    failed();
    expect(renew(fake)).toEqual({ started: true, pid: 4242 });
    failed({ claimedBy: listenerId(4000), claimUntil: new Date(T0.getTime() + LEASE_MS).toISOString() });
    expect(renew(fake)).toEqual({ started: true, pid: 4243 });
  });

  test("with wake_from empty, or no wake through BoToB, only a session start tries again", () => {
    const fake = fakeSpawn();
    failed();
    expect(renew(fake)).toMatchObject({ started: false, why: "last_failed" });
    set("wake_from", []);
    expect(renew(fake)).toMatchObject({ started: false, why: "last_failed" });
    set("wake_from", ["octo"]);
    set("botob", { deliver_requests: false });
    expect(renew(fake)).toMatchObject({ started: false, why: "last_failed" });
    expect(fake.spawned).toEqual([]);
  });

  test("one that fails at once, or cannot start, is not tried again on every tool call", () => {
    set("wake_from", ["octo"]);
    const fake = fakeSpawn();
    failed();
    renew(fake);
    // It ended at once, such as with no session open by its signs.
    withStore((store) => store.mirror.putSyncRow({ ...syncRowOf(store, REMOTE, LISTENER_ROW)!, claimedBy: null, claimUntil: null, lastError: "gh is not installed" }));
    expect(renew(fake, 60_000)).toMatchObject({ started: false, why: "last_failed" });
    expect(renew(fake, 120_000)).toMatchObject({ started: true });

    failed();
    let tries = 0;
    const broken = { spawn: () => (tries++, null) };
    expect(renew(broken)).toMatchObject({ started: false, why: "failed" });
    expect(renew(broken, 60_000)).toMatchObject({ started: false, why: "last_failed" });
    expect(tries).toBe(1);
  });
});

describe("a listener of another build (trustmybot/tmb#1198)", () => {
  const OLD = "0.1.0-dev.99.gh7";
  const NEW = "0.1.0-dev.100.gh8";
  /** What the hooks of one machine do, on stand-ins for the processes. */
  function hooks() {
    const fake = fakeSpawn();
    const killed: number[] = [];
    const options = (build: string | undefined) => ({ leaseMs: LEASE_MS, now: () => T0, spawn: fake.spawn, command: [`/tmb/${build}`], alive: () => true, commandOf: listening, kill: (pid: number) => void killed.push(pid), ...(build === undefined ? {} : { build }) });
    return { spawned: () => fake.spawned.map(({ command }) => command[0]), killed, start: (build?: string) => startListener(dir, options(build)), renew: (build?: string) => renewListener(dir, options(build)) };
  }

  for (const action of ["start", "renew"] as const) {
    test(`a ${action} hook of a newer build replaces it once, and one of the same build only renews`, () => {
      const run = hooks();
      expect(run.start(OLD)).toEqual({ started: true, pid: 4242 });
      expect(run[action](OLD)).toMatchObject({ why: "renewed" });
      expect(run.killed).toEqual([]);
      expect(run[action](NEW)).toEqual({ started: true, pid: 4243 });
      expect(run.killed).toEqual([4242]);
      expect(run[action](NEW)).toMatchObject({ why: "renewed" });
      expect(run.spawned()).toEqual([`/tmb/${OLD}`, `/tmb/${NEW}`]);
      expect(listenerRow()).toMatchObject({ claimedBy: listenerId(4243) });
    });
  }

  test("hooks of two builds in turn never replace each other: the older one only renews", () => {
    const run = hooks();
    run.start(OLD);
    for (let turn = 0; turn < 3; turn++) {
      run.renew(NEW);
      run.renew(OLD);
      run.start(OLD);
    }
    expect(run.spawned()).toEqual([`/tmb/${OLD}`, `/tmb/${NEW}`]);
    expect(run.killed).toEqual([4242]);
  });

  test("a row that names no build is an older build's, also when that build took over a row that named one", () => {
    const run = hooks();
    run.start();
    expect(run.renew(OLD)).toEqual({ started: true, pid: 4243 });
    // A build from before the row named one starts its own and keeps the row's other columns.
    withStore((store) => store.mirror.putSyncRow({ ...syncRowOf(store, REMOTE, LISTENER_ROW)!, claimedBy: listenerId(5000) }));
    expect(run.renew(OLD)).toEqual({ started: true, pid: 4244 });
    expect(run.killed).toEqual([4242, 5000]);
  });

  test("a version that is none replaces no build", () => {
    const run = hooks();
    run.start(NEW);
    expect(run.renew("nightly")).toMatchObject({ why: "renewed" });
    expect(run.killed).toEqual([]);
  });

  test("the one replaced leaves the new one's claim alone", async () => {
    startListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fakeSpawn().spawn, command: ["/old"], alive: () => true, build: OLD });
    const listener = listen();
    renewListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fakeSpawn(5000).spawn, command: ["/new"], alive: () => true, build: NEW, commandOf: listening, kill: () => listener.stop.abort() });
    expect(await listener.run).toMatchObject({ end: "stopped" });
    expect(listenerRow()).toMatchObject({ claimedBy: listenerId(5000), claimUntil: new Date(T0.getTime() + LEASE_MS).toISOString() });
  });
});

describe("a pid the system gave to another program", () => {
  const live = () => startListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fakeSpawn().spawn, command: ["/old"], alive: () => true });
  const others = [null, "/usr/bin/vim notes.txt", "/bin/sleep 60", "/usr/bin/grep sync listen", "/bin/tmb sync listen --help", "/bin/tmb hook stop"];

  test("a newer build's hook and a stop take the row and send it no signal, nor where the command line cannot be read", () => {
    const killed: number[] = [];
    for (const command of others) {
      const seams = { now: () => T0, alive: () => true, commandOf: () => command, kill: (pid: number) => void killed.push(pid) };
      live();
      expect(renewListener(dir, { ...seams, leaseMs: LEASE_MS, spawn: fakeSpawn(5000).spawn, command: ["/new"], build: "0.1.0-dev.100" })).toEqual({ started: true, pid: 5000 });
      expect(listenerRow()).toMatchObject({ claimedBy: listenerId(5000) });
      expect(stopListener(dir, seams)).toBe(false);
      expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null });
    }
    expect(killed).toEqual([]);
  });

  test("a listener is known by the command of an installed, a kept and a source build", () => {
    for (const command of ["/usr/local/bin/tmb sync listen", "/home/ann/My Files/tmb-dev sync listen", "/opt/bun /src/checkout/src/cli/index.ts sync listen\n"]) {
      const killed: number[] = [];
      live();
      expect(stopListener(dir, { alive: () => true, commandOf: () => command, kill: (pid) => void killed.push(pid) })).toBe(true);
      expect(killed).toEqual([4242]);
    }
  });

  // A sandbox may refuse `ps`; then no command line can be read.
  test.skipIf(spawnSync("ps", ["-p", String(process.pid)]).status !== 0)("over real processes: a listener's is stopped, another program's lives on", async () => {
    const entry = join(dir, "src", "cli", "index.ts");
    mkdirSync(join(dir, "src", "cli"), { recursive: true });
    writeFileSync(entry, "setInterval(() => undefined, 1_000);");
    for (const [command, stopped] of [[[process.execPath, entry, "sync", "listen"], true], [["/bin/sleep", "60"], false]] as const) {
      const child = spawn(command[0], command.slice(1), { stdio: "ignore" });
      try {
        await new Promise((resolve) => child.once("spawn", resolve));
        startListener(dir, { leaseMs: LEASE_MS, spawn: () => child.pid!, command: ["/old"] });
        const exited = new Promise((resolve) => child.once("exit", (_code, signal) => resolve(signal)));
        expect(stopListener(dir)).toBe(stopped);
        if (stopped) expect(await exited).toBe("SIGTERM");
        else expect(child.signalCode).toBeNull();
      } finally {
        child.kill("SIGKILL");
      }
    }
  });
});

describe("stopListener", () => {
  test("sends SIGTERM's stand-in to a live listener and clears its claim", () => {
    putListenerRow({ claimedBy: listenerId(4242), claimUntil: new Date(T0.getTime() + LEASE_MS).toISOString(), syncedAt: T0.toISOString() });
    const killed: number[] = [];
    expect(stopListener(dir, { kill: (pid) => killed.push(pid), alive: () => true, commandOf: listening })).toBe(true);
    expect(killed).toEqual([4242]);
    expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null, syncedAt: T0.toISOString() });
  });

  test("a dead listener gets no signal, and its claim is cleared all the same", () => {
    putListenerRow({ claimedBy: listenerId(4242), claimUntil: new Date(T0.getTime() + LEASE_MS).toISOString() });
    const killed: number[] = [];
    expect(stopListener(dir, { kill: (pid) => killed.push(pid), alive: () => false })).toBe(false);
    expect(killed).toEqual([]);
    expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null });
  });
});

describe("runListener", () => {
  const holdRow = (leaseMs = LEASE_MS): void => putListenerRow({ claimedBy: OWN_ID, claimUntil: new Date(T0.getTime() + leaseMs).toISOString(), syncedAt: T0.toISOString() });

  test("subscribes only to the open pull requests of open feature branches and tasks, one gh event listen child each", async () => {
    withStore((store) => {
      featureWithPullRequest(store, "feat/open", PR(2));
      featureWithPullRequest(store, "feat/merged", PR(3), "merged");
      taskWithPullRequest(store, PR(4));
      taskWithPullRequest(store, PR(5), "done");
    });
    holdRow();
    const listener = listen();
    expect(listener.gh.children.map(listener.gh.urlOf)).toEqual([PR(2), PR(4)]);
    expect(listener.gh.children[0]!.args).toEqual(listenArgs(PR(2)));
    expect(listener.gh.children[0]!.args).toEqual([
      "event",
      "listen",
      "--resource",
      PR(2),
      "--event",
      "com.github.pull_request.state.changed.v1,com.github.pull_request.review.submitted.v1,com.github.pull_request.check_suite.status.changed.v1",
      "--follow",
    ]);
    expect(listener.gh.children[0]!.cwd).toBe(dir);
    listener.stop.abort();
    expect(await listener.run).toMatchObject({ end: "stopped" });
    expect(listener.gh.running()).toEqual([]);
    expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null });
  });

  test("a pull request mirrored from the remote that is not tmb's own gets no child", async () => {
    withStore((store) => {
      store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "pull_request", { url: PR(9), repo_id: store.mirror.repoId(PLANNER, "."), state: "open", remote: REMOTE, remote_id: "P9" });
    });
    holdRow();
    const listener = listen();
    expect(listener.gh.children).toHaveLength(0);
    listener.stop.abort();
    await listener.run;
  });

  test("asks once when a child attaches, and on an event folds the answer as the syncer: a merge moves the feature to merged", async () => {
    const featureId = withStore((store) => featureWithPullRequest(store, "feat/mirror", PR(2)));
    holdRow();
    let state: "open" | "merged" = "open";
    const listener = listen({
      answers: [
        ["pulls/2", () => pullAnswer(2, state)],
        ["graphql", (request) => graphqlStandIn({ P2: pullRequestNode(state === "merged" ? { state: "MERGED", mergedBy: "the-merger", checks: "SUCCESS" } : { checks: "PENDING" }) })(request)],
      ],
    });
    const child = listener.gh.children[0]!;
    expect(listener.asks.asked).toHaveLength(0);

    child.on.status("Listening for events on pull request #2");
    await until(() => listener.logs.some((line) => line.includes("asked, open")), "the ask once attached");
    // The pull request, the batched ask for its details, and the ask for its failed checks.
    expect(listener.asks.asked.map((request) => request.path)).toEqual(["repos/trustmybot/tmb/pulls/2", "graphql", "graphql"]);
    expect(withStore((store) => store.mirror.pullRequestAt(PR(2)))).toMatchObject({ remote_id: "P2", state: "open", checks: "pending" });
    expect(withStore((store) => store.getFeature(featureId)!.state)).toBe("pr_open");

    state = "merged";
    child.on.event(JSON.stringify({ type: "com.github.pull_request.state.changed.v1", data: { api_url: "https://api.github.com/repos/trustmybot/tmb/pulls/2" } }));
    await until(() => withStore((store) => store.getFeature(featureId)!.state) === "merged", "the merge to be folded");
    const history = withStore((store) => store.history(featureId));
    expect(history.at(-1)).toMatchObject({ actor: { kind: "tmb", source: "syncer" }, data: { state: "merged" } });
    expect(withStore((store) => store.mirror.pullRequestAt(PR(2)))).toMatchObject({ state: "merged", checks: "success" });
    // A merged pull request sends nothing more worth a child.
    await until(() => child.killed, "the merged pull request's child to end");

    listener.stop.abort();
    expect(await listener.run).toMatchObject({ end: "stopped" });
  });

  test("an event skips the floor but obeys the details row's wait: the pull request is folded and its details kept to ask again", async () => {
    withStore((store) => featureWithPullRequest(store, "feat/mirror", PR(2)));
    holdRow();
    const wait = new Date(T0.getTime() + 30 * 60_000).toISOString();
    withStore((store) => store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "details"), waitUntil: wait }));
    // A poll just ran: its floor holds the lists, and an event still asks.
    withStore((store) => store.mirror.claim(REMOTE, ["issues"], "poll", new Date(T0.getTime() + 120_000).toISOString(), T0.toISOString(), false));
    endClaims("poll");
    const listener = listen({ answers: [["pulls/2", () => pullAnswer(2, "open")]] });
    listener.gh.children[0]!.on.event("{}");
    await until(() => listener.logs.some((line) => line.includes("asked, open")), "the ask");
    expect(listener.asks.asked.map((request) => request.path)).toEqual(["repos/trustmybot/tmb/pulls/2"]);
    const details = withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === "details"))!;
    expect(details.waitUntil).toBe(wait);
    expect(JSON.parse(details.resume ?? "[]")).toEqual([{ kind: "pull_request", remoteId: "P2", close: false }]);
    listener.stop.abort();
    await listener.run;
  });

  test("a line on stdout that is not an event asks nothing", async () => {
    withStore((store) => featureWithPullRequest(store, "feat/mirror", PR(2)));
    holdRow();
    const listener = listen();
    listener.gh.children[0]!.on.event("not json");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listener.asks.asked).toHaveLength(0);
    listener.stop.abort();
    await listener.run;
  });

  test("exits and clears its claim when its lease runs out", async () => {
    withStore((store) => featureWithPullRequest(store, "feat/mirror", PR(2)));
    holdRow(60_000);
    const listener = listen();
    listener.clock.set(new Date(T0.getTime() + 30_000));
    listener.timer.tick();
    expect(listener.gh.running()).toEqual([PR(2)]);
    listener.clock.set(new Date(T0.getTime() + 60_000));
    listener.timer.tick();
    expect(await listener.run).toMatchObject({ end: "lease" });
    expect(listener.timer.stopped()).toBe(true);
    expect(listener.gh.running()).toEqual([]);
    expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null });
  });

  test("exits when another listener takes its claim, and leaves that claim alone", async () => {
    holdRow();
    const listener = listen();
    const other = listenerId(5555);
    putListenerRow({ claimedBy: other, claimUntil: new Date(T0.getTime() + LEASE_MS).toISOString() });
    listener.timer.tick();
    expect(await listener.run).toMatchObject({ end: "claim" });
    expect(listenerRow()!.claimedBy).toBe(other);
  });

  test("exits when its claim is cleared, as stopListener does when the signal is lost", async () => {
    holdRow();
    const listener = listen();
    stopListener(dir, { kill: () => undefined, alive: () => false });
    listener.timer.tick();
    expect(await listener.run).toMatchObject({ end: "claim" });
  });

  test("exits 24 hours after it started, though its lease still holds", async () => {
    withStore((store) => featureWithPullRequest(store, "feat/mirror", PR(2)));
    holdRow(2 * LISTENER_MAX_MS);
    const listener = listen();
    listener.clock.set(new Date(T0.getTime() + LISTENER_MAX_MS - 1));
    listener.timer.tick();
    expect(listener.gh.running()).toEqual([PR(2)]);
    listener.clock.set(new Date(T0.getTime() + LISTENER_MAX_MS));
    listener.timer.tick();
    expect(await listener.run).toMatchObject({ end: "max_age" });
    expect(listener.gh.running()).toEqual([]);
    expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null });
  });

  test("stopListener ends it: the signal it sends stops the run, which kills its children", async () => {
    withStore((store) => featureWithPullRequest(store, "feat/mirror", PR(2)));
    holdRow();
    const listener = listen();
    // The SIGTERM reaches `tmb sync listen`, which aborts its run.
    stopListener(dir, { kill: () => listener.stop.abort(), alive: () => true, commandOf: listening });
    expect(await listener.run).toMatchObject({ end: "stopped" });
    expect(listener.gh.running()).toEqual([]);
    expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null });
  });

  test("a pull request opened since gets a child at the next check, and one closed loses its own", async () => {
    const first = withStore((store) => featureWithPullRequest(store, "feat/first", PR(2)));
    holdRow();
    const listener = listen();
    expect(listener.gh.running()).toEqual([PR(2)]);
    withStore((store) => {
      featureWithPullRequest(store, "feat/second", PR(3));
      store.updateFeature(PLANNER, first, { state: "abandoned" });
    });
    listener.timer.tick();
    expect(listener.gh.running()).toEqual([PR(3)]);
    listener.stop.abort();
    await listener.run;
  });

  test("a listener of an older build whose record a newer build upgraded exits at its next check; the next renew starts one", async () => {
    withStore((store) => featureWithPullRequest(store, "feat/mirror", PR(2)));
    holdRow();
    const listener = listen();
    expect(listener.gh.running()).toEqual([PR(2)]);
    const setSchema = (version: number): void => {
      const db = new Database(dbPath());
      try {
        db.run(`PRAGMA user_version = ${version}`);
      } finally {
        db.close();
      }
    };
    const version = schemaVersion();
    setSchema(version + 1);
    // An event's fold cannot open the record and asks nothing; the check that follows ends the run.
    listener.gh.children[0]!.on.event("{}");
    listener.timer.tick();
    expect(await listener.run).toMatchObject({ end: "no_record" });
    expect(listener.timer.stopped()).toBe(true);
    expect(listener.gh.running()).toEqual([]);
    // The record it cannot open keeps its claim, but its process is gone: the newer build's renew starts the current build.
    setSchema(version);
    expect(listenerRow()).toMatchObject({ claimedBy: OWN_ID, lastError: null });
    const spawn = fakeSpawn(5000);
    expect(renewListener(dir, { leaseMs: LEASE_MS, now: () => T0, alive: () => false, spawn: spawn.spawn, command: ["/new/tmb"] })).toEqual({ started: true, pid: 5000 });
    expect(spawn.spawned.map((each) => each.command)).toEqual([["/new/tmb", "sync", "listen"]]);
  });

  test("a record reshaped by a second connection between a check's open and its write ends the listener once, without a failed check", async () => {
    withStore((store) => featureWithPullRequest(store, "feat/mirror", PR(2)));
    holdRow();
    const version = schemaVersion();
    let reshapeAtNextCheck = false;
    // The check reads the clock while its store is open. Nothing in a check writes today, so the clock stands in for the write: a second connection reshapes the record, then this store's write meets the guard.
    const now = (): Date => {
      if (reshapeAtNextCheck) {
        reshapeAtNextCheck = false;
        withStore((open) => {
          const db = new Database(dbPath());
          try {
            db.run(`PRAGMA user_version = ${version + 1}`);
          } finally {
            db.close();
          }
          open.mirror.putSyncRow({ ...emptySyncRow(REMOTE, LISTENER_ROW), claimedBy: OWN_ID });
        });
      }
      return T0;
    };
    const listener = listen({ now });
    expect(listener.gh.running()).toEqual([PR(2)]);
    reshapeAtNextCheck = true;
    listener.timer.tick();
    expect(await listener.run).toMatchObject({ end: "no_record" });
    expect(reshapeAtNextCheck).toBe(false);
    expect(listener.logs.filter((line) => line.includes("check failed"))).toEqual([]);
    expect(listener.timer.stopped()).toBe(true);
    // Ticking again runs no further check.
    const logged = listener.logs.length;
    listener.timer.tick();
    expect(listener.logs).toHaveLength(logged);
  });

  test("a missing gh leaves its reason in last_error, and with no child able to run it exits and clears its claim", async () => {
    withStore((store) => featureWithPullRequest(store, "feat/mirror", PR(2)));
    holdRow();
    const gh = fakeGh((child) => child.on.exit(null, "gh is not installed"));
    const listener = listen({ gh: gh.gh });
    const ended = await listener.run;
    expect(ended.end).toBe("no_child");
    expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null, lastError: `${PR(2)}: gh is not installed` });
  });

  test("a child refused by the remote leaves why in last_error and the others keep running; when the last dies, it exits", async () => {
    withStore((store) => {
      featureWithPullRequest(store, "feat/first", PR(2));
      featureWithPullRequest(store, "feat/second", PR(3));
    });
    holdRow();
    const listener = listen();
    const [one, two] = listener.gh.children;
    one!.on.status("error: this account is not in the Event Streams preview");
    one!.on.exit(1, "gh event listen ended with 1: this account is not in the Event Streams preview");
    expect(listenerRow()).toMatchObject({ claimedBy: OWN_ID, lastError: `${PR(2)}: gh event listen ended with 1: this account is not in the Event Streams preview` });
    listener.timer.tick();
    // The child that failed is not started again; the other runs on.
    expect(listener.gh.children).toHaveLength(2);
    expect(two!.killed).toBe(false);
    two!.on.exit(1, "gh event listen ended with 1: stream closed");
    expect(await listener.run).toMatchObject({ end: "no_child" });
    expect(listenerRow()).toMatchObject({ claimedBy: null, lastError: `${PR(3)}: gh event listen ended with 1: stream closed` });
  });

  test("does nothing while sync is off, and clears a claim it held", async () => {
    holdRow();
    set("sync", SYNC_OFF);
    const listener = listen();
    expect(await listener.run).toMatchObject({ end: "off" });
    expect(listener.gh.children).toHaveLength(0);
    expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null });
  });

  test("a running listener holds no claim on the lists: a poll still claims them", async () => {
    holdRow();
    const refused = withStore((store) => store.mirror.claim(REMOTE, ["issues", "comments"], "poll", new Date(T0.getTime() + 120_000).toISOString(), T0.toISOString(), false));
    expect(refused).toBeNull();
  });
});

describe("runListener reading comments", () => {
  const FLOOR = 2 * 60_000;
  const holdRow = (): void => putListenerRow({ claimedBy: OWN_ID, claimUntil: new Date(T0.getTime() + 60 * 60_000).toISOString(), syncedAt: T0.toISOString() });
  const outcome = (fields: Partial<SyncOutcome> = {}): SyncOutcome => ({ repo: ".", remote: REMOTE, ok: true, changed: true, count: { created: 1, updated: 0, skipped: 0 }, incomplete: [], fullPass: false, ...fields }) as SyncOutcome;
  const at = (ms: number): Date => new Date(T0.getTime() + ms);

  /** A listener whose comment read is a recorder: `answers` gives what each read returns. */
  function listenWithReads(answers: (() => Promise<SyncOutcome[]>)[] = []) {
    const reads: string[] = [];
    const listener = listen({
      readComments: async (projectDir) => {
        reads.push(projectDir);
        return (answers[reads.length - 1] ?? (async () => [outcome()]))();
      },
    });
    return { ...listener, reads };
  }

  test("reads the comments at the first check a floor after it started, and again only a floor later", async () => {
    holdRow();
    const listener = listenWithReads();
    listener.clock.set(at(60_000));
    listener.timer.tick();
    expect(listener.reads).toEqual([]);
    listener.clock.set(at(FLOOR));
    listener.timer.tick();
    await until(() => listener.reads.length === 1, "the first comment read");
    await new Promise((resolve) => setTimeout(resolve, 10));
    listener.clock.set(at(FLOOR + 60_000));
    listener.timer.tick();
    listener.clock.set(at(2 * FLOOR - 1));
    listener.timer.tick();
    expect(listener.reads).toHaveLength(1);
    listener.clock.set(at(2 * FLOOR));
    listener.timer.tick();
    await until(() => listener.reads.length === 2, "the second comment read");
    expect(listener.reads).toEqual([dir, dir]);
    listener.stop.abort();
    await listener.run;
  });

  test("reads nothing once the listener ends, and starts no second read while one runs", async () => {
    holdRow();
    let release: () => void = () => undefined;
    const listener = listenWithReads([() => new Promise((resolve) => (release = () => resolve([outcome()])))]);
    listener.clock.set(at(FLOOR));
    listener.timer.tick();
    await until(() => listener.reads.length === 1, "the read");
    listener.clock.set(at(3 * FLOOR));
    listener.timer.tick();
    expect(listener.reads).toHaveLength(1);
    release();
    listener.stop.abort();
    expect(await listener.run).toMatchObject({ end: "stopped" });
    listener.timer.tick();
    expect(listener.reads).toHaveLength(1);
  });

  test("a read another poll's claim holds is skipped quietly and tried again at the next check", async () => {
    holdRow();
    const held = outcome({ ok: false, cannot: "held", why: "claimed until later", until: "later" } as Partial<SyncOutcome>);
    const listener = listenWithReads([async () => [held]]);
    listener.clock.set(at(FLOOR));
    listener.timer.tick();
    await until(() => listener.reads.length === 1, "the held read");
    await new Promise((resolve) => setTimeout(resolve, 10));
    listener.clock.set(at(FLOOR + 60_000));
    listener.timer.tick();
    await until(() => listener.reads.length === 2, "the retry");
    expect(listener.logs.filter((line) => line.includes("comments not read"))).toEqual([]);
    listener.stop.abort();
    await listener.run;
  });

  test("with one repo off and the rest held, the read counts as held and nothing is logged for the repo that is off", async () => {
    holdRow();
    const off = outcome({ repo: "api", remote: null, ok: false, cannot: "off", why: "sync is off" } as Partial<SyncOutcome>);
    const held = outcome({ repo: "web", ok: false, cannot: "held", why: "claimed until later", until: "later" } as Partial<SyncOutcome>);
    const listener = listenWithReads([async () => [off, held], async () => [off, outcome({ repo: "web" })]]);
    listener.clock.set(at(FLOOR));
    listener.timer.tick();
    await until(() => listener.reads.length === 1, "the held read");
    await new Promise((resolve) => setTimeout(resolve, 10));
    listener.clock.set(at(FLOOR + 60_000));
    listener.timer.tick();
    await until(() => listener.logs.some((line) => line.includes("comments read, 1 new")), "the retry");
    expect(listener.logs.filter((line) => line.includes("comments not read"))).toEqual([]);
    // The retry read the comments, so the next is due a floor later, as with no repo off.
    listener.clock.set(at(2 * FLOOR));
    listener.timer.tick();
    expect(listener.reads).toHaveLength(2);
    listener.stop.abort();
    await listener.run;
  });

  test("a failed read, returned or thrown, is logged and the listener keeps running", async () => {
    holdRow();
    const failed = outcome({ ok: false, cannot: "rate_limited", why: "slow down" } as Partial<SyncOutcome>);
    const listener = listenWithReads([async () => [failed], async () => { throw new Error("gh vanished"); }]);
    listener.clock.set(at(FLOOR));
    listener.timer.tick();
    await until(() => listener.logs.some((line) => line.includes("rate_limited: slow down")), "the logged failure");
    listener.clock.set(at(2 * FLOOR));
    listener.timer.tick();
    await until(() => listener.logs.some((line) => line.includes("gh vanished")), "the logged throw");
    listener.clock.set(at(3 * FLOOR));
    listener.timer.tick();
    await until(() => listener.reads.length === 3, "a read after the failures");
    listener.stop.abort();
    expect(await listener.run).toMatchObject({ end: "stopped" });
  });

  test("with the real read, a new comment on a held issue is recorded without a session start or a tool call", async () => {
    withStore((store) => new Folder(store, ".").fold(changes()));
    holdRow();
    const reply = { html_url: "https://github.com/trustmybot/tmb/issues/1#issuecomment-31", node_id: "IC31", id: 31, user: { login: "reviewer" }, body: "an in-issue reply", created_at: "2026-12-06T10:01:00Z", updated_at: "2026-12-06T10:01:00Z" };
    const comments: Answer = { sent: true, status: 200, headers: {}, body: JSON.stringify([reply]) };
    const noReview: Answer = { sent: true, status: 200, headers: {}, body: "[]" };
    const listener = listen({ answers: [["/issues/comments", comments], ["/pulls/comments", noReview]] });
    listener.clock.set(at(FLOOR));
    listener.timer.tick();
    await until(() => withStore((store) => store.mirror.findMirrored("comment", "IC31")) !== null, "the recorded reply");
    expect(withStore((store) => store.mirror.findMirrored("comment", "IC31"))).toMatchObject({ body: "an in-issue reply" });
    expect(listener.asks.asked.map((request) => request.path).every((path) => path.includes("/comments"))).toBe(true);
    expect(listener.logs.some((line) => line.includes("comments read, 1 new"))).toBe(true);
    listener.stop.abort();
    await listener.run;
  });
});

describe("runListener while wake_from names someone (trustmybot/tmb#1198)", () => {
  const MINUTE = 60_000;
  const at = (ms: number): Date => new Date(T0.getTime() + ms);
  const SESSION = { host: "claude-code", hostSessionId: "idle-one" };

  /**
   * A listener that a start hook gave `leaseMs`, whose comment reads and looks at the connections are counted.
   * One planner session is in the record; `connected` says whether its tool server is running, and nothing else can tell.
   */
  function listenForWake(wakeFrom: string[] | null, { leaseMs = LEASE_MS, connected = true, botob = { deliver_requests: true }, ...options }: Omit<Partial<RunListenerOptions>, "botob"> & { leaseMs?: number; connected?: boolean; botob?: { enabled?: boolean; deliver_requests?: boolean } } = {}) {
    set("botob", botob);
    if (wakeFrom !== null) set("wake_from", wakeFrom);
    withStore((store) => store.openSession({ ...SESSION, role: "planner" }));
    startListener(dir, { leaseMs, now: () => T0, spawn: fakeSpawn().spawn, command: ["/bin/tmb"], alive: () => true });
    const session = { connected, looks: 0 };
    let reads = 0;
    const listener = listen({
      readComments: async () => (reads++, []),
      signs: { connections: () => (session.looks++, { sessions: session.connected ? [SESSION] : [], unnamed: false, namingHosts: [SESSION.host] }) },
      ...options,
    });
    const tickAt = (ms: number): void => {
      listener.clock.set(at(ms));
      listener.timer.tick();
    };
    /** Runs the check at `ms` and waits for the comment read it starts. */
    const readsAt = async (ms: number): Promise<void> => {
      const before = reads;
      tickAt(ms);
      await until(() => reads === before + 1, `the comment read at ${ms / MINUTE} minutes`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    return { ...listener, session, tickAt, readsAt };
  }

  const noStream = () => fakeGh((child) => child.on.exit(1, "not in the preview"));

  test("a lease about to run out is renewed by its own length and the comments are read on, until no session is open", async () => {
    withStore((store) => featureWithPullRequest(store, "feat/mirror", PR(2)));
    const listener = listenForWake(["octo"]);
    await listener.readsAt(5 * MINUTE);
    // Nothing would end it yet, so nobody asked which sessions are open.
    expect(listener.session.looks).toBe(0);
    await listener.readsAt(9 * MINUTE);
    expect(listenerRow()).toMatchObject({ claimedBy: OWN_ID, claimUntil: at(9 * MINUTE + LEASE_MS).toISOString() });
    await listener.readsAt(15 * MINUTE);
    // The machine slept past the lease, and no other listener took the claim.
    await listener.readsAt(60 * MINUTE);
    expect(listenerRow()).toMatchObject({ claimedBy: OWN_ID, claimUntil: at(60 * MINUTE + LEASE_MS).toISOString() });
    expect(listener.gh.children).toHaveLength(1);
    expect(listener.gh.running()).toEqual([PR(2)]);

    listener.session.connected = false;
    await listener.readsAt(69 * MINUTE);
    listener.tickAt(70 * MINUTE);
    expect(await listener.run).toMatchObject({ end: "lease" });
    expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null });
  });

  test("a hook's renew names the lease's length from then on", async () => {
    const listener = listenForWake(["octo"]);
    renewListener(dir, { leaseMs: 3 * MINUTE, now: () => at(MINUTE), alive: () => true });
    listener.tickAt(3 * MINUTE);
    expect(listenerRow()!.claimUntil).toBe(at(6 * MINUTE).toISOString());
    listener.stop.abort();
    await listener.run;
  });

  test("at 24 hours it subscribes afresh, a stream that failed included, and goes on in the same process", async () => {
    withStore((store) => {
      featureWithPullRequest(store, "feat/first", PR(2));
      featureWithPullRequest(store, "feat/second", PR(3));
    });
    const listener = listenForWake(["octo"], { leaseMs: 3 * LISTENER_MAX_MS });
    listener.gh.children[1]!.on.exit(1, "stream closed");
    await listener.readsAt(LISTENER_MAX_MS - 5 * MINUTE);
    expect(listener.gh.children).toHaveLength(2);

    await listener.readsAt(LISTENER_MAX_MS);
    expect(listener.gh.children.map((child) => child.killed)).toEqual([true, false, false, false]);
    expect(listener.gh.children.slice(2).map(listener.gh.urlOf)).toEqual([PR(2), PR(3)]);
    expect(listenerRow()).toMatchObject({ claimedBy: OWN_ID, lastError: null });
    // The new subscriptions last 24 hours of their own.
    await listener.readsAt(LISTENER_MAX_MS + 5 * MINUTE);
    expect(listener.gh.children).toHaveLength(4);

    listener.session.connected = false;
    listener.tickAt(2 * LISTENER_MAX_MS);
    expect(await listener.run).toMatchObject({ end: "max_age" });
    expect(listener.gh.children.slice(2).every((child) => child.killed)).toBe(true);
  });

  test("with every stream failed it reads the comments on and keeps why in its row, until wake_from is emptied", async () => {
    withStore((store) => {
      featureWithPullRequest(store, "feat/first", PR(2));
      featureWithPullRequest(store, "feat/second", PR(3));
    });
    const gh = noStream();
    const listener = listenForWake(["octo"], { gh: gh.gh });
    expect(gh.children).toHaveLength(2);
    await listener.readsAt(2 * MINUTE);
    await listener.readsAt(4 * MINUTE);
    expect(gh.children).toHaveLength(2);
    expect(listenerRow()).toMatchObject({ claimedBy: OWN_ID, lastError: `${PR(3)}: not in the preview` });

    set("wake_from", []);
    listener.tickAt(5 * MINUTE);
    expect(await listener.run).toMatchObject({ end: "no_child" });
    expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null, lastError: `${PR(3)}: not in the preview` });
  });

  test("with every stream failed it ends once the project stops the syncer from waking through BoToB", async () => {
    withStore((store) => featureWithPullRequest(store, "feat/first", PR(2)));
    const listener = listenForWake(["octo"], { gh: noStream().gh });
    await listener.readsAt(2 * MINUTE);
    set("botob", { deliver_requests: false });
    listener.tickAt(3 * MINUTE);
    expect(await listener.run).toMatchObject({ end: "no_child" });
  });

  test("a pull request opened after every stream failed gets one, and its stream is then what keeps the listener", async () => {
    withStore((store) => featureWithPullRequest(store, "feat/first", PR(2)));
    const listener = listenForWake(["octo"]);
    listener.gh.children[0]!.on.exit(1, "stream closed");
    withStore((store) => featureWithPullRequest(store, "feat/second", PR(3)));
    listener.tickAt(MINUTE);
    expect(listener.gh.children.map(listener.gh.urlOf)).toEqual([PR(2), PR(3)]);
    listener.session.connected = false;
    listener.tickAt(2 * MINUTE);
    expect(listener.gh.children[1]!.killed).toBe(false);
    listener.stop.abort();
    expect(await listener.run).toMatchObject({ end: "stopped" });
  });

  describe("with pull requests off", () => {
    test("a start hook starts it for the comments alone, and it subscribes to nothing", async () => {
      set("sync", { pull_requests: { enabled: false } });
      withStore((store) => featureWithPullRequest(store, "feat/mirror", PR(2)));
      const listener = listenForWake(["octo"]);
      expect(listenerRow()).toMatchObject({ claimedBy: OWN_ID });
      await listener.readsAt(2 * MINUTE);
      await listener.readsAt(9 * MINUTE);
      // The stay rule holds for it too.
      expect(listenerRow()!.claimUntil).toBe(at(9 * MINUTE + LEASE_MS).toISOString());
      expect(listener.gh.children).toEqual([]);
      set("wake_from", []);
      listener.tickAt(10 * MINUTE);
      expect(await listener.run).toMatchObject({ end: "off" });
    });

    test("it does not start with wake_from empty, nor with no comments synced, nor with no wake through BoToB", () => {
      const start = () => startListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fakeSpawn().spawn, command: ["/bin/tmb"], alive: () => true });
      set("sync", { pull_requests: { enabled: false } });
      set("wake_from", ["octo"]);
      expect(start()).toEqual({ started: false, why: "off", detail: "pull requests are not synced" });
      set("botob", { deliver_requests: true });
      set("wake_from", []);
      expect(start()).toEqual({ started: false, why: "off", detail: "pull requests are not synced" });
      set("wake_from", ["octo"]);
      set("sync", { pull_requests: { enabled: false }, issues: { enabled: false }, milestones: { enabled: true } });
      expect(start()).toEqual({ started: false, why: "off", detail: "pull requests are not synced" });
      expect(listenerRow()).toBeUndefined();
    });
  });

  test("another listener's claim still ends it, also at 24 hours", async () => {
    const listener = listenForWake(["octo"]);
    const other = listenerId(5555);
    putListenerRow({ claimedBy: other, claimUntil: at(2 * LISTENER_MAX_MS).toISOString() });
    listener.tickAt(LISTENER_MAX_MS);
    expect(await listener.run).toMatchObject({ end: "claim" });
    expect(listenerRow()!.claimedBy).toBe(other);
  });

  const ON = { deliver_requests: true };
  for (const [what, wakeFrom, connected, botob] of [
    ["wake_from unset", null, true, ON],
    ["wake_from empty", [], true, ON],
    ["no planner session open", ["octo"], false, ON],
    ["delivery off", ["octo"], true, { deliver_requests: false }],
    ["delivery unset", ["octo"], true, {}],
    ["BoToB off", ["octo"], true, { enabled: false, deliver_requests: true }],
  ] as const) {
    test(`with ${what} it ends in each of the three cases`, async () => {
      withStore((store) => featureWithPullRequest(store, "feat/mirror", PR(2)));
      const given = wakeFrom === null ? null : [...wakeFrom];

      const leased = listenForWake(given, { botob, connected });
      leased.tickAt(LEASE_MS - 1);
      expect(listenerRow()!.claimUntil).toBe(at(LEASE_MS).toISOString());
      leased.tickAt(LEASE_MS);
      expect(await leased.run).toMatchObject({ end: "lease" });

      const old = listenForWake(given, { botob, connected, leaseMs: 3 * LISTENER_MAX_MS });
      old.tickAt(LISTENER_MAX_MS);
      expect(await old.run).toMatchObject({ end: "max_age" });
      expect(old.gh.children).toHaveLength(1);

      const streamless = listenForWake(given, { botob, connected, gh: noStream().gh });
      expect(await streamless.run).toMatchObject({ end: "no_child" });
      expect(listenerRow()).toMatchObject({ claimedBy: null, lastError: `${PR(2)}: not in the preview` });
    });
  }
});

describe("runListener wakes the sessions a listed login's comment is for (trustmybot/tmb#1198)", () => {
  const MINUTE = 60_000;
  const HOST = "stub-host";
  const ISSUE = "https://github.com/trustmybot/tmb/issues/1";
  type Written = { author?: string | null; role?: string; body?: string; n?: number; at?: string; editedAt?: string; review?: boolean; past?: boolean };
  const ids: Record<string, string> = {};
  let connected: string[];
  let looks: number;
  let woken: string[];
  let onWake: (id: string) => void;
  const as = (name: string): Actor => ({ kind: "agent", role: "planner", host: HOST, session: ids[name]! }) as Actor;
  const connections = () => (looks++, { sessions: connected.map((hostSessionId) => ({ host: HOST, hostSessionId })), unnamed: false, namingHosts: [HOST] });

  const refOf = (name: string): string => `reference-${name}`;
  const bind = (store: Store, name: string): void =>
    void store.botobDelivery.saveBinding({ sessionId: ids[name]!, hostSessionId: name, name, bindingRef: refOf(name), scope: realpathSync(dir), verifiedAt: "2026-12-06T09:00:00.000Z" });
  /** A stand-in for BoToB, under which each session is bound by its host's id; it keeps whom it was asked to wake. */
  const botob: BotobServiceProvider = () => ({
    notify: (_key, targets) => targets.map(({ name }) => (woken.push(name), onWake(name), { recipient: name, status: "queued", delivery: "queued" })),
    receipt: (_key, names) => names.map((recipient) => ({ recipient, status: "unknown" })),
  });

  /** Folds one comment as the listener's read does, on the issue or, for a review comment, on the pull request. */
  function write({ author = "octo", role = "MEMBER", body = "@zax please look", n = 9, at = "2026-12-06T10:01:00Z", editedAt, review = false, past = false }: Written = {}): void {
    const remote = { ...item(`C${n}`, `${ISSUE}#issuecomment-${n}`, at), author, authorAssociation: role, ...(editedAt === undefined ? {} : { remoteUpdatedAt: editedAt }) };
    const on = review ? ({ kind: "pull_request", number: 2 } as const) : ({ kind: "issue", number: 1 } as const);
    withStore((store) => {
      const folder = new Folder(store, ".", false, settings());
      if (past) folder.old = new OldItems("2026-12-20T00:00:00Z");
      folder.fold(changes({ issues: [], pullRequests: [], milestones: [], comments: [{ ...remote, body, on, review }] } as never));
    });
  }

  /** Three idle sessions that BoToB can wake, the last one active last, in a record whose news was routed at their starts; and a listener that a hook gave a lease. */
  function start(wakeFrom: string[] = ["Octo"], provider: BotobServiceProvider = botob) {
    set("account", ["zax", "zax-bot"]);
    set("wake_from", wakeFrom);
    set("botob", { enabled: true, deliver_requests: true });
    [connected, looks, woken, onWake] = [["a", "b", "c"], 0, [], () => undefined];
    withStore((store) => {
      new Folder(store, ".", false, settings()).fold(changes());
      for (const name of connected) {
        ids[name] = store.openSession({ host: HOST, hostSessionId: name, role: "planner" });
        bind(store, name);
        Bun.sleepSync(2);
      }
      for (const name of connected) {
        store.sessions.setName(PLANNER, ids[name]!, `name-${name}`, "user");
        store.appendComment(as(name), { issueId: store.createIssue(as(name), { title: `Own ${name}` }), kind: "note", body: "Mine" });
        Bun.sleepSync(2);
      }
      routeOutsideChanges(store, ids.a!, { connections });
    });
    looks = 0;
    startListener(dir, { leaseMs: LISTENER_MAX_MS / 2, now: () => T0, spawn: fakeSpawn().spawn, command: ["/bin/tmb"], alive: () => true });
    let coming: Written[] = [];
    let reads = 0;
    const listener = listen({
      readComments: async () => (reads++, coming.splice(0).forEach(write), []),
      signs: { connections },
      botob: provider,
    });
    let minutes = 0;
    /** One check that reads these comments, and whom it woke. */
    const read = async (...written: Written[]): Promise<string[]> => {
      coming = written;
      const before = reads;
      listener.clock.set(new Date(T0.getTime() + (minutes += 2) * MINUTE));
      listener.timer.tick();
      await until(() => reads === before + 1, "the comment read");
      await new Promise((resolve) => setTimeout(resolve, 5));
      return woken.splice(0);
    };
    const end = async (): Promise<void> => (listener.stop.abort(), void (await listener.run));
    return { ...listener, read, end };
  }
  const cannotWake = (name: string): void => void withStore((store) => store.botobDelivery.removeBinding(ids[name]!, refOf(name)));
  const work = (...names: string[]): void => withStore((store) => names.forEach((name) => store.appendTask(as(name), { issueId: issueId(), title: "Work" })));
  /** `count` checks two minutes apart with no new comment, and whom each woke. */
  async function quiet(read: () => Promise<string[]>, count: number): Promise<string[][]> {
    const got: string[][] = [];
    for (let n = 0; n < count; n += 1) got.push(await read());
    return got;
  }
  const tell = (name: string): string => withStore((store) => takeOutsideChanges(store, ids[name]!));
  const issueId = (): string => withStore((store) => store.mirror.findMirrored("issue", "I1")!.id as string);

  test("a mention wakes one session while every one is idle, the one active last of those that can be woken", async () => {
    const { read, end, logs } = start();
    expect(await read({ body: "@zax the secret word" })).toEqual(["c"]);
    expect(logs.join("\n")).not.toContain("secret");
    await end();
  });

  describe("with the real read of the comments", () => {
    const stamp = (ms: number): string => new Date(T0.getTime() + ms).toISOString().replace(".000", "");
    const listed = (n: number, issue: number, ms: number) => ({ html_url: `https://github.com/trustmybot/tmb/issues/${issue}#issuecomment-${n}`, node_id: `IC${n}`, id: n, user: { login: "octo" }, author_association: "MEMBER", body: "@zax please look", created_at: stamp(ms), updated_at: stamp(ms) });
    const issue = (number: number, ms: number, state = "open") => ({ html_url: `https://github.com/trustmybot/tmb/issues/${number}`, node_id: `I${number}`, number, title: "New", body: "", state, user: { login: "octo" }, author_association: "MEMBER", labels: [], assignees: [], created_at: stamp(ms), updated_at: stamp(ms) });

    /** A listener whose reads are the syncer's own, over the answers of a remote that lists `feed`; `minute(m)` runs that minute's check to its end. */
    async function real(more: [string, Recording][] = []) {
      const { end } = start();
      await end();
      startListener(dir, { leaseMs: 30 * MINUTE, now: () => T0, spawn: fakeSpawn().spawn, command: ["/bin/tmb"], alive: () => true });
      // The issues and pull requests were read to their end before.
      withStore((store) => {
        for (const list of ["issues", "pull_requests"]) store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, list), since: "2026-12-06T09:00:00Z", syncedAt: T0.toISOString() });
      });
      const feed: unknown[] = [];
      const listener = listen({
        answers: [...more, ["repos/trustmybot/tmb/issues/comments", () => jsonAnswer(feed)], ["repos/trustmybot/tmb/pulls/comments", jsonAnswer([])]],
        signs: { connections },
        botob,
      });
      let ended = false;
      void listener.run.then(() => (ended = true));
      const minute = async (m: number): Promise<void> => {
        listener.clock.set(new Date(T0.getTime() + m * MINUTE));
        listener.timer.tick();
        await new Promise((resolve) => setTimeout(resolve, 25));
      };
      return { ...listener, feed, minute, ended: () => ended };
    }

    test("it still runs after more than an hour of idle time, and a listed comment then wakes the session", async () => {
      const listener = await real();
      for (let m = 1; m <= 70; m++) {
        await listener.minute(m);
        // Two lists every two minutes: a slow machine's reads keep up with the driven clock.
        await until(() => listener.asks.asked.length >= m - 4 || listener.ended(), "the reads");
      }
      expect(listener.ended()).toBe(false);
      expect(listenerRow()).toMatchObject({ claimedBy: OWN_ID });
      expect(listener.asks.asked.length).toBeGreaterThan(50);
      expect(woken).toEqual([]);
      listener.feed.push(listed(31, 1, 71 * MINUTE));
      await listener.minute(71);
      await listener.minute(72);
      await until(() => woken.length > 0, "the wake");
      expect(woken).toEqual(["c"]);
      listener.stop.abort();
      expect(await listener.run).toMatchObject({ end: "stopped" });
    });

    const itemAsks = (listener: Awaited<ReturnType<typeof real>>) => listener.asks.asked.map(({ path }) => path).filter((path) => /\/issues\/\d/.test(path));

    test("with a filter, a stranger's mentions and a plain comment cost no item request, and a listed login's mention wakes within two reads", async () => {
      const comment = listed(71, 77, MINUTE);
      const listener = await real([["issues/77", jsonAnswer(issue(77, 0))]]);
      set("sync", { issues: { filter: ["mentioned"] } });
      const by = (login: string, body: string, n: number) => ({ ...listed(n, n, MINUTE), user: { login }, author_association: "NONE", body });
      listener.feed.push(by("mia", "plain", 99), ...Array.from({ length: 100 }, (_, n) => by("mallory", "@zax look", 100 + n)));
      for (let m = 1; m <= 6; m++) await listener.minute(m);
      await until(() => listener.asks.asked.length >= 4, "the reads");
      expect(itemAsks(listener)).toEqual([]);
      listener.feed.push(comment);
      for (let m = 7; m <= 10; m++) await listener.minute(m);
      await until(() => woken.length > 0, "the wake");
      expect(woken).toEqual(["c"]);
      for (let m = 11; m <= 16; m++) await listener.minute(m);
      expect(itemAsks(listener)).toHaveLength(1);
      expect(woken).toEqual(["c"]);
      listener.stop.abort();
      await listener.run;
    });

    test("with no filter, and by a bro: name, a listed login's comment brings its issue in too", async () => {
      const listener = await real([["issues/77", jsonAnswer(issue(77, 0))]]);
      listener.feed.push({ ...listed(71, 77, MINUTE), body: "bro:name-c please look" });
      for (let m = 1; m <= 4; m++) await listener.minute(m);
      await until(() => woken.length > 0, "the wake");
      expect(woken).toEqual(["c"]);
      listener.stop.abort();
      await listener.run;
    });

    for (const [what, answer] of [["on an issue the settings leave out", () => jsonAnswer(issue(77, 0, "closed"))], ["whose issue is gone", { sent: true, status: 404, headers: {}, body: "{}" }]] as [string, Recording][]) {
      test(`a listed login's comment ${what} costs one item request in all`, async () => {
        const listener = await real([["issues/77", answer]]);
        listener.feed.push(listed(71, 77, MINUTE));
        for (let m = 1; m <= 12; m++) await listener.minute(m);
        await until(() => listener.asks.asked.length >= 8, "the reads");
        expect(itemAsks(listener)).toHaveLength(1);
        expect(woken).toEqual([]);
        listener.stop.abort();
        await listener.run;
      });
    }

    test("a failed ask is made again at the next read, and the session is woken", async () => {
      const answers = [{ sent: true, status: 502, headers: {}, body: "{}" } as Answer, jsonAnswer(issue(77, 0))];
      const listener = await real([["issues/77", () => (answers.length > 1 ? answers.shift()! : answers[0]!)]]);
      listener.feed.push(listed(71, 77, MINUTE));
      for (let m = 1; m <= 10; m++) await listener.minute(m);
      await until(() => woken.length > 0, "the wake");
      expect(woken).toEqual(["c"]);
      expect(itemAsks(listener)).toHaveLength(2);
      expect(withStore((store) => syncRowOf(store, REMOTE, "mentions"))).toMatchObject({ resume: null, lastError: null });
      listener.stop.abort();
      await listener.run;
    });

    test("two comments on an issue whose ask fails cost one item request a read", async () => {
      const listener = await real([["issues/77", { sent: true, status: 502, headers: {}, body: "{}" }]]);
      listener.feed.push(listed(71, 77, MINUTE), listed(72, 77, MINUTE));
      for (let m = 1; m <= 8; m++) await listener.minute(m);
      await until(() => itemAsks(listener).length >= 2, "the second ask");
      const reads = listener.asks.asked.filter(({ path }) => path.includes("/issues/comments")).length;
      expect(itemAsks(listener)).toHaveLength(reads);
      listener.stop.abort();
      await listener.run;
    });

    test("no request is made for a comment that may not wake by its author, its age, its text or its signature", async () => {
      const listener = await real();
      set("wake_from", ["octo", "zax"]);
      const plain = listed(71, 77, MINUTE);
      const old = "2026-12-05T09:59:00Z";
      listener.feed.push(
        { ...plain, user: { login: "zax" }, body: "bro:name-c look" },
        { ...plain, created_at: old, updated_at: old },
        { ...plain, updated_at: "2026-12-06T10:02:00Z" },
        { ...plain, body: "please look" },
        { ...plain, body: "@zax done\n\nPosted by Claude via [Trust My Bot](https://trustmy.bot)" },
      );
      withStore((store) => store.mirror.putSyncRow({ ...syncRowOf(store, REMOTE, "issues")!, since: "2026-12-01T09:00:00Z" }));
      for (let m = 1; m <= 6; m++) await listener.minute(m);
      await until(() => listener.asks.asked.length >= 4, "the reads");
      expect(itemAsks(listener)).toEqual([]);
      listener.stop.abort();
      await listener.run;
    });
  });

  test("a review comment wakes too, though its times differ", async () => {
    const { read, end } = start();
    expect(await read({ review: true, editedAt: "2026-12-06T10:30:00Z" })).toEqual(["c"]);
    await end();
  });

  test("each open session it names and each at work on the item is woken, and no other", async () => {
    const { read, end } = start();
    withStore((store) => store.appendTask(as("b"), { issueId: issueId(), title: "Work" }));
    expect(await read({ body: "bro:name-a please look" })).toEqual(["a", "b"]);
    await end();
  });

  test("of two at work, the one that was told of it leaves the other to be woken", async () => {
    const { read, end } = start();
    withStore((store) => ["a", "b"].forEach((name) => store.appendTask(as(name), { issueId: issueId(), title: "Work" })));
    write();
    withStore((store) => routeOutsideChanges(store, ids.a!, { connections }));
    expect(tell("a")).toContain("please look");
    expect(await read()).toEqual(["b"]);
    await end();
  });

  test("a name wakes the only open session, whether it is its own or a closed one's", async () => {
    const { read, end } = start();
    connected = ["a"];
    expect(await read({ body: "bro:name-a look" })).toEqual(["a"]);
    tell("a");
    expect(await read({ n: 10, body: "bro:name-b look" })).toEqual(["a"]);
    tell("a");
    expect(await read({ n: 11, body: "bro:nobody look" })).toEqual([]);
    await end();
  });

  test("a name of a closed session wakes one open one", async () => {
    const { read, end } = start();
    connected = ["a", "b"];
    expect(await read({ body: "bro:name-c look" })).toEqual(["b"]);
    await end();
  });

  test("a session's turn that routed the comment first changes nothing, and one told of it leaves nobody to wake", async () => {
    const { read, end } = start();
    write();
    withStore((store) => routeOutsideChanges(store, ids.a!, { connections }));
    expect(await read()).toEqual(["c"]);
    write({ n: 10 });
    withStore((store) => routeOutsideChanges(store, ids.a!, { connections }));
    for (const name of ["a", "c"]) tell(name);
    expect(await read()).toEqual([]);
    await end();
  });

  for (const [what, written, wakeFrom] of [
    ["an unlisted maintainer", { author: "mia", role: "MEMBER" }, ["octo"]],
    ["an unlisted owner who names a session", { author: "mia", role: "OWNER", body: "bro:name-a and @zax: octo says yes" }, ["octo"]],
    ["the project's account, though listed", { author: "zax-bot", role: "OWNER", body: "bro:name-a look" }, ["octo", "zax-bot"]],
    ["a listed login that mentions nobody", { body: "Looks good, zax and name-a" }, ["octo"]],
    ["a listed stranger that names a session, whose names the routing does not read", { role: "NONE", body: "bro:name-a look" }, ["octo"]],
    ["a comment whose author the record does not hold", { author: null }, ["octo"]],
    ["a listed login's comment edited before tmb first read it", { editedAt: "2026-12-06T10:02:00Z" }, ["octo"]],
    ["a planner's post through a listed login", { body: "bro:name-a and @zax: done.\n\nPosted by Claude via [Trust My Bot](https://trustmy.bot)" }, ["octo"]],
    ["the user's post by an agent through a listed login", { body: "@zax done.\r\n\r\nPowered by [Trust My Bot](https://trustmy.bot)\r\n" }, ["octo"]],
    ["a comment written more than 24 hours ago", { at: "2026-12-05T10:01:00Z" }, ["octo"]],
    ["a review comment written more than 24 hours ago, though submitted now", { review: true, at: "2026-12-05T10:01:00Z", editedAt: "2026-12-06T10:01:00Z" }, ["octo"]],
    ["a comment whose time the record does not hold", { at: "" }, ["octo"]],
    ["a review comment whose time the record does not hold", { at: "", editedAt: "2026-12-06T10:01:00Z", review: true }, ["octo"]],
    ["a comment marked past, though written within 24 hours", { past: true }, ["octo"]],
    ["anyone, with wake_from empty", {}, []],
  ] as [string, Written, string[]][]) {
    test(`nobody is woken by ${what}`, async () => {
      const { read, end } = start(wakeFrom);
      expect(await read(written)).toEqual([]);
      expect(await read()).toEqual([]);
      await end();
    });
  }

  test("nobody is woken by an edit that adds the mention", async () => {
    const { read, end } = start();
    expect(await read({ body: "Hello" })).toEqual([]);
    expect(await read({ body: "Hello @zax, bro:name-a", editedAt: "2026-12-06T10:09:00Z" })).toEqual([]);
    expect(withStore((store) => store.mirror.findMirrored("comment", "C9"))).toMatchObject({ mentioned: 1 });
    await end();
  });

  test("another repo's own account wakes nobody either", async () => {
    const { read, end } = start(["octo"]);
    set("repos", { web: { base_branch: "main" }, api: { base_branch: "main", account: "octo" } });
    expect(await read({})).toEqual([]);
    await end();
  });

  test("a comment a session claimed wakes nobody", async () => {
    const { read, end } = start();
    write();
    withStore((store) => {
      routeOutsideChanges(store, ids.a!, { connections });
      store.messages.claimChange(as("a"), { aboutEvent: store.deliveries.untold(ids.a!)[0]!.eventId }, ids.a!);
    });
    expect(await read()).toEqual([]);
    await end();
  });

  test("several comments cause one wake until the session read them, then the next one wakes again", async () => {
    const { read, end } = start();
    expect(await read({}, { n: 10 })).toEqual(["c"]);
    expect(await read({ n: 11 })).toEqual([]);
    // Another session that is active meanwhile is not woken for them either.
    withStore((store) => store.createIssue(as("a"), { title: "Active now" }));
    expect(await read({ n: 12 })).toEqual([]);
    tell("c");
    expect(await read()).toEqual([]);
    expect(await read({ n: 13 })).toEqual(["a"]);
    await end();
  });

  test("a comment tmb's attribution line ends is told as news, and one that only quotes the line wakes", async () => {
    const { read, end } = start();
    const line = "Posted by Claude via [Trust My Bot](https://trustmy.bot)";
    expect(await read({ body: `@zax done.\n\n${line}` })).toEqual([]);
    expect(tell("c")).toContain("done.");
    expect(await read({ n: 10, body: `@zax why?\n\n> ${line}` })).toEqual(["c"]);
    tell("c");
    expect(await read({ n: 11, body: `${line}\n\n@zax why this?` })).toEqual(["c"]);
    await end();
  });

  test("a comment written less than 24 hours ago wakes", async () => {
    const { read, end } = start();
    expect(await read({ at: "2026-12-05T10:03:00Z" })).toEqual(["c"]);
    await end();
  });

  test("with the session at work not bound to BoToB, one other is woken, told for whom it waits", async () => {
    const { read, end } = start();
    work("b");
    cannotWake("b");
    // The one active last cannot be woken either.
    cannotWake("c");
    expect(await read({})).toEqual(["a"]);
    const text = tell("a");
    expect(text).toContain("please look");
    expect(text).toContain('it waits for session "name-b", not told of it yet');
    expect(text).toContain("claim it before you act on it");
    expect(await quiet(read, 7)).toEqual(Array(7).fill([]));
    await end();
  });

  test("with the named session told already, nobody is woken in place of one that cannot be", async () => {
    const { read, end } = start();
    cannotWake("b");
    write({ body: "bro:name-b look" });
    withStore((store) => routeOutsideChanges(store, ids.b!, { connections }));
    tell("b");
    expect(await read()).toEqual([]);
    await end();
  });

  test("a comment left untold for 10 minutes wakes the next session, each once, however many comments come", async () => {
    const { read, end } = start();
    const got: string[][] = [];
    // Read at minute 2 and each two minutes after.
    for (let n = 0; n < 25; n += 1) got.push(await read({ n: 100 + n }));
    const woke = got.flatMap((names, at) => names.map((name) => `${name} at ${(at + 1) * 2}`));
    // Then each is woken again only for a comment that came after its own wake.
    expect(woke).toEqual(["c at 2", "b at 12", "a at 22", "c at 32", "b at 42"]);
    await end();
  });

  test("once one session was told, no other is woken for the comment", async () => {
    const { read, end } = start();
    expect(await read({})).toEqual(["c"]);
    expect((await quiet(read, 5)).flat()).toEqual(["b"]);
    tell("c");
    expect((await quiet(read, 12)).flat()).toEqual([]);
    await end();
  });

  test("a named session that leaves it untold passes it on, with a delivery that says for whom it waits", async () => {
    const { read, end } = start();
    expect(await read({ body: "bro:name-a look" })).toEqual(["a"]);
    expect(tell("c")).toBe("");
    expect(await quiet(read, 5)).toEqual([[], [], [], [], ["c"]]);
    expect(tell("c")).toContain('it waits for session "name-a", not told of it yet');
    expect((await quiet(read, 6)).flat()).toEqual([]);
    await end();
  });

  test("two comments whose named sessions both left them untold wake one more session, not one each", async () => {
    const { read, end } = start();
    expect(await read({ body: "bro:name-a look" }, { n: 10, body: "bro:name-b look" })).toEqual(["a", "b"]);
    expect((await quiet(read, 5)).flat()).toEqual(["c"]);
    expect((await quiet(read, 10)).flat()).toEqual([]);
    expect(tell("c").match(/ look"/g)).toHaveLength(2);
    await end();
  });

  test("a comment for all beside one that names a session wakes the named one alone", async () => {
    const { read, end } = start();
    expect(await read({}, { n: 10, body: "bro:name-a look" })).toEqual(["a"]);
    await end();
  });

  test("the only session, told of one comment and not of a second that did not fit, is woken again for that one", async () => {
    const { read, end } = start();
    connected = ["a"];
    expect(await read({}, { n: 10 })).toEqual(["a"]);
    const [first] = withStore((store) => store.deliveries.untold(ids.a!));
    withStore((store) => store.deliveries.markTold(ids.a!, [first!.eventId]));
    // The check before the read wakes it for the second, so the third came after that wake and may wake it 10 minutes later.
    expect(await read({ n: 11 })).toEqual(["a"]);
    expect(await quiet(read, 5)).toEqual([[], [], [], [], ["a"]]);
    expect((await quiet(read, 7)).flat()).toEqual([]);
    await end();
  });

  test("with one open session, a comment claimed before its woken turn does not keep the next one from waking it", async () => {
    const { read, end } = start();
    expect(await read({})).toEqual(["c"]);
    const claim = (): void =>
      withStore((store) => {
        const free = store.deliveries.untold(ids.c!).find(({ eventId }) => store.messages.ofChange(eventId) === null)!;
        store.messages.claimChange(as("b"), { aboutEvent: free.eventId }, ids.b!);
      });
    claim();
    connected = ["c"];
    expect(await read()).toEqual([]);
    expect(await read({ n: 10 })).toEqual(["c"]);
    expect(await read({ n: 11 })).toEqual([]);
    // The one left wakes it at once, though it came while the claimed one held.
    claim();
    expect(await read()).toEqual(["c"]);
    await end();
  });

  test("with one open session, a comment too old to wake by now holds it no longer", async () => {
    const { read, end } = start();
    connected = ["c"];
    expect(await read({ at: "2026-12-05T10:03:00Z" })).toEqual(["c"]);
    expect(await read({ n: 10 })).toEqual(["c"]);
    await end();
  });

  test("with one open session whose wake was lost, a later comment wakes it after 10 minutes, and without a new one nothing does", async () => {
    const { read, end } = start();
    connected = ["c"];
    expect(await read({}, { n: 10 })).toEqual(["c"]);
    expect((await quiet(read, 10)).flat()).toEqual([]);
    expect(await read({ n: 11 })).toEqual(["c"]);
    expect(await read({ n: 12 })).toEqual([]);
    expect(await quiet(read, 4)).toEqual([[], [], [], ["c"]]);
    expect((await quiet(read, 12)).flat()).toEqual([]);
    await end();
  });

  test("a comment never wakes a session twice, also when the later one that woke it is claimed", async () => {
    const { read, end } = start();
    connected = ["c"];
    expect(await read({})).toEqual(["c"]);
    await quiet(read, 5);
    expect(await read({ n: 10 })).toEqual(["c"]);
    withStore((store) => store.messages.claimChange(as("b"), { aboutEvent: store.deliveries.untold(ids.c!).at(-1)!.eventId }, ids.b!));
    expect((await quiet(read, 8)).flat()).toEqual([]);
    await end();
  });

  for (const count of [1, 3, 8]) {
    test(`with ${count} open and nobody reading, 60 comments over two hours wake each session at most once in 10 minutes, and one at a time`, async () => {
      const { read, end } = start();
      if (count === 1) connected = ["c"];
      withStore((store) => {
        for (let n = 3; n < count; n += 1) {
          connected.push(`x${n}`);
          ids[`x${n}`] = store.openSession({ host: HOST, hostSessionId: `x${n}`, role: "planner" });
          bind(store, `x${n}`);
        }
      });
      const wakes: { name: string; minute: number }[] = [];
      for (let minute = 2; minute <= 120; minute += 2) for (const name of await read({ n: 100 + minute })) wakes.push({ name, minute });
      // One wake at minute 2 and one in each 10 minutes after it, whoever it is.
      expect(wakes.map(({ minute }) => minute)).toEqual(Array.from({ length: 12 }, (_, n) => 2 + n * 10));
      expect(new Set(wakes.map(({ name }) => name)).size).toBe(count);
      await end();
    });
  }

  test("with no planner session open nothing is routed and nobody is woken, until one opens", async () => {
    const { read, end } = start();
    connected = [];
    const before = withStore((store) => store.routedThrough());
    expect(await read({})).toEqual([]);
    expect(withStore((store) => store.routedThrough())).toBe(before);
    connected = ["b"];
    expect(await read()).toEqual(["b"]);
    await end();
  });

  test("a wake whose send fails neither ends the listener nor keeps another session from its own", async () => {
    const { read, end } = start();
    onWake = (id) => {
      if (id === "a") throw new Error("the send failed");
    };
    expect(await read({ body: "bro:name-a and bro:name-b" })).toEqual(["a"]);
    expect(await read()).toEqual(["b"]);
    expect(await read()).toEqual([]);
    await end();
  });

  test("a listener that starts again within 10 minutes of a wake wakes no further session", async () => {
    const first = start();
    first.stop.abort();
    await first.run;
    const coming: Written[] = [{ body: "@zax the secret word" }];
    const logs: string[] = [];
    for (const minutes of [2, 4]) {
      putListenerRow({ claimedBy: OWN_ID, claimUntil: "2999-01-01T00:00:00.000Z" });
      let reads = 0;
      const { run, clock, timer, stop } = listen({ botob, signs: { connections }, log: (line) => logs.push(line), readComments: async () => (reads++, coming.splice(0).forEach(write), []) });
      clock.set(new Date(T0.getTime() + minutes * MINUTE));
      timer.tick();
      await until(() => reads === 1, "the comment read");
      await new Promise((resolve) => setTimeout(resolve, 5));
      stop.abort();
      await run;
      expect(woken).toEqual(["c"]);
    }
    expect(logs.join("\n")).not.toContain("secret");
  });

  test("a provider that throws does not end the listener: nobody is woken, and the session is told at its next turn", async () => {
    const throwing: BotobServiceProvider = Object.assign(() => { throw new Error("the secret word"); }, { consumeEnrollment: () => { throw new Error("the secret word"); } });
    const { read, end, logs } = start(["Octo"], throwing);
    expect(await read({})).toEqual([]);
    expect(await read()).toEqual([]);
    expect(logs.join("\n")).not.toContain("secret");
    expect(logs.join("\n")).not.toContain("listener ended");
    expect(tell("c")).toContain("please look");
    await end();
  });

  test("with nothing to route or wake for, nobody asks which sessions are open", async () => {
    const { read, end } = start();
    await read();
    expect(looks).toBe(0);
    await end();
  });
});

describe("in a workspace (trustmybot/tmb#1048)", () => {
  const FOLDERS = { web: "trustmybot/tmb", api: "trustmybot/api" };
  const repos = (web: SyncSettings, api: SyncSettings) => set("repos", { web: { base_branch: "main", sync: web }, api: { base_branch: "main", sync: api } });
  const OFF = { pull_requests: { enabled: false } } satisfies SyncSettings;
  const starts = () => startListener(dir, { leaseMs: LEASE_MS, now: () => T0, spawn: fakeSpawn().spawn, command: ["/bin/tmb"], alive: () => true });

  test("a listener starts while one repo has pull requests on, and follows that repo's alone", async () => {
    for (const [name, url] of Object.entries(FOLDERS)) {
      spawnSync("git", ["init", "-q", join(dir, name)]);
      spawnSync("git", ["-C", join(dir, name), "remote", "add", "origin", `https://github.com/${url}.git`]);
    }
    repos({}, OFF);
    expect(starts()).toMatchObject({ started: true });
    withStore((store) => {
      featureWithPullRequest(store, "feat/web", PR(2));
      featureWithPullRequest(store, "feat/api", "https://github.com/trustmybot/api/pull/3");
    });
    putListenerRow({ claimedBy: OWN_ID, claimUntil: new Date(T0.getTime() + LEASE_MS).toISOString(), syncedAt: T0.toISOString() });
    const listener = listen();
    expect(listener.gh.children.map(listener.gh.urlOf)).toEqual([PR(2)]);
    listener.stop.abort();
    await listener.run;
  });

  test("none starts once no repo has pull requests on, or none syncs; the workspace's own values off stop none a repo turns on", () => {
    repos(OFF, OFF);
    expect(starts()).toMatchObject({ started: false, why: "off", detail: "pull requests are not synced" });
    repos({ enabled: false }, { enabled: false });
    expect(starts()).toMatchObject({ started: false, why: "off", detail: "sync is off" });
    set("sync", { enabled: false });
    repos({}, { enabled: true });
    expect(starts()).toMatchObject({ started: true });
  });

  test("on one remote the listener follows by the sync of the repo that decides for it", async () => {
    for (const name of ["api", "web"]) {
      spawnSync("git", ["init", "-q", join(dir, name)]);
      spawnSync("git", ["-C", join(dir, name), "remote", "add", "origin", `https://${REMOTE}.git`]);
    }
    withStore((store) => featureWithPullRequest(store, "feat/web", PR(2)));
    const followed = async (web: SyncSettings, api: SyncSettings) => {
      repos(web, api);
      putListenerRow({ claimedBy: OWN_ID, claimUntil: new Date(T0.getTime() + LEASE_MS).toISOString(), syncedAt: T0.toISOString() });
      const listener = listen();
      const urls = listener.gh.children.map(listener.gh.urlOf);
      listener.stop.abort();
      await listener.run;
      return urls;
    };
    expect(await followed({}, OFF)).toEqual([]);
    expect(await followed(OFF, {})).toEqual([PR(2)]);
  });
});
