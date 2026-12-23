// A session start's hook with the real brief poll, syncBriefly, on recorded answers from a GitHub origin:
// what the poll folds into the record, or fails to, before the session start answers. No network.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HookCommand, type SessionStartSync } from "../../../src/cli/commands/hook.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { openProjectStore, type Store } from "../../../src/engine/index.ts";
import { type Ask, LISTENER_ROW, syncBriefly } from "../../../src/syncer/index.ts";
import { everyList, onePage, recorded, type Recording, recordedAsk } from "../../unit/syncer/sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const UNREAD = "The remote could not be read";
const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
let project: string;

/** Settings that wire the role's hook as `tmb init` does, so the role goes out in its own hook and not in the state's text (trustmybot/tmb#558). */
function wireRoleHook(project: string): void {
  mkdirSync(path.join(project, ".claude"), { recursive: true });
  const command = `"${process.execPath}" "/tmb/src/cli/index.ts" hook session-start-role`;
  writeFileSync(path.join(project, ".claude", "settings.local.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] } }));
}

beforeEach(() => {
  delete process.env.CLAUDE_PROJECT_DIR;
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-session-poll-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
  wireRoleHook(project);
});

afterEach(() => {
  if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
  rmSync(project, { recursive: true, force: true });
});

/** Runs `tmb hook <event>` in this process with the given poll; returns its exit code and the context it answered. */
async function hook(event: string, sync: SessionStartSync) {
  let out = "";
  const ports = {
    env: process.env,
    stdin: { isTTY: false },
    stdout: { write: (text: string) => ((out += text), true), isTTY: false },
    stderr: { write: () => true, isTTY: false },
    execPath: process.execPath,
    pid: process.pid,
    ppid: process.ppid,
    platform: process.platform,
    cwd: () => project,
    main: Bun.main,
    readStdin: async () => JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: project }),
    once: () => undefined,
    exit: () => undefined,
  } as unknown as ProcessPorts;
  // A session start on GitHub starts the session listener too; a stand-in spawns it, so no real process runs.
  const code = await new HookCommand(new Runtime(ports), sync, { spawn: () => 4242, alive: () => true }).run([event]);
  return { code, context: out === "" ? "" : (JSON.parse(out).hookSpecificOutput.additionalContext as string) };
}

function createIssue(title: string): void {
  withRecord((store) => store.createIssue(PLANNER, { title }));
}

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
