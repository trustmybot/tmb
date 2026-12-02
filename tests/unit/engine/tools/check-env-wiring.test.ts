// The host's list of variables a check must not inherit reaches the checks through the tool
// server's session: ToolSession → the operation's context → check_dry_run and task_close.
// The host variable here is made up, so this test names no host.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { openProjectStore, writeSetting } from "../../../../src/engine/index.ts";
import { git } from "../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HOST_VARIABLE = "HOST_PROJECT_DIR";
const FEATURE = "feat/wiring";
/** Fails when the check can see the host variable. */
const CHECK = `"${process.execPath}" -e "process.exit(process.env.${HOST_VARIABLE} ? 1 : 0)"`;

let project: string;
let saved: string | undefined;
const sessions: ToolSession[] = [];

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-check-env-wiring-")));
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "t");
  git(project, "config", "user.email", "t@example.com");
  writeFileSync(path.join(project, ".gitignore"), ".tmb/\n");
  writeFileSync(path.join(project, "README.md"), "hello\n");
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "first");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  writeSetting(opened.store, { kind: "human" }, "base_branch", "main");
  writeSetting(opened.store, { kind: "human" }, "checks", [CHECK]);
  writeSetting(opened.store, { kind: "human" }, "branching_strategy", "feature-branch");
  opened.store.close();
  saved = process.env[HOST_VARIABLE];
  // A dummy under a folder that does not exist: nothing real is pointed at.
  process.env[HOST_VARIABLE] = path.join(tmpdir(), "tmb-check-env-wiring-does-not-exist", "project");
});

afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  if (saved === undefined) delete process.env[HOST_VARIABLE];
  else process.env[HOST_VARIABLE] = saved;
  rmSync(project, { recursive: true, force: true });
});

/** A tool session as the command line builds it, with or without the host's list. */
function session(hostCheckVariables?: readonly string[]): ToolSession {
  const opened = new ToolSession(project, "test-host", false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, null, undefined, hostCheckVariables);
  sessions.push(opened);
  return opened;
}

async function call(on: ToolSession, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; answer: string }> {
  const result = await on.call(name, args);
  return { isError: result.isError === true, answer: (result.content[0] as { text: string }).text };
}

describe("check_dry_run", () => {
  test("with the host's list, the check does not see a listed variable", async () => {
    const result = await call(session([HOST_VARIABLE]), "check_dry_run", { role: "planner" });
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.answer)).toMatchObject({ passed: true, results: [{ command: CHECK, status: "passed" }] });
  });

  test("without the list, the same check sees the variable and fails", async () => {
    const result = await call(session(), "check_dry_run", { role: "planner" });
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.answer)).toMatchObject({ passed: false, results: [{ command: CHECK, status: "failed", exitCode: 1 }] });
  });
});

describe("task_close", () => {
  /** Starts a task through the session and commits a change in its worktree; returns the task's id. */
  async function committedTask(on: ToolSession): Promise<string> {
    expect((await call(on, "feature_start", { role: "planner", name: FEATURE })).isError).toBe(false);
    const issue = JSON.parse((await call(on, "issue_create", { role: "planner", title: "The goal" })).answer) as { id: string };
    const started = await call(on, "task_start", {
      role: "planner",
      issue_id: issue.id,
      kind: "code",
      intent: "Add the work",
      files: ["src/a"],
      criteria: ["SC1: it works"],
    });
    expect(started.isError).toBe(false);
    const task = JSON.parse(started.answer) as { id: string; worktree: string };
    mkdirSync(path.join(task.worktree, "src/a"), { recursive: true });
    writeFileSync(path.join(task.worktree, "src/a/work.ts"), "export const work = 1;\n");
    git(task.worktree, "add", ".");
    git(task.worktree, "commit", "-q", "-m", "work");
    return task.id;
  }

  test("with the host's list, the close's checks do not see a listed variable", async () => {
    const on = session([HOST_VARIABLE]);
    const id = await committedTask(on);
    const closed = await call(on, "task_close", { role: "worker", id });
    expect(closed.answer).not.toContain("stays in progress");
    expect(closed.isError).toBe(false);
  });

  test("without the list, the close's check sees the variable and the close is refused", async () => {
    const on = session();
    const id = await committedTask(on);
    const closed = await call(on, "task_close", { role: "worker", id });
    expect(closed.isError).toBe(true);
    expect(closed.answer).toContain("exited 1");
    expect(closed.answer).toContain("stays in progress");
  });
});
