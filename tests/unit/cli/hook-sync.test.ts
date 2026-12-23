// A session start polls the project's remote before it briefs: the state's hook waits for the poll
// only so long, answers from the record either way, and gives up a poll still running once it has
// answered, so nothing runs on after the hook. The role's hook only reads, and other events never poll.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HookCommand, SESSION_START_SYNC_WAIT_MS, type SessionStartSync } from "../../../src/cli/commands/hook.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { emptySyncRow, openProjectStore, type Store } from "../../../src/engine/index.ts";
import { type Ask, LISTENER_ROW, syncBriefly, type SyncOutcome } from "../../../src/syncer/index.ts";
import { everyList, onePage, recorded, type Recording, recordedAsk } from "../syncer/sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
let project: string;
/** What happened, in order: each poll asked for, each answer written, each poll given up. */
let steps: string[];

/** Settings that wire the role's hook as `tmb init` does, so the role goes out in its own hook and not in the state's text (trustmybot/tmb#558). */
function wireRoleHook(project: string): void {
  mkdirSync(path.join(project, ".claude"), { recursive: true });
  const command = `"${process.execPath}" "/tmb/src/cli/index.ts" hook session-start-role`;
  writeFileSync(path.join(project, ".claude", "settings.local.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] } }));
}

beforeEach(() => {
  // The host's own variable would name the project this test runs in, not the one under test.
  delete process.env.CLAUDE_PROJECT_DIR;
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-hook-sync-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
  wireRoleHook(project);
  steps = [];
});

afterEach(() => {
  if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
  rmSync(project, { recursive: true, force: true });
});

/** Runs `tmb hook <event>` in this process with the given poll; returns its exit code and what it wrote to stdout. */
async function hook(event: string, sync: SessionStartSync, stdin = JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: project })) {
  let out = "";
  const write = (text: string) => {
    out += text;
    steps.push("answer");
    return true;
  };
  const ports = {
    env: process.env,
    stdin: { isTTY: false },
    stdout: { write, isTTY: false },
    stderr: { write: () => true, isTTY: false },
    execPath: process.execPath,
    pid: process.pid,
    ppid: process.ppid,
    platform: process.platform,
    cwd: () => project,
    main: Bun.main,
    readStdin: async () => stdin,
    once: () => undefined,
    exit: () => undefined,
  } as unknown as ProcessPorts;
  // A session start on GitHub starts the session listener too; a stand-in spawns it, so no real process runs.
  const code = await new HookCommand(new Runtime(ports), sync, { spawn: () => 4242, alive: () => true }).run([event]);
  return { code, context: out === "" ? "" : (JSON.parse(out).hookSpecificOutput.additionalContext as string) };
}

/** A poll that ends, or does not, within the wait; `during` runs while the hook waits for it; `outcomes` is what it did once ended. */
function poll(ended: boolean, during: () => void = () => undefined, outcomes: SyncOutcome[] = []): SessionStartSync {
  return async (projectDir, waitMs) => {
    steps.push(`poll ${projectDir} ${waitMs}`);
    during();
    return {
      ended: () => ended,
      outcomes: () => (ended ? outcomes : null),
      giveUp: () => {
        steps.push("give up");
        return !ended;
      },
    };
  };
}

function createIssue(title: string): void {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  opened.store.createIssue(PLANNER, { title });
  opened.store.close();
}

test("the state's hook polls the session's project first, and briefs with what the poll brought in", async () => {
  const { code, context } = await hook("session-start", poll(true, () => createIssue("Opened on the remote")));
  expect(code).toBe(0);
  expect(context).toContain("Opened on the remote");
  expect(steps).toEqual([`poll ${project} ${SESSION_START_SYNC_WAIT_MS}`, "answer", "give up"]);
});

test("a poll still running at the wait is given up after the brief from the record as it is", async () => {
  createIssue("Already in the record");
  const { code, context } = await hook("session-start", poll(false));
  expect(code).toBe(0);
  expect(context).toContain("Already in the record");
  expect(steps).toEqual([`poll ${project} ${SESSION_START_SYNC_WAIT_MS}`, "answer", "give up"]);
});

