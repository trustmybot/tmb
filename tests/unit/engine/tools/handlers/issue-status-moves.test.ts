// tmb moves an issue's status as its tasks move: starting a task, reopening it and
// the pull request or the local-merge approval, and abandoning the last live task. Real git repository.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FeatureReviewService, featureDrop, featureStart, issueCreate, issueGet, taskClose, taskDrop, taskPr, taskReview, taskStart, type PullRequests } from "../../../../../src/engine/tools/handlers/index.ts";
import type { RemoteIssueWriter } from "../../../../../src/engine/tools/handlers/common.ts";
import { openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import * as fx from "./feature-branch-fixtures.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "host-a" };

let project: string;
let store: Store;
let issueId: string;
const context = (remoteIssues?: RemoteIssueWriter) => ({ projectDir: project, remoteIssues });
const statusOfIssue = () => issueGet(store, HUMAN, { id: issueId }).issue.status;
const spec = () => ({ issue_id: issueId, kind: "code", intent: "Do it", files: ["a.txt"], criteria: ["SC1: it works"] });

function commit(cwd: string, file: string, text: string): string {
  writeFileSync(path.join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", `write ${file}`);
  return git(cwd, "rev-parse", "HEAD");
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-issue-moves-")));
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

describe("the issue's status follows its tasks", () => {
  test("starting a task moves the issue to in_progress, and approving a local merge moves it to in_review", async () => {
    expect(statusOfIssue()).toBe("backlog");
    const started = taskStart(store, PLANNER, spec(), context());
    expect(statusOfIssue()).toBe("in_progress");
    const sha = commit(started.worktree, "a.txt", "work\n");
    await taskClose(store, WORKER, { id: started.id }, context());
    expect(statusOfIssue()).toBe("in_progress");
    const run = store.appendRun(REVIEWER, { role: "reviewer" });
    taskReview(store, REVIEWER, { id: started.id, commit: sha, verdict: "pass" }, context());
    store.endRun(REVIEWER, run);
    await taskPr(store, PLANNER, { id: started.id, title: "x" }, context());
    expect(store.getTask(started.id)!.state).toBe("approved");
    expect(statusOfIssue()).toBe("in_review");
  });

  test("abandoning the only live task moves the issue back to backlog; another live task keeps it in_progress", async () => {
    const first = taskStart(store, PLANNER, spec(), context());
    const second = taskStart(store, PLANNER, { ...spec(), files: ["b.txt"] }, context());
    taskDrop(store, PLANNER, { id: first.id, reason: "wrong" }, context());
    expect(statusOfIssue()).toBe("in_progress");
    taskDrop(store, PLANNER, { id: second.id, reason: "wrong" }, context());
    expect(statusOfIssue()).toBe("backlog");
  });

  test("a failed remote write never fails the task call, and the mirrored issue keeps its status", async () => {
    const mirrored = store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "issue", { title: "From the remote", state: "open", status: "todo", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
    const failing: RemoteIssueWriter = async () => {
      throw new Error("offline");
    };
    const started = taskStart(store, PLANNER, { ...spec(), issue_id: mirrored }, context(failing));
    expect(started.id).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(issueGet(store, HUMAN, { id: mirrored }).issue.status).toBe("todo");
  });
});

test("a mirrored issue whose record status is ahead of the remote's is still offered to the remote writer with onlyFrom", async () => {
  const mirrored = store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "issue", { title: "From the remote", state: "open", status: "in_review", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
  const edits: unknown[] = [];
  const refusing: RemoteIssueWriter = async (_target, edit) => {
    edits.push(edit);
    return { ok: false, why: "the remote holds another status" };
  };
  taskStart(store, PLANNER, { ...spec(), issue_id: mirrored }, context(refusing));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(edits).toEqual([{ status: "in_progress", onlyFrom: [null, "draft", "backlog", "todo"] }]);
});

test("reopening a task moves its issue back to in_progress", async () => {
  const started = taskStart(store, PLANNER, spec(), context());
  store.updateTask(PLANNER, started.id, { state: "in_review", move: { cause: "checks_passed", causeRef: null } });
  store.updateIssue(PLANNER, issueId, { status: "backlog" });
  taskStart(store, PLANNER, { reopen: started.id, note: "the check failed" }, context());
  expect(statusOfIssue()).toBe("in_progress");
});

describe("a feature branch moves its issue", () => {
  fx.useFeatureProject();
  const statusIn = () => issueGet(fx.store, HUMAN, { id: fx.issueId }).issue.status;

  /** FEATURE with one task folded in and passed by the reviewer at the tip; the issue is in_progress. */
  async function reviewedFeature(): Promise<string> {
    const id = featureStart(fx.store, fx.PLANNER, { name: fx.FEATURE }, fx.context()).id;
    const started = fx.startTask(["src/a.ts"], { feature: fx.FEATURE });
    fx.commitFile(started.worktree, "src/a.ts");
    await taskClose(fx.store, fx.WORKER, { id: started.id }, fx.context());
    fx.store.appendReview(fx.PLANNER, { featureId: id, commitSha: fx.tip(), verdict: "pass" });
    expect(statusIn()).toBe("in_progress");
    return id;
  }

  test("feature_abandon moves the issue to backlog once every task on it is abandoned", async () => {
    const id = featureStart(fx.store, fx.PLANNER, { name: fx.FEATURE }, fx.context()).id;
    const started = fx.startTask(["src/a.ts"], { feature: fx.FEATURE });
    fx.store.updateTask(fx.PLANNER, started.id, { state: "failed", move: { cause: "spec_contradictory", causeRef: null, note: "x" } });
    expect(statusIn()).toBe("in_progress");
    featureDrop(fx.store, fx.PLANNER, { feature: fx.FEATURE, reason: "no one will merge it" }, fx.context());
    expect(fx.store.getFeature(id)!.state).toBe("abandoned");
    expect(statusIn()).toBe("backlog");
  });

  test("feature_pr moves the issue to in_review when the pull request opens, and when it was open already", async () => {
    const origin = path.join(fx.scratch, "origin.git");
    git(fx.scratch, "init", "-q", "--bare", origin);
    git(fx.project, "remote", "add", "origin", origin);
    git(fx.project, "push", "-q", "origin", "main");
    await reviewedFeature();
    const pullRequests: PullRequests = { open: () => ({ ok: true, url: "https://github.com/o/r/pull/1" }), existing: () => null };
    const service = new FeatureReviewService(fx.store, fx.PLANNER, fx.context(), pullRequests);
    await service.pr({ feature: fx.FEATURE, title: "The goal" });
    expect(statusIn()).toBe("in_review");

    fx.store.updateIssue(fx.PLANNER, fx.issueId, { status: "in_progress" });
    await service.pr({ feature: fx.FEATURE, title: "The goal" });
    expect(statusIn()).toBe("in_review");
  });

  test("feature_pr leaves the status of an issue whose tasks on the branch are all abandoned", async () => {
    const id = await reviewedFeature();
    const other = fx.store.createIssue(fx.PLANNER, { title: "Dropped" });
    fx.store.appendTask(fx.PLANNER, { issueId: other, title: "t", state: "abandoned", featureId: id });
    const service = new FeatureReviewService(fx.store, fx.PLANNER, fx.context(), { open: () => ({ ok: false, why: "no remote" }), existing: () => null });
    await service.pr({ feature: fx.FEATURE, title: "The goal" });
    expect(statusIn()).toBe("in_review");
    expect(issueGet(fx.store, HUMAN, { id: other }).issue.status).toBe("backlog");
  });

  test("feature_pr moves the issue to in_review for a local merge in a repository with no remote", async () => {
    const id = await reviewedFeature();
    const service = new FeatureReviewService(fx.store, fx.PLANNER, fx.context(), { open: () => ({ ok: false, why: "no remote" }), existing: () => null });
    const answer = await service.pr({ feature: fx.FEATURE, title: "The goal" });
    expect(answer.url).toBeNull();
    expect(fx.store.getFeature(id)!.state).toBe("approved");
    expect(statusIn()).toBe("in_review");
  });
});
