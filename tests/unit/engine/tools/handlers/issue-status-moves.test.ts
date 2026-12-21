// tmb moves an issue's status as its tasks move: starting a task, reopening it and
// the pull request or the local-merge approval, and abandoning the last live task. Real git repository.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueCreate, issueGet, taskClose, taskDrop, taskPr, taskReview, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import type { RemoteIssueWriter } from "../../../../../src/engine/tools/handlers/common.ts";
import { openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";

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