test("a poll that cannot start never fails the session start", async () => {
  createIssue("Already in the record");
  const { code, context } = await hook("session-start", async () => {
    throw new Error("no syncer");
  });
  expect(code).toBe(0);
  expect(context).toContain("Already in the record");
});

test("the role's hook only reads, and no other event polls", async () => {
  expect((await hook("session-start-role", poll(true))).context).not.toBe("");
  await hook("user-prompt-submit", poll(true), JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd: project }));
  await hook("session-end", poll(true), JSON.stringify({ hook_event_name: "SessionEnd", cwd: project }));
  expect(steps.filter((step) => step !== "answer")).toEqual([]);
});

const REMOTE = "github.com/trustmybot/tmb";
const UNREAD = "The remote could not be read";

function syncedAt(at: string): void {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  opened.store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "issues"), syncedAt: at });
  opened.store.close();
}

test("a poll that could not reach the remote adds one line naming the reason and the last sync", async () => {
  syncedAt("2026-11-29T08:00:00.000Z");
  const noNetwork: SyncOutcome = { repo: ".", remote: REMOTE, ok: false, cannot: "no_network", why: "could not reach api.github.com" };
  const { code, context } = await hook("session-start", poll(true, () => undefined, [noNetwork]));
  expect(code).toBe(0);
  const lines = context.split("\n").filter((line) => line.includes(UNREAD));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("no_network: could not reach api.github.com");
  expect(lines[0]).toContain("last synced 2026-11-29T08:00:00.000Z");
});

test("the session listener's start is not the last sync in the unread-remote line", async () => {
  syncedAt("2026-11-29T08:00:00.000Z");
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  opened.store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, LISTENER_ROW), syncedAt: "2026-11-30T09:00:00.000Z" });
  opened.store.close();
  const noNetwork: SyncOutcome = { repo: ".", remote: REMOTE, ok: false, cannot: "no_network", why: "offline" };
  const { context } = await hook("session-start", poll(true, () => undefined, [noNetwork]));
  expect(context).toContain("last synced 2026-11-29T08:00:00.000Z");
  expect(context).not.toContain("2026-11-30T09:00:00.000Z");
});

test("a remote never synced is said to be never synced", async () => {
  const noSignIn: SyncOutcome = { repo: ".", remote: REMOTE, ok: false, cannot: "no_sign_in", why: "gh is not signed in" };
  const { context } = await hook("session-start", poll(true, () => undefined, [noSignIn]));
  expect(context).toContain(`${UNREAD}, so this brief is from the record as it is: ${REMOTE} (no_sign_in: gh is not signed in; never synced).`);
});

test("a poll that read, was held, is off, met an origin not on GitHub or did not end adds no line", async () => {
  const outcomes: SyncOutcome[][] = [
    [{ repo: ".", remote: REMOTE, ok: true, changed: true, count: { created: 1, updated: 0, skipped: 0 }, incomplete: [], fullPass: false }],
    [{ repo: ".", remote: REMOTE, ok: false, cannot: "held", why: "claimed until later", until: "2026-11-30T00:02:00.000Z" }],
    [{ repo: ".", remote: null, ok: false, cannot: "off", why: "issue sync is off" }],
    [{ repo: ".", remote: null, ok: false, cannot: "not_github", why: "origin names no GitHub repository" }],
  ];
  for (const done of outcomes) expect((await hook("session-start", poll(true, () => undefined, done))).context).not.toContain(UNREAD);
  const noNetwork: SyncOutcome = { repo: ".", remote: REMOTE, ok: false, cannot: "no_network", why: "offline" };
  expect((await hook("session-start", poll(false, () => undefined, [noNetwork]))).context).not.toContain(UNREAD);
});

// The cases below run the real brief poll, syncBriefly, on recorded answers from a GitHub origin: what
// the poll folds into the record, or fails to, before the session start answers. No network.
const ORIGIN_REMOTE = "github.com/trustmybot/tmb";
/** The recorded pull requests' first one, which the recordings hold open. */
const PULL_REQUEST_URL = "https://github.com/trustmybot/tmb/pull/299";
const SYNCER = { kind: "tmb", source: "syncer" };

