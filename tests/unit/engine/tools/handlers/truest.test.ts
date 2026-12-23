// Truest mode's rules on the record, against a real git repository: the mode is fixed when a task
// starts, a task is cut from the base branch, its close waits for review, and what covers its
// commit for the push gate. The whole flow with origin and the push hook is in tests/workflow.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  featureStart,
  HandlerError,
  issueCreate,
  taskBrief,
  taskClose,
  taskReview,
  taskStart,
  taskWaive,
  truestCoveredCommits,
} from "../../../../../src/engine/tools/handlers/index.ts";
import { OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { TruestService } from "../../../../../src/engine/tools/handlers/truest.ts";
import { NewerRecordError, openProjectStore, PLUGIN_IMPORT, projectDbPath, SCHEMA_VERSION, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "host-a" };

let project: string;
let store: Store;
let issueId: string;
const context = () => ({ projectDir: project });

function commit(cwd: string, file: string, text: string): string {
  writeFileSync(path.join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", `write ${file}`);
  return git(cwd, "rev-parse", "HEAD");
}

async function refusal(call: () => unknown): Promise<HandlerError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-truest-")));
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "t");
  git(project, "config", "user.email", "t@example.com");
  writeFileSync(path.join(project, ".gitignore"), ".tmb/\n");
  commit(project, "README.md", "hello\n");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "checks", ["true"]);
  writeSetting(store, HUMAN, "branching_strategy", "github-flow");
  issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const spec = (files = ["src"]) => ({ issue_id: issueId, kind: "code", intent: "Do it", files, criteria: ["SC1: it works"] });

/** A truest task closed into review at its commit. */
async function inReview(file = "a.txt") {
  const started = taskStart(store, PLANNER, spec([file]), context());
  const sha = commit(started.worktree, file, "work\n");
  await taskClose(store, WORKER, { id: started.id }, context());
  return { ...started, sha };
}

async function review(id: string, sha: string, verdict: "pass" | "fail") {
  const run = store.appendRun(REVIEWER, { role: "reviewer" });
  try {
    return await taskReview(store, REVIEWER, { id, commit: sha, verdict, ...(verdict === "fail" ? { blocking: ["a.txt:1 wrong"] } : {}) }, context());
  } finally {
    store.endRun(REVIEWER, run);
  }
}

