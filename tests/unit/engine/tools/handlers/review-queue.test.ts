// The review queue (trustmybot/tmb#442): task_list groups truest tasks in review by the files they
// changed, and a reviewer started on a group records one run that takes each task's verdict. Runs
// against a real git repository.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueCreate, taskClose, taskList, taskReview, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { TaskService } from "../../../../../src/engine/tools/handlers/tasks.ts";
import { decide, openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import type { Git } from "../../../../../src/engine/platform/index.ts";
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

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-review-queue-")));
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "t");
  git(project, "config", "user.email", "t@example.com");
  writeFileSync(path.join(project, ".gitignore"), ".tmb/\n");
  git(project, "add", ".gitignore");
  git(project, "commit", "-q", "-m", "start");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "checks", ["true"]);
  writeSetting(store, HUMAN, "review_mode", "truest");
  issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

/** A truest task that changed these files, closed into review at its commit. */
async function inReview(files: string[]): Promise<{ id: string; sha: string }> {
  const started = taskStart(store, PLANNER, { issue_id: issueId, kind: "code", intent: "Do it", files, criteria: ["SC1: it works"] }, context());
  for (const file of files) writeFileSync(path.join(started.worktree, file), `${started.id}\n`);
  git(started.worktree, "add", ...files);
  git(started.worktree, "commit", "-q", "-m", "work");
  await taskClose(store, WORKER, { id: started.id }, context());
  return { id: started.id, sha: git(started.worktree, "rev-parse", "HEAD") };
}

function listed(state?: string) {
  return new Map(taskList(store, HUMAN, state === undefined ? {} : { state }, context()).map((task) => [task.id, task]));
}

describe("task_list's review queue", () => {
  test("tasks in review that share a changed file share a group; another stands apart; open tasks carry neither field", async () => {
    const a = await inReview(["shared.txt", "a.txt"]);
    const b = await inReview(["shared.txt"]);
    const c = await inReview(["c.txt"]);
    const open = taskStart(store, PLANNER, { issue_id: issueId, kind: "code", intent: "Later", files: ["shared.txt"], criteria: ["SC1"] }, context());

    const all = listed("all");
    expect(all.get(a.id)).toMatchObject({ state: "in_review", changedFiles: ["a.txt", "shared.txt"], reviewGroup: 1 });
    expect(all.get(b.id)).toMatchObject({ changedFiles: ["shared.txt"], reviewGroup: 1 });
    expect(all.get(c.id)).toMatchObject({ changedFiles: ["c.txt"], reviewGroup: 2 });
    expect(all.get(open.id)).not.toHaveProperty("changedFiles");
    expect(all.get(open.id)).not.toHaveProperty("reviewGroup");
    expect(listed().get(open.id)).not.toHaveProperty("reviewGroup");

    // The numbers do not depend on the state the call asked for.
    const inReviewOnly = listed("in_review");
    for (const id of [a.id, b.id, c.id]) expect(inReviewOnly.get(id)!.reviewGroup).toBe(all.get(id)!.reviewGroup);
  });

  test("a task chained through another is in the same group as both", async () => {
    const a = await inReview(["x.txt"]);
    const lone = await inReview(["lone.txt"]);
    const b = await inReview(["x.txt", "y.txt"]);
    const c = await inReview(["y.txt"]);
    const all = listed("in_review");
    expect([a.id, b.id, c.id].map((id) => all.get(id)!.reviewGroup)).toEqual([1, 1, 1]);
    expect(all.get(lone.id)!.reviewGroup).toBe(2);
  });

  test("a git error leaves the task's changedFiles empty and puts it in a group of its own, without failing the list", async () => {
    const a = await inReview(["shared.txt"]);
    const b = await inReview(["shared.txt"]);
    const failing: Git = { run: () => ({ ok: false, stdout: "", stderr: "fatal: bad revision", status: 128 }) };
    const summaries = new TaskService(store, HUMAN, context(), failing).list({ state: "in_review" });
    expect(summaries.map((task) => [task.id, task.changedFiles, task.reviewGroup])).toEqual([
      [a.id, [], 1],
      [b.id, [], 2],
    ]);
  });
});

describe("a group review", () => {
  function reviewerStart(prompt: string): void {
    expect(decide({ type: "before-agent-start", projectDir: project, host: "host-a", role: "reviewer", action: prompt }).decision).toBe("allow");
  }

  test("a reviewer started with two review_task lines records a run naming nothing, which takes both tasks' verdicts", async () => {
    const a = await inReview(["shared.txt"]);
    const b = await inReview(["shared.txt", "b.txt"]);
    reviewerStart(`Review this group.\nreview_task=${a.id}\nreview_task=${b.id.toLowerCase()}`);
    const runs = store.openRuns("reviewer");
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ taskId: null, featureId: null });

    taskReview(store, REVIEWER, { id: a.id, commit: a.sha, verdict: "pass" }, context());
    taskReview(store, REVIEWER, { id: b.id, commit: b.sha, verdict: "pass" }, context());
    expect(store.listTaskReviews(a.id).map((review) => review.runId)).toEqual([runs[0]!.id]);
    expect(store.listTaskReviews(b.id).map((review) => review.runId)).toEqual([runs[0]!.id]);
  });

  test("one review_task line, even repeated, still names its task", async () => {
    const a = await inReview(["a.txt"]);
    reviewerStart(`review_task=${a.id}\nAgain: review_task=${a.id}`);
    expect(store.openRuns("reviewer")[0]).toMatchObject({ taskId: a.id, featureId: null });
  });
});