/** Gives the project a GitHub origin, and a `gh` first on PATH that always fails, so nothing reaches GitHub. */
function onGithub(): () => void {
  spawnSync("git", ["init", "-q", project]);
  spawnSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git"]);
  const bin = path.join(project, ".no-gh");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "gh"), "#!/bin/sh\necho 'gh is not reachable in this test' >&2\nexit 1\n", { mode: 0o755 });
  const pathBefore = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${pathBefore}`;
  return () => void (process.env.PATH = pathBefore);
}

/** The real brief poll, asking through `ask`, waited for `waitMs` rather than the hook's own wait. */
const realPoll =
  (ask: Ask, waitMs?: number): SessionStartSync =>
  (projectDir, hookWaitMs) =>
    syncBriefly(projectDir, waitMs ?? hookWaitMs, { askFor: () => ask });

function withRecord<T>(work: (store: Store) => T): T {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return work(opened.store);
  } finally {
    opened.store.close();
  }
}

test("a session start whose poll folds a merged pull request moves its feature branch to merged, and still briefs", async () => {
  const restore = onGithub();
  try {
    const featureId = withRecord((store) => {
      const id = store.createFeature(PLANNER, { name: "docs/plugin-structure", baseBranch: "dev", baseCommit: "abc1234" });
      store.updateFeature(PLANNER, id, { prUrl: PULL_REQUEST_URL, state: "pr_open" });
      return id;
    });
    createIssue("Already in the record");
    const merged = onePage(recorded("pulls")).replace('"closed_at": null,\n  "merged_at": null', '"closed_at": "2026-11-28T00:00:00Z",\n  "merged_at": "2026-11-28T00:00:00Z"').replace('"state": "open"', '"state": "closed"');
    expect(merged).toContain('"merged_at": "2026-11-28T00:00:00Z"');
    const answers = everyList().map(([key, raw]): [string, Recording] => [key, key === "/pulls?" ? merged : raw]);

    const { code, context } = await hook("session-start", realPoll(recordedAsk(answers).ask));
    expect(code).toBe(0);
    expect(context).toContain("Already in the record");
    withRecord((store) => {
      expect(store.getFeature(featureId)!.state).toBe("merged");
      expect(store.history(featureId).at(-1)).toMatchObject({ type: "updated", data: { state: "merged" }, actor: SYNCER });
    });
  } finally {
    restore();
  }
});

test("a session start whose poll fails briefs anyway, and the failure is kept in the record, never thrown", async () => {
  const restore = onGithub();
  try {
    createIssue("Already in the record");
    const failing: Ask = async () => {
      throw new Error("the remote answered nonsense");
    };
    const { code, context } = await hook("session-start", realPoll(failing));
    expect(code).toBe(0);
    expect(context).toContain("Already in the record");
    expect(context).toContain(`${UNREAD}, so this brief is from the record as it is: ${ORIGIN_REMOTE} (failed: the remote answered nonsense; never synced).`);
    withRecord((store) => {
      // The listener's row is the session listener's, not the poll's.
      const rows = store.mirror.syncRows(ORIGIN_REMOTE).filter((row) => row.list !== LISTENER_ROW);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row).toMatchObject({ lastError: "failed: the remote answered nonsense", syncedAt: null, claimedBy: null });
    });
  } finally {
    restore();
  }
});

test("a session start whose poll times out briefs anyway, and gives the poll's claim back so the next one runs at once", async () => {
  const restore = onGithub();
  try {
    createIssue("Already in the record");
    let asked = false;
    // An ask that never answers, as a remote that hangs: the poll is still running at the wait.
    const hanging: Ask = () => new Promise(() => void (asked = true));
    const { code, context } = await hook("session-start", realPoll(hanging, 50));
    expect(code).toBe(0);
    expect(asked).toBe(true);
    expect(context).toContain("Already in the record");
    expect(context).not.toContain(UNREAD);
    withRecord((store) => {
      // The listener's row is the session listener's, not the poll's.
      const rows = store.mirror.syncRows(ORIGIN_REMOTE).filter((row) => row.list !== LISTENER_ROW);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row).toMatchObject({ claimedBy: null, claimUntil: null, syncedAt: null });
    });
  } finally {
    restore();
  }
});