describe("truest mode", () => {
  test("a task is cut from the base branch, and no feature branch exists", async () => {
    const main = git(project, "rev-parse", "main");
    expect((await refusal(() => featureStart(store, HUMAN, { name: "feat/x" }, context()))).message).toContain("the project follows github-flow, which has no feature branches");
    expect((await refusal(() => taskStart(store, PLANNER, { ...spec(), feature: "feat/x" }, context()))).message).toContain("the project follows github-flow, which has no feature branches");
    const started = taskStart(store, PLANNER, spec(), context());
    expect(store.getTask(started.id)).toMatchObject({ reviewMode: "truest", featureId: null, baseCommit: main });
  });

  test("close runs the checks and leaves the task in review with its worktree; nothing is folded", async () => {
    const task = await inReview();
    expect(store.getTask(task.id)).toMatchObject({ state: "in_review", commitSha: task.sha, worktree: task.worktree });
    expect(git(project, "rev-parse", "main")).not.toBe(task.sha);
    expect(taskBrief(store, PLANNER, { id: task.id }, context()).review).toMatchObject({ to: task.sha, covered: false, reviewLine: `review_task=${task.id}` });
  });

  test("task_brief gives a task in review its reviewRange from its base to its commit, and none while it has no commit", async () => {
    const main = git(project, "rev-parse", "main");
    const open = taskStart(store, PLANNER, spec(["b.txt"]), context());
    expect(taskBrief(store, PLANNER, { id: open.id }, context()).reviewRange).toBeUndefined();
    const task = await inReview();
    expect(taskBrief(store, PLANNER, { id: task.id }, context()).reviewRange).toMatchObject({ from: main, to: task.sha, round: "first" });
  });

  test("a pass stopped by a newer record after its rebase leaves the worktree at the reviewed commit, so it can run again", async () => {
    const task = await inReview();
    commit(project, "b.txt", "the base moves\n");
    // A newer tmb reshapes the record while the rebased commit's checks run.
    const reshape = path.join(project, ".tmb", "reshape.ts");
    writeFileSync(reshape, `import { Database } from "bun:sqlite"; new Database(${JSON.stringify(projectDbPath(project))}).run("PRAGMA user_version = ${SCHEMA_VERSION + 1}");`);
    writeSetting(store, HUMAN, "checks", [`"${process.execPath}" "${reshape}"`]);
    await expect(review(task.id, task.sha, "pass")).rejects.toBeInstanceOf(NewerRecordError);
    expect(git(task.worktree, "rev-parse", "HEAD")).toBe(task.sha);
    // The second run, on a tmb that reads the record.
    const db = new Database(projectDbPath(project));
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.close();
    writeSetting(store, HUMAN, "checks", ["true"]);
    expect(await review(task.id, task.sha, "pass")).toMatchObject({ state: "approved" });
    expect(store.getTask(task.id)!.commitSha).not.toBe(task.sha);
  });

  test("a task the worker rebased onto a moved base is reviewed from the commit's real parent on the base, not from where it was cut", async () => {
    const started = taskStart(store, PLANNER, spec(["a.txt"]), context());
    commit(started.worktree, "a.txt", "work\n");
    const moved = commit(project, "base.txt", "the base moved\n");
    git(started.worktree, "rebase", "-q", "main");
    const sha = git(started.worktree, "rev-parse", "HEAD");
    await taskClose(store, WORKER, { id: started.id }, context());
    const range = taskBrief(store, PLANNER, { id: started.id }, context()).reviewRange!;
    expect(range).toMatchObject({ from: moved, to: sha });
    expect(git(project, "rev-parse", `${sha}^`)).toBe(moved);
    expect(git(project, "diff", "--name-only", `${range.from}..${range.to}`)).toBe("a.txt");
  });

  test("a fail reopens the task, and a later pass covers only the commit it names", async () => {
    const task = await inReview();
    expect(await review(task.id, task.sha, "fail")).toMatchObject({ state: "in_progress", covered: false });
    expect(truestCoveredCommits(store)).toEqual([]);
    const rework = commit(task.worktree, "a.txt", "better\n");
    await taskClose(store, WORKER, { id: task.id }, context());
    expect((await refusal(() => review(task.id, task.sha, "pass"))).message).toContain(`in review at ${rework}`);
    // With no remote the pass itself approves the task, for the Human to merge locally.
    const passed = await review(task.id, rework, "pass");
    expect(passed).toMatchObject({ state: "approved", covered: true });
    expect(passed.localMerge).not.toBeNull();
    expect(truestCoveredCommits(store)).toEqual([rework]);
  });

  test("only the reviewer reviews, and a worker may not waive; a waiver covers the commit", async () => {
    const task = await inReview();
    expect((await refusal(() => taskReview(store, HUMAN, { id: task.id, commit: task.sha, verdict: "pass" }, context()))).message).toContain(
      "tmb task waive",
    );
    expect((await refusal(() => taskReview(store, REVIEWER, { id: task.id, commit: task.sha, verdict: "pass" }, context()))).message).toContain(
      "no reviewer run is open",
    );
    expect((await refusal(() => OPERATIONS.task_waive.run(store, WORKER, { id: task.id, reason: "small" }, context()))).message).toContain("the worker may not waive a task's review (task.waive)");
    expect(await taskWaive(store, HUMAN, { id: task.id, reason: "small" }, context())).toMatchObject({ task: task.id, commit: task.sha, reason: "small", by: HUMAN });
    expect(taskBrief(store, PLANNER, { id: task.id }, context()).review).toMatchObject({ covered: true, coveredBy: "waiver" });
    expect(truestCoveredCommits(store)).toEqual([task.sha]);
  });

  test("only the Human waives: the planner's task_waive is refused, the Human's runs, and the record names the Human", async () => {
    const task = await inReview();
    expect((await refusal(() => OPERATIONS.task_waive.run(store, PLANNER, { id: task.id, reason: "the Human said: small" }, context()))).message).toContain("only the Human waives a review");
    const HUMAN: Actor = { kind: "human" };
    const waived = await OPERATIONS.task_waive.run(store, HUMAN, { id: task.id, reason: "small" }, context());
    expect(waived).toMatchObject({ task: task.id, commit: task.sha, by: HUMAN });
    expect(taskBrief(store, PLANNER, { id: task.id }, context()).review).toMatchObject({ covered: true, coveredBy: "waiver" });
  });

  test("the mode is fixed at the task's start: an agile task stays agile when the mode changes", async () => {
    writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
    featureStart(store, HUMAN, { name: "feat/a" }, context());
    const agile = taskStart(store, PLANNER, spec(["b.txt"]), context());
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    commit(agile.worktree, "b.txt", "b\n");
    await taskClose(store, WORKER, { id: agile.id }, context());
    expect(store.getTask(agile.id)?.state).toBe("done");
    expect((await refusal(() => taskWaive(store, HUMAN, { id: agile.id, reason: "x" }, context()))).message).toContain("was started on a feature branch");
  });

  test("while the project is frozen, a pass and a waiver are recorded but approve nothing; after unfreeze one approves (trustmybot/tmb#64)", async () => {
    const task = await inReview();
    const freezeId = store.recordFreeze(HUMAN, { reason: "the release is out" });
    expect(await review(task.id, task.sha, "pass")).toMatchObject({ state: "in_review", covered: true });
    expect((await taskWaive(store, HUMAN, { id: task.id, reason: "small" }, context())).next).toContain("frozen");
    expect(store.getTask(task.id)!.state).toBe("in_review");

    store.liftFreeze(HUMAN, freezeId, new Date().toISOString());
    await taskWaive(store, HUMAN, { id: task.id, reason: "small" }, context());
    expect(store.getTask(task.id)!.state).toBe("approved");
  });
});

