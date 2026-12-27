// git's pre-push hook and the review marks that wait for a push: an allowed push of a tip whose newest
// mark is not sent starts one `tmb sync marks` of its own, and nothing about that process reaches the push.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrePushCommand } from "../../../src/cli/commands/pre-push.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { git } from "../../lib/git.ts";
import { a, PLANNER, scratch, setUpEachTest, withStore, workspace, ZERO } from "../engine/workspace/workspace-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** How the hook starts the process; undefined starts it for real, detached. */
type Spawn = ConstructorParameters<typeof PrePushCommand>[1];

const SENT_AT = "2026-01-01T00:00:00.000Z";
let tip: string;
let spawned: { command: readonly string[]; cwd: string; logFile: string; env?: NodeJS.ProcessEnv }[];
const spawn: NonNullable<Spawn> = (command, options) => (spawned.push({ command, ...options }), 7);

beforeEach(() => {
  spawned = [];
  git(a, "config", "remote.origin.url", "https://github.com/example/a.git");
  git(a, "checkout", "-q", "-b", "feat/x");
  git(a, "commit", "-q", "--allow-empty", "-m", "x");
  tip = git(a, "rev-parse", "HEAD");
});

function mark(sentAt: string | null): void {
  withStore((store) => {
    const featureId = store.findFeature("feat/x")?.id ?? store.createFeature(PLANNER, { name: "feat/x", repo: "a", baseBranch: "dev", baseCommit: git(a, "rev-parse", "dev") });
    store.recordReviewMark(PLANNER, { featureId, commitSha: tip, kind: "fail", state: "failure", sentAt, description: "Failed" });
  });
}

/** Runs the hook as git does in `cwd`, for a push of the tip to `remoteRef`. */
async function hook({ cwd = a, remoteRef = "refs/heads/feat/x", sha = tip, start = spawn as Spawn | "real", program = "/bin/tmb" } = {}) {
  let output = "";
  const stream = { write: (text: string) => ((output += text), true), isTTY: false };
  const ports = {
    env: { ...process.env, GIT_DIR: path.join(a, ".git", "worktrees", "gone"), GIT_PREFIX: "", KEPT: "yes" },
    stdin: { isTTY: false },
    stdout: stream,
    stderr: stream,
    execPath: program,
    pid: process.pid,
    ppid: process.ppid,
    platform: process.platform,
    cwd: () => cwd,
    main: "/src/index.ts",
    readStdin: async () => `refs/heads/feat/x ${sha} ${remoteRef} ${ZERO}\n`,
    once: () => undefined,
    exit: () => undefined,
  } as unknown as ProcessPorts;
  const code = await new PrePushCommand(new Runtime(ports), start === "real" ? undefined : start).run(["--project", "..", "origin"]);
  return { code, output };
}

describe("an allowed push whose tip's mark waits", () => {
  test("starts one process in the project's folder, with none of the variables git gives a hook", async () => {
    mark(null);
    expect(await hook()).toEqual({ code: 0, output: "" });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]).toMatchObject({ command: ["/bin/tmb", "/src/index.ts", "sync", "marks", a, tip], cwd: workspace, logFile: path.join(workspace, ".tmb", "review-marks.log") });
    expect(spawned[0]!.env).toMatchObject({ KEPT: "yes", PATH: process.env.PATH });
    expect(Object.keys(spawned[0]!.env!).filter((name) => name === "GIT_DIR" || name === "GIT_PREFIX")).toEqual([]);
  });

  test("goes on as before when the start throws", async () => {
    mark(null);
    const start: Spawn = () => {
      throw new Error("no process left");
    };
    expect(await hook({ start })).toEqual({ code: 0, output: "" });
  });

  for (const what of ["hangs", "fails"] as const) {
    test(`goes on as before, and at once, when the process ${what}`, async () => {
      mark(null);
      const program = path.join(scratch, "program");
      // The one that hangs ends with the test, whose folder is then removed.
      writeFileSync(program, `#!/bin/sh\n${what === "hangs" ? `while [ -d '${scratch}' ]; do sleep 0.1; done` : "echo broken >&2; exit 1"}\n`);
      chmodSync(program, 0o755);
      expect(await hook({ program, start: "real" })).toEqual({ code: 0, output: "" });
      expect(existsSync(path.join(workspace, ".tmb", "review-marks.log"))).toBe(true);
    });
  }
});

describe("a push that starts nothing", () => {
  test("no mark on its tip", async () => {
    expect((await hook()).code).toBe(0);
    expect(spawned).toEqual([]);
  });

  test("a tip whose newest mark is sent, though an older one is not", async () => {
    mark(null);
    mark(SENT_AT);
    expect((await hook()).code).toBe(0);
    expect(spawned).toEqual([]);
  });

  test("a refused push", async () => {
    mark(null);
    expect((await hook({ remoteRef: "refs/heads/dev" })).code).toBe(1);
    expect(spawned).toEqual([]);
  });

  test("an origin that is a local folder", async () => {
    mark(null);
    git(a, "config", "remote.origin.url", path.join(scratch, "a-origin.git"));
    expect((await hook()).code).toBe(0);
    expect(spawned).toEqual([]);
  });

  test("a deleted branch", async () => {
    mark(null);
    expect((await hook({ sha: ZERO, remoteRef: "refs/heads/other" })).code).toBe(0);
    expect(spawned).toEqual([]);
  });
});
