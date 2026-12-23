// tmb moves an issue's status as its tasks move: starting a task, reopening it and
// the pull request or the local-merge approval, and abandoning the last live task. Real git repository.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FeatureReviewService, featureDrop, featureStart, issueCreate, issueGet, taskClose, taskDrop, taskPr, taskReview, taskStart, type PullRequests } from "../../../../../src/engine/tools/handlers/index.ts";
import type { RemoteIssueWriter } from "../../../../../src/engine/tools/handlers/common.ts";
import { closeIssuesIfDone } from "../../../../../src/engine/tools/handlers/issue-close.ts";
import { moveIssues } from "../../../../../src/engine/tools/handlers/issue-status.ts";
import { CATEGORY_OF_STATUS, type IssueStatus, openProjectStore, settleFeatureByPullRequest, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { refreshPullRequestStates } from "../../../../../src/engine/tools/handlers/pull-request-state.ts";
import { writeIssue } from "../../../../../src/syncer/index.ts";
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
const categoryOfIssue = () => {
  const { statusCategory, active } = issueGet(store, HUMAN, { id: issueId }).issue;
  return { statusCategory, active };
};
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
    expect(categoryOfIssue()).toEqual({ statusCategory: "backlog", active: false });
    const started = taskStart(store, PLANNER, spec(), context());
    expect(statusOfIssue()).toBe("in_progress");
    expect(categoryOfIssue()).toEqual({ statusCategory: "started", active: true });
    const sha = commit(started.worktree, "a.txt", "work\n");
    await taskClose(store, WORKER, { id: started.id }, context());
    expect(statusOfIssue()).toBe("in_progress");
    const run = store.appendRun(REVIEWER, { role: "reviewer" });
    taskReview(store, REVIEWER, { id: started.id, commit: sha, verdict: "pass" }, context());
    store.endRun(REVIEWER, run);
    await taskPr(store, PLANNER, { id: started.id, title: "x" }, context());
    expect(store.getTask(started.id)!.state).toBe("approved");
    expect(statusOfIssue()).toBe("in_review");
    expect(categoryOfIssue()).toEqual({ statusCategory: "started", active: true });
  });

  test("abandoning the only live task moves the issue back to backlog; another live task keeps it in_progress", async () => {
    const first = taskStart(store, PLANNER, spec(), context());
    const second = taskStart(store, PLANNER, { ...spec(), files: ["b.txt"] }, context());
    taskDrop(store, PLANNER, { id: first.id, reason: "wrong" }, context());
    expect(statusOfIssue()).toBe("in_progress");
    taskDrop(store, PLANNER, { id: second.id, reason: "wrong" }, context());
    expect(statusOfIssue()).toBe("backlog");
    expect(categoryOfIssue()).toEqual({ statusCategory: "backlog", active: false });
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

describe("a move on the remote", () => {
  const SYNCER = { kind: "tmb", source: "syncer" } as const;
  const LIFECYCLE = { kind: "tmb", source: "lifecycle" } as const;
  const BEFORE = "2026-01-01T00:00:00Z";

  const published = () => store.mirror.createMirrored(SYNCER, "issue", { title: "From the remote", body: "", state: "open", status: "in_progress", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1", remote_updated_at: BEFORE });

  /** A remote that holds one issue and, as GitHub's writer does, refuses a write made against another update time. */
  function fakeRemote(meanwhile: () => void = () => {}): RemoteIssueWriter {
    let held = { title: "From the remote", body: "", state: "open" as "open" | "closed", stateReason: null as string | null, status: "in_progress" as string, statusCategory: "started" as string, milestoneRemoteId: null, remoteUpdatedAt: BEFORE };
    let writes = 0;
    return async (target, edit) => {
      if (target.remoteUpdatedAt !== null && target.remoteUpdatedAt !== held.remoteUpdatedAt) return { ok: false, why: "the issue changed on the remote" };
      const remoteUpdatedAtBeforeWrite = held.remoteUpdatedAt;
      const state = edit.state ?? held.state;
      const status = state === "closed" ? "done" : (edit.status ?? held.status);
      held = { ...held, state, stateReason: state === "closed" ? "completed" : null, status, statusCategory: CATEGORY_OF_STATUS[status as IssueStatus], remoteUpdatedAt: `2026-02-0${++writes}T00:00:00Z` };
      meanwhile();
      return { ok: true, issue: held, remoteUpdatedAtBeforeWrite };
    };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  test("records the status and the remote's update time, never a state", async () => {
    const id = published();
    const earlier = store.history(id).length;
    moveIssues(store, LIFECYCLE, [id], "in_review", fakeRemote());
    await settle();
    const events = store.history(id).slice(earlier);
    expect(events).toHaveLength(1);
    expect(events[0]!.data).toEqual({ status: "in_review", status_category: "started", remote_updated_at: "2026-02-01T00:00:00Z" });
  });

  test("does not undo a close a poll recorded while the write was out", async () => {
    const id = published();
    const poll = () => store.mirror.updateMirrored(SYNCER, "issue", id, { state: "closed", state_reason: "completed", status: "done", remote_updated_at: "2026-03-01T00:00:00Z" });
    moveIssues(store, LIFECYCLE, [id], "in_review", fakeRemote(poll));
    await settle();
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ state: "closed", state_reason: "completed", status: "done", remote_updated_at: "2026-03-01T00:00:00Z" });
  });

  test("leaves the issue for the automatic close, which closes it and records done", async () => {
    const id = published();
    const remote = fakeRemote();
    moveIssues(store, LIFECYCLE, [id], "in_review", remote);
    await settle();
    expect(statusOf(id)).toBe("in_review");
    const task = store.appendTask(PLANNER, { issueId: id, title: "t", state: "in_progress" });
    store.updateTask(PLANNER, task, { reviewMode: "truest" });
    store.updateTask(PLANNER, task, { state: "done", move: { cause: "merged", causeRef: null } });
    await closeIssuesIfDone(store, LIFECYCLE, [id], remote);
    expect(store.getIssue(id)).toMatchObject({ state: "closed", status: "done", statusCategory: "completed", active: false });
  });

  const statusOf = (id: string) => store.getIssue(id)!.status;

  /** The real writeIssue over a GitHub that holds one issue; `edit` is a change a person makes there. */
  function fakeGitHub() {
    let held: Record<string, unknown> = { node_id: "I1", number: 1, html_url: "https://github.com/o/r/issues/1", title: "From the remote", body: "", state: "open", status: { name: "In progress" }, updated_at: BEFORE };
    let changes = 0;
    const edit = (fields: Record<string, unknown>) => {
      held = { ...held, ...fields, updated_at: `2026-02-0${++changes}T00:00:00Z` };
    };
    const answered = () => ({ sent: true as const, status: 200, headers: {}, body: JSON.stringify(held) });
    const writer: RemoteIssueWriter = (target, change) =>
      writeIssue({
        target,
        edit: change,
        ask: async () => answered(),
        send: async ({ fields }) => {
          const { status, ...rest } = fields as Record<string, unknown>;
          edit({ ...rest, ...(status === undefined ? {} : { status: { name: status } }) });
          return answered();
        },
      });
    return { writer, edit, held: () => held };
  }

  async function moveThenMerge(id: string, remote: RemoteIssueWriter): Promise<void> {
    moveIssues(store, LIFECYCLE, [id], "in_review", remote);
    await settle();
    const task = store.appendTask(PLANNER, { issueId: id, title: "t", state: "in_progress" });
    store.updateTask(PLANNER, task, { reviewMode: "truest" });
    store.updateTask(PLANNER, task, { state: "done", move: { cause: "merged", causeRef: null } });
    await closeIssuesIfDone(store, LIFECYCLE, [id], remote);
  }

  test("a move over an unread change records the status alone, so the automatic close leaves the issue open", async () => {
    const id = published();
    const github = fakeGitHub();
    github.edit({ body: "## Required outcomes\n- [ ] the export works" });
    await moveThenMerge(id, github.writer);
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ state: "open", status: "in_review", remote_updated_at: BEFORE });
    expect(github.held().state).toBe("open");
  });

  test("a move with nothing unread records the new time, so the automatic close closes the issue at once", async () => {
    const id = published();
    const github = fakeGitHub();
    await moveThenMerge(id, github.writer);
    expect(store.getIssue(id)!.state).toBe("closed");
    expect(github.held().state).toBe("closed");
  });

  test("a move not written for the remote's status, over an unread change, keeps the record's old update time", async () => {
    const id = published();
    const github = fakeGitHub();
    github.edit({ status: { name: "Todo" } });
    store.appendTask(PLANNER, { issueId: id, title: "t", state: "abandoned" });
    moveIssues(store, LIFECYCLE, [id], "backlog", github.writer);
    await settle();
    expect(store.mirror.rowOf("issue", id)!.remote_updated_at).toBe(BEFORE);
  });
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

  // An unmet required outcome keeps the issue open, so the status the merge left it at shows; without one it closes as done.
  for (const how of ["by tmb's pull request", "by hand, without tmb's pull request tools"] as const) {
    for (const [body, after] of [["## Required outcomes\n- [ ] the export works", { state: "open", status: "in_review" }], ["", { state: "closed", status: "done" }]] as const) {
      test(`reviewed work merged ${how} leaves its issue ${after.state} and ${after.status}`, async () => {
        fx.store.updateIssue(fx.PLANNER, fx.issueId, { body });
        const id = await reviewedFeature();
        if (how === "by tmb's pull request") {
          const origin = path.join(fx.scratch, "origin.git");
          git(fx.scratch, "init", "-q", "--bare", origin);
          git(fx.project, "remote", "add", "origin", origin);
          git(fx.project, "push", "-q", "origin", "main");
          const url = "https://github.com/o/r/pull/1";
          await new FeatureReviewService(fx.store, fx.PLANNER, fx.context(), { open: () => ({ ok: true, url }), existing: () => null }).pr({ feature: fx.FEATURE, title: "The goal" });
          settleFeatureByPullRequest(fx.store, { kind: "tmb", source: "syncer" }, id, url, "merged");
        } else {
          git(fx.project, "merge", "-q", "--no-ff", "-m", "merge", fx.FEATURE);
          refreshPullRequestStates(fx.store, fx.PLANNER, fx.project);
        }
        expect(fx.store.getFeature(id)!.state).toBe("merged");
        expect(issueGet(fx.store, HUMAN, { id: fx.issueId }).issue).toMatchObject(after);
      });
    }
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
