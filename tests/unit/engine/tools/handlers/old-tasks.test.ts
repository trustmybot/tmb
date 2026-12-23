// A record from before every task went on a feature branch holds tasks on a branch of their own
// (review_mode truest), with their own reviews and waivers. These are the ways each one finishes.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  coveredCommits,
  reviewRecord,
  issueCreate,
  settleTaskByPullRequest,
  taskClose,
  taskDrop,
  taskStart,
} from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "host-a" };
const PR = "https://github.com/o/r/pull/7";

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

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-old-")));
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
  issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

/** A task as an older tmb made it: its own branch and worktree cut from the base, no feature branch. */
function oldTask(name: string) {
  const base = git(project, "rev-parse", "main");
  const branch = `tmb/${name}`;
  const worktree = path.join(project, ".tmb", "worktrees", name);
  git(project, "worktree", "add", "-q", "-b", branch, worktree, base);
  const id = store.appendTask(PLANNER, {
    issueId,
    title: `Old ${name}`,
    spec: JSON.stringify({ intent: "Do it", files: ["."], checks: [], criteria: ["SC1"] }),
    state: "in_progress",
    branch,
    worktree,
    baseCommit: base,
    kind: "code",
  });
  store.updateTask(PLANNER, id, { reviewMode: "truest" });
  return { id, branch, worktree, base };
}

/** An old task closed into review at its commit, as an older tmb's close left it. */
function oldInReview(name: string) {
  const task = oldTask(name);
  const sha = commit(task.worktree, `${name}.txt`, "work\n");
  store.updateTask(WORKER, task.id, { state: "in_review", move: { cause: "checks_passed", causeRef: null }, commitSha: sha });
  return { ...task, sha };
}

const featureOf = (id: string) => store.getFeature(store.getTask(id)!.featureId!)!;

async function passFeature(name: string, sha: string) {
  store.appendRun(REVIEWER, { role: "reviewer" });
  return reviewRecord(store, REVIEWER, { feature: name, commit: sha, verdict: "pass" }, context());
}

describe("an old task on a branch of its own", () => {
  test("in progress, its close puts it on a new feature branch cut at its base, which passes feature_review", async () => {
    const task = oldTask("aaaa");
    const sha = commit(task.worktree, "a.txt", "work\n");
    const closed = await taskClose(store, WORKER, { id: task.id }, context());
    const feature = featureOf(task.id);
    expect(feature.name).toBe(`task/${task.id.slice(-8).toLowerCase()}`);
    expect(feature.baseCommit).toBe(task.base);
    expect(git(project, "rev-parse", feature.name)).toBe(sha);
    expect(store.getTask(task.id)).toMatchObject({ state: "done", commitSha: sha, reviewMode: "truest" });
    expect(closed.fold).toMatchObject({ feature: feature.name, to: sha });
    expect(closed.next).toContain(feature.name);
    expect((await passFeature(feature.name, sha)).review.verdict).toBe("pass");
    expect(coveredCommits(store)).toContain(sha);
  });

  test("after a close that failed its check, the close that passes names the review and the earlier pull request", async () => {
    const task = oldTask("hhhh");
    const sha = commit(task.worktree, "a.txt", "work\n");
    store.updateTask(PLANNER, task.id, { prUrl: PR, prHeadCommit: sha });
    writeSetting(store, HUMAN, "checks", ["false"]);
    await expect(taskClose(store, WORKER, { id: task.id }, context())).rejects.toThrow();
    writeSetting(store, HUMAN, "checks", ["true"]);
    const closed = await taskClose(store, WORKER, { id: task.id }, context());
    const name = featureOf(task.id).name;
    expect(closed.next).toContain(`feature=${name}`);
    expect(closed.next).toContain(PR);
  });

  test("in review, a reopen brings it back to progress and its close does the same", async () => {
    const task = oldInReview("bbbb");
    taskStart(store, PLANNER, { reopen: task.id, note: "finish it on a feature branch" }, context());
    await taskClose(store, WORKER, { id: task.id }, context());
    const feature = featureOf(task.id);
    expect(git(project, "rev-parse", feature.name)).toBe(task.sha);
    expect((await passFeature(feature.name, task.sha)).review.verdict).toBe("pass");
  });

  test("in review with an open pull request, the merge of that pull request settles it", () => {
    const task = oldInReview("cccc");
    store.updateTask(PLANNER, task.id, { prUrl: PR, prHeadCommit: task.sha });
    expect(settleTaskByPullRequest(store, PLANNER, task.id, PR, "merged")).toBe(true);
    expect(store.getTask(task.id)).toMatchObject({ state: "done", featureId: null });
  });

  test("in review, it is dropped as any task is: its worktree goes and its branch with the commit stays", () => {
    const task = oldInReview("gggg");
    expect(taskDrop(store, PLANNER, { id: task.id, reason: "nobody will finish it" }, context()).brief.state).toBe("abandoned");
    expect(existsSync(task.worktree)).toBe(false);
    expect(git(project, "rev-parse", task.branch)).toBe(task.sha);
  });

  test("its earlier pass and waiver still cover their commits", () => {
    const passed = oldInReview("dddd");
    const waived = oldInReview("eeee");
    store.appendReview(REVIEWER, { taskId: passed.id, verdict: "pass", findings: [], commitSha: passed.sha });
    store.recordWaiver(HUMAN, { taskId: waived.id, commitSha: waived.sha, reason: "small" });
    expect(coveredCommits(store).sort()).toEqual([passed.sha, waived.sha].sort());
  });

  test("with a branch of the new name in git already, the close is refused and the task stays as it was", async () => {
    const task = oldTask("ffff");
    commit(task.worktree, "a.txt", "work\n");
    const name = `task/${task.id.slice(-8).toLowerCase()}`;
    git(project, "branch", name);
    await expect(taskClose(store, WORKER, { id: task.id }, context())).rejects.toThrow(`rename or delete the branch ${name}`);
    expect(store.getTask(task.id)).toMatchObject({ state: "in_progress", featureId: null });
  });
});