describe("with no remote, the pass or the waiver is the last step", () => {
  test("a waiver alone approves the task and gives its local merge", async () => {
    const task = await inReview();
    const waived = await taskWaive(store, HUMAN, { id: task.id, reason: "small" }, context());
    expect(store.getTask(task.id)!.state).toBe("approved");
    expect(waived.localMerge!.command).toContain(store.getTask(task.id)!.branch!);
    expect(waived.next).toContain("merge locally");
  });
});

describe("a migrated truest task's checkout is left alone (trustmybot/tmb#551)", () => {
  const markMigrated = (id: string) => store.recordImport(HUMAN, { source: PLUGIN_IMPORT, detail: { ids: { tasks: { "7": id } } } });

  test("a pass with no remote records it ready and keeps its worktree", async () => {
    const task = await inReview();
    markMigrated(task.id);
    await review(task.id, task.sha, "pass");
    expect(taskBrief(store, PLANNER, { id: task.id }, context()).state).toBe("approved");
    expect(existsSync(task.worktree)).toBe(true);
  });

  test("a pass when the base already holds the change closes it and keeps its worktree", async () => {
    const task = await inReview();
    markMigrated(task.id);
    // The same change, landed on the base branch as its own commit.
    writeFileSync(path.join(project, "a.txt"), "work\n");
    git(project, "add", "a.txt");
    git(project, "commit", "-q", "-m", "the same change, landed another way");
    const answer = await review(task.id, task.sha, "pass");
    expect(answer.next).toContain(`already holds the change of task ${task.id}`);
    expect(answer.next).not.toContain("Not cleaned up");
    expect(store.getTask(task.id)!.state).toBe("done");
    expect(existsSync(task.worktree)).toBe(true);
  });
});
