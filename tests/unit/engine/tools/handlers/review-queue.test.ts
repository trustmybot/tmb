// The review queue (trustmybot/tmb#442): task_list groups truest tasks in review by the files they
// changed, and a reviewer started on a group records a run naming the group's first task, which
// takes each of the group's verdicts. Runs against a real git repository.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueCreate, taskClose, taskDrop, taskList, taskReview, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { TaskService } from "../../../../../src/engine/tools/handlers/tasks.ts";
import { decide, openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import type { Git } from "../../../../../src/engine/platform/index.ts";
import { adapter as codex } from "../../../../../src/adapters/codex/index.ts";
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
  writeSetting(store, HUMAN, "branching_strategy", "github-flow");
  issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

/** A truest task that changed these files, or made its own change with `work`, closed into review at its commit. */
async function inReview(files: string[], work?: (worktree: string) => void): Promise<{ id: string; sha: string }> {
  const started = taskStart(store, PLANNER, { issue_id: issueId, kind: "code", intent: "Do it", files, criteria: ["SC1: it works"] }, context());
  if (work === undefined) {
    for (const file of files) writeFileSync(path.join(started.worktree, file), `${started.id}\n`);
    git(started.worktree, "add", "--", ...files);
  } else work(started.worktree);
  git(started.worktree, "commit", "-q", "-m", "work");
  await taskClose(store, WORKER, { id: started.id }, context());
  return { id: started.id, sha: git(started.worktree, "rev-parse", "HEAD") };
}

/** Commits a file on main, so a task cut later starts with it. */
function onMain(file: string): void {
  writeFileSync(path.join(project, file), "main\n");
  git(project, "add", "--", file);
  git(project, "commit", "-q", "-m", `add ${file}`);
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

  test("task_list with the default state runs no git for the review queue; in_review and all do", async () => {
    await inReview(["a.txt"]);
    const diffs: string[][] = [];
    const counting: Git = {
      run: (cwd, args) => {
        if (args[0] === "diff") diffs.push([...args]);
        const result = spawnSync("git", args, { cwd, encoding: "utf8" });
        return { ok: result.status === 0, stdout: result.stdout.trim(), stderr: result.stderr.trim(), status: result.status };
      },
    };
    const service = new TaskService(store, HUMAN, context(), counting);
    service.list({});
    service.list({ state: "in_progress" });
    service.list({ state: "done" });
    expect(diffs).toEqual([]);
    expect(service.list({ state: "in_review" })[0]).toMatchObject({ changedFiles: ["a.txt"], reviewGroup: 1 });
    service.list({ state: "all" });
    expect(diffs).toHaveLength(2);
  });

  test("a rename lists its old and new path, so a task editing the old path joins its group", async () => {
    onMain("old.txt");
    const renamed = await inReview(["old.txt", "new.txt"], (worktree) => git(worktree, "mv", "old.txt", "new.txt"));
    const edited = await inReview(["old.txt"]);
    const all = listed("in_review");
    expect(all.get(renamed.id)).toMatchObject({ changedFiles: ["new.txt", "old.txt"], reviewGroup: 1 });
    expect(all.get(edited.id)).toMatchObject({ changedFiles: ["old.txt"], reviewGroup: 1 });
  });

  test("a path that starts with a space is kept exact, first in the list or not", async () => {
    const a = await inReview([" lead.txt", "b.txt"]);
    const b = await inReview([" lead.txt"]);
    const all = listed("in_review");
    expect(all.get(a.id)).toMatchObject({ changedFiles: [" lead.txt", "b.txt"], reviewGroup: 1 });
    expect(all.get(b.id)).toMatchObject({ changedFiles: [" lead.txt"], reviewGroup: 1 });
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

  test("two group reviewers on one host each record a run naming its group's first task, take their own group's verdicts, and end with the tasks", async () => {
    const a1 = await inReview(["one.txt"]);
    const a2 = await inReview(["two.txt"]);
    const b1 = await inReview(["one.txt", "b1.txt"]);
    const b2 = await inReview(["two.txt", "b2.txt"]);
    reviewerStart(`Review this group.\nreview_task=${a1.id}\nreview_task=${b1.id.toLowerCase()}`);
    reviewerStart(`Review this group.\nreview_task=${a2.id}\nreview_task=${b2.id}`);
    const [run1, run2] = store.openRuns("reviewer");
    expect(run1).toMatchObject({ taskId: a1.id, featureId: null });
    expect(run2).toMatchObject({ taskId: a2.id, featureId: null });

    for (const task of [b2, a1, b1, a2]) await taskReview(store, REVIEWER, { id: task.id, commit: task.sha, verdict: "pass" }, context());
    for (const task of [a1, b1]) expect(store.listTaskReviews(task.id).map((review) => review.runId)).toEqual([run1!.id]);
    for (const task of [a2, b2]) expect(store.listTaskReviews(task.id).map((review) => review.runId)).toEqual([run2!.id]);

    for (const task of [a1, b1, a2, b2]) taskDrop(store, PLANNER, { id: task.id, reason: "done here" }, context());
    expect(store.openRuns("reviewer")).toEqual([]);
  });

  test("a verdict on a task whose group-mate, the run's task, was reopened by a fail in that run still finds the run", async () => {
    const a = await inReview(["shared.txt"]);
    const b = await inReview(["shared.txt", "b.txt"]);
    reviewerStart(`review_task=${a.id}\nreview_task=${b.id}`);
    const [run] = store.openRuns("reviewer");
    expect(run).toMatchObject({ taskId: a.id });

    await taskReview(store, REVIEWER, { id: a.id, commit: a.sha, verdict: "fail", blocking: ["broken"] }, context());
    expect(store.getTask(a.id)!.state).toBe("in_progress");
    await taskReview(store, REVIEWER, { id: b.id, commit: b.sha, verdict: "pass" }, context());
    expect(store.listTaskReviews(b.id).map((review) => review.runId)).toEqual([run!.id]);
  });

  test.each(["prompt", "codex"] as const)("a transitive assignment from %s survives a failed bridge without adding new tasks", async (host) => {
    const a = await inReview(["x.txt"]);
    const b = await inReview(["x.txt", "y.txt"]);
    const c = await inReview(["y.txt"]);
    const reviewer = host === "codex" ? { ...REVIEWER, host } : REVIEWER;
    if (host === "codex") {
      expect(codex.answerHook("pre-tool-use", JSON.stringify({
        cwd: project,
        tool_name: "spawn_agent",
        tool_input: { agent_type: "reviewer", task_name: `review_task_${a.id.toLowerCase()}`, message: "opaque message" },
      }), { unattended: false })).toBe("");
    } else {
      reviewerStart(`review_task=${a.id}\nreview_task=${b.id}\nreview_task=${c.id}`);
    }
    const [run] = store.openRuns("reviewer");
    await taskReview(store, reviewer, { id: a.id, commit: a.sha, verdict: "pass" }, context());
    await taskReview(store, reviewer, { id: b.id, commit: b.sha, verdict: "fail", blocking: ["broken"] }, context());
    const late = await inReview(["x.txt"]);

    await taskReview(store, reviewer, { id: c.id, commit: c.sha, verdict: "pass" }, context());
    expect(store.listTaskReviews(c.id).map((review) => review.runId)).toEqual([run!.id]);
    await expect(taskReview(store, reviewer, { id: late.id, commit: late.sha, verdict: "pass" }, context())).rejects.toThrow(/no open reviewer run/);
    expect(store.listTaskReviews(late.id)).toEqual([]);
  });

  test("an individual assignment excludes another task with the same changed file", async () => {
    const a = await inReview(["shared.txt"]);
    const b = await inReview(["shared.txt"]);
    reviewerStart(`review_task=${a.id}`);

    await expect(taskReview(store, REVIEWER, { id: b.id, commit: b.sha, verdict: "pass" }, context())).rejects.toThrow(/no open reviewer run/);
    await taskReview(store, REVIEWER, { id: a.id, commit: a.sha, verdict: "pass" }, context());
    expect(store.listTaskReviews(a.id).map((review) => review.runId)).toEqual([store.openRuns("reviewer")[0]!.id]);
  });

  test("a different host and a non-reviewer cannot use the assigned run", async () => {
    const a = await inReview(["shared.txt"]);
    const b = await inReview(["shared.txt"]);
    reviewerStart(`review_task=${a.id}\nreview_task=${b.id}`);
    const otherHost = { kind: "agent", role: "reviewer", host: "host-b" } as const;

    for (const task of [a, b]) {
      const verdict = { id: task.id, commit: task.sha, verdict: "pass" };
      await expect(taskReview(store, otherHost, verdict, context())).rejects.toThrow(/no reviewer run is open|no open reviewer run/);
      await expect(taskReview(store, WORKER, verdict, context())).rejects.toThrow(/only the reviewer/);
      expect(store.listTaskReviews(task.id)).toEqual([]);
    }
  });

  test("a verdict on a task in no open run's group is refused", async () => {
    const a = await inReview(["a.txt"]);
    const other = await inReview(["other.txt"]);
    reviewerStart(`review_task=${a.id}`);
    await expect(taskReview(store, REVIEWER, { id: other.id, commit: other.sha, verdict: "pass" }, context())).rejects.toThrow(/no open reviewer run on this host is assigned to task/);
  });

  test("one task_review line, even repeated, still names its task", async () => {
    const a = await inReview(["a.txt"]);
    reviewerStart(`review_task=${a.id}\nAgain: review_task=${a.id}`);
    expect(store.openRuns("reviewer")[0]).toMatchObject({ taskId: a.id, featureId: null });
  });
});
