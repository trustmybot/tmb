// feature_abandon and the tasks on the branch (logic finding 12): a task in progress or in review
// refuses the abandon, and a failed task is abandoned with the branch, with the branch's reason.
// The session-start line for a truest task whose pull request closed without a merge (finding 16)
// names a new task_pr while its commit is covered, else a reopen, rework or abandon.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { closedUnmergedTasks, featureDrop, featureStart, HandlerError, issueCreate, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const SYNCER: Actor = { kind: "tmb", source: "syncer", remote: "the-merger" };
const FEATURE = "feat/goal";

let project: string;
let store: Store;
let issueId: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-feature-drop-failed-")));
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "t");
  git(project, "config", "user.email", "t@example.com");
  writeFileSync(path.join(project, ".gitignore"), ".tmb/\n");
  writeFileSync(path.join(project, "README.md"), "hello\n");
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "first");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "checks", ["echo project check"]);
  writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
  issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const context = () => ({ projectDir: project });

function refusal(call: () => unknown): HandlerError {
  try {
    call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

function startTask(): string {
  return taskStart(store, PLANNER, { issue_id: issueId, kind: "code", feature: FEATURE, intent: "Add it", files: ["src/a"], criteria: ["SC1: x"] }, context()).id;
}

function markFailed(taskId: string): void {
  store.updateTask(PLANNER, taskId, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the dependency does not resolve" } });
}

describe("feature_abandon with tasks on the branch", () => {
  beforeEach(() => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
  });

  test("a task in progress refuses the abandon and leaves the branch and the task as they were", () => {
    const task = startTask();
    const refused = refusal(() => featureDrop(store, PLANNER, { feature: FEATURE, reason: "the goal changed" }, context()));
    expect(refused.code).toBe("refused");
    expect(refused.message).toContain(`(${task} in_progress)`);
    expect(store.findFeature(FEATURE)!.state).toBe("open");
    expect(store.getTask(task)!.state).toBe("in_progress");
  });

  test("a task in review still refuses the abandon", () => {
    const task = startTask();
    store.updateTask(PLANNER, task, { state: "in_review", move: { cause: "checks_passed", causeRef: null } });
    expect(refusal(() => featureDrop(store, PLANNER, { feature: FEATURE, reason: "x" }, context())).message).toContain(`(${task} in_review)`);
    expect(store.findFeature(FEATURE)!.state).toBe("open");
  });

  test("a failed task is abandoned with the branch, with the branch's reason; done and abandoned tasks are left as they are", () => {
    const failed = markFailedTask();
    const gone = startTask();
    store.updateTask(PLANNER, gone, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "earlier" }, abandonReason: "earlier" });

    const dropped = featureDrop(store, PLANNER, { feature: FEATURE, reason: "  nobody will merge it  " }, context());
    expect(dropped.feature).toMatchObject({ state: "abandoned", abandonReason: "nobody will merge it" });
    expect(store.getTask(failed)).toMatchObject({ state: "abandoned", abandonReason: "nobody will merge it" });
    expect(store.history(failed).at(-1)).toMatchObject({ actor: PLANNER, data: { state: "abandoned", cause: "abandoned" } });
    expect(store.getTask(gone)).toMatchObject({ state: "abandoned", abandonReason: "earlier" });
  });

  test("a failed task beside one in progress refuses the abandon and stays failed", () => {
    const failed = markFailedTask();
    const running = startTask();
    expect(refusal(() => featureDrop(store, PLANNER, { feature: FEATURE, reason: "x" }, context())).message).toContain(`(${running} in_progress)`);
    expect(store.getTask(failed)!.state).toBe("failed");
  });

  function markFailedTask(): string {
    const task = startTask();
    markFailed(task);
    return task;
  }
});

describe("the closed-pull-request line of a truest task", () => {
  test("names a new task_pr while its commit is covered, else a reopen to rework it or an abandon", () => {
    const url = "https://github.com/o/r/pull/8";
    const id = store.appendTask(PLANNER, { issueId, title: "closed one", state: "in_review" });
    store.updateTask(PLANNER, id, { reviewMode: "truest" });
    store.updateTask(PLANNER, id, { commitSha: "a".repeat(40) });
    store.updateTask(PLANNER, id, { prUrl: url });
    const row = store.mirror.pullRequestAt(url)!;
    const remote = store.mirror.remoteOf(SYNCER, "https://github.com/o/r");
    store.mirror.updateMirrored(SYNCER, "pull_request", row.id, { remote, remote_id: "8", state: "closed" });

    const lines = closedUnmergedTasks(store);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`task ${id}`);
    expect(lines[0]).toContain(`its pull request ${url} was closed without a merge`);
    expect(lines[0]).toContain(`While a pass or a waiver still covers its commit ${"a".repeat(40)}, open a new pull request with task_pr`);
    expect(lines[0]).toContain("otherwise reopen the task with task_start and `reopen` to rework it, or abandon it with task_abandon");
    expect(lines[0]).not.toContain("once the task is reopened");
  });
});
