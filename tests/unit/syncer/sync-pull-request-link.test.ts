// A pull request opened or merged without tmb: the syncer links it to the feature branch or truest
// task whose branch it delivers, moves it as opening and merging it would, and sends the review
// mark that waited for its head. Real git repositories in a temporary folder; `gh` is a stand-in.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { Folder } from "../../../src/syncer/index.ts";
import type { RemotePullRequest } from "../../../src/syncer/types.ts";
import { git } from "../../lib/git.ts";
import { githubStandIn } from "../../lib/github-stand-in.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { changes } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const REMOTE = "github.com/example/project";
const LATER = "2099-01-01T00:00:00Z";
const BRANCH = "feat/mirror";

let scratch: string;
let record: TestRecord;
let project: string;
let store: Store;
let path0: string | undefined;
let github: ReturnType<typeof githubStandIn>;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-link-")));
  record = openRecord({ base_branch: "dev" });
  ({ dir: project, store } = record);
  git(project, "init", "-q", "-b", "dev");
  git(project, "config", "user.name", "t");
  git(project, "config", "user.email", "t@example.com");
  writeFileSync(path.join(project, ".gitignore"), ".tmb/\n");
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "first");
  git(scratch, "init", "-q", "--bare", path.join(scratch, "origin.git"));
  git(project, "remote", "add", "origin", path.join(scratch, "origin.git"));
  // Every `gh` call of a test reaches the stand-in, never GitHub.
  path0 = process.env.PATH;
  const env = { PATH: process.env.PATH! };
  github = githubStandIn(scratch, env, git);
  github.point(project);
  process.env.PATH = env.PATH;
});

afterEach(() => {
  process.env.PATH = path0;
  record.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** Commits a new file on BRANCH; returns the commit. */
function commit(file: string): string {
  git(project, "checkout", "-q", BRANCH);
  writeFileSync(path.join(project, file), `${file}\n`);
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", file);
  const sha = git(project, "rev-parse", "HEAD");
  git(project, "checkout", "-q", "dev");
  return sha;
}

/** A body whose required outcomes are settled, so merged work closes its issue. */
const SETTLED = "## Required outcomes\n- [x] it works";

/** A feature branch with one done task on it, its issue open and in progress. */
function feature(): { id: string; issueId: string; taskId: string; head: string } {
  git(project, "branch", BRANCH);
  const id = store.createFeature(PLANNER, { name: BRANCH, baseBranch: "dev", baseCommit: git(project, "rev-parse", "dev") });
  const issueId = store.createIssue(PLANNER, { title: "goal", body: SETTLED });
  store.updateIssue(PLANNER, issueId, { status: "in_progress" });
  const head = commit("one.txt");
  const taskId = store.appendTask(PLANNER, { issueId, title: "one", state: "done", featureId: id });
  store.updateTask(PLANNER, taskId, { commitSha: head });
  return { id, issueId, taskId, head };
}

function pullRequest(fields: Partial<RemotePullRequest> = {}, number = 7) {
  const answer = changes();
  const made = {
    ...answer.pullRequests[0]!,
    remoteId: `P${number}`,
    number,
    url: `https://${REMOTE}/pull/${number}`,
    remote: REMOTE,
    baseRemote: REMOTE,
    headRemote: REMOTE,
    baseBranch: "dev",
    headBranch: BRANCH,
    createdAt: LATER,
    remoteUpdatedAt: LATER,
    ...fields,
  };
  return { issues: [], comments: [], milestones: [], pullRequests: [made] };
}

async function fold(answer: ReturnType<typeof pullRequest>): Promise<void> {
  const folder = new Folder(store, ".");
  folder.fold(answer);
  await folder.closeSettledIssues(undefined);
}

const states = (id: string) => store.history(id).flatMap((event) => (event.type === "updated" && typeof event.data.state === "string" ? [event.data.state] : []));

describe("a pull request no row links", () => {
  test("open, links to the feature branch of its head, which is pr_open with its issues in review", async () => {
    const goal = feature();
    await fold(pullRequest({ headCommit: goal.head }));
    expect(store.getFeature(goal.id)).toMatchObject({ state: "pr_open", prUrl: `https://${REMOTE}/pull/7` });
    expect(store.mirror.findMirrored("pull_request", "P7")).toMatchObject({ feature_id: goal.id, link_source: "tmb", head_commit: goal.head });
    expect(store.getIssue(goal.issueId)).toMatchObject({ status: "in_review", statusCategory: "started" });
  });

  test("merged later, moves the feature to merged and closes its issue", async () => {
    const goal = feature();
    await fold(pullRequest({ headCommit: goal.head }));
    await fold(pullRequest({ headCommit: goal.head, state: "merged" }));
    expect(states(goal.id)).toEqual(["pr_open", "merged"]);
    expect(store.getIssue(goal.issueId)!.state).toBe("closed");
  });

  test("first read already merged, moves through pr_open to merged, its issue closed", async () => {
    const goal = feature();
    await fold(pullRequest({ headCommit: goal.head, state: "merged" }));
    expect(states(goal.id)).toEqual(["pr_open", "merged"]);
    expect(store.getIssue(goal.issueId)!.state).toBe("closed");
  });

  test("merged at an older head, leaves the later work open", async () => {
    const goal = feature();
    const later = commit("two.txt");
    const taskId = store.appendTask(PLANNER, { issueId: goal.issueId, title: "two", state: "done", featureId: goal.id });
    store.updateTask(PLANNER, taskId, { commitSha: later });
    await fold(pullRequest({ headCommit: goal.head, state: "merged" }));
    expect(store.getFeature(goal.id)!.state).toBe("open");
    expect(store.history(goal.id).at(-1)!.data).toMatchObject({ merged_head: goal.head, tip: later, undelivered: [later] });
    expect(store.getIssue(goal.issueId)!.state).toBe("open");
  });

  // Its head commit still says whose work it is (pull-request-links.test.ts), but it does not deliver the branch.
  test.each([
    ["from another repository", { headRemote: "github.com/other/project" }],
    ["into another repository", { baseRemote: "github.com/other/project" }],
    ["into another base branch", { baseBranch: "release" }],
    ["of another branch", { headBranch: "feat/other" }],
    ["closed without a merge", { state: "closed" }],
    ["merged, opened before the branch was made", { state: "merged", createdAt: "2001-01-01T00:00:00Z" }],
  ] as const)("%s moves nothing and is not the branch's pull request, linked by its commit alone", async (_name, fields) => {
    const goal = feature();
    await fold(pullRequest({ headCommit: goal.head, ...fields }));
    expect(store.mirror.findMirrored("pull_request", "P7")).toMatchObject({ feature_id: goal.id, task_id: null, link_source: "commit", author: "octocat" });
    expect(store.getFeature(goal.id)).toMatchObject({ state: "open", prUrl: null });
    await fold(pullRequest({ headCommit: goal.head, ...fields, state: "closed", remoteUpdatedAt: "2099-01-02T00:00:00Z" }));
    expect(states(goal.id)).toEqual([]);
  });

  test("never links an abandoned branch, or a merged one to an open pull request", async () => {
    const goal = feature();
    for (const state of ["abandoned", "merged"]) {
      store.updateFeature(PLANNER, goal.id, { state });
      await fold(pullRequest({ headCommit: goal.head }, state === "merged" ? 8 : 7));
      expect(store.getFeature(goal.id)).toMatchObject({ state, prUrl: null });
    }
  });

  test("merged, of a branch already settled, links without moving it", async () => {
    const goal = feature();
    store.updateFeature(PLANNER, goal.id, { state: "merged" });
    await fold(pullRequest({ headCommit: goal.head, state: "merged" }));
    expect(store.mirror.findMirrored("pull_request", "P7")).toMatchObject({ feature_id: goal.id });
    expect(states(goal.id)).toEqual(["merged"]);
  });

  test("merged in the round before a reopen, moves nothing", async () => {
    const goal = feature();
    // The remote keeps whole seconds, so the reopen comes a second after the branch was made.
    await Bun.sleep(1100);
    store.updateFeature(PLANNER, goal.id, { state: "open" }, { reopened: true });
    await fold(pullRequest({ headCommit: goal.head, state: "merged", createdAt: store.getFeature(goal.id)!.createdAt }));
    expect(store.getFeature(goal.id)!.state).toBe("open");
  });

  test("linked by its commit, becomes the branch's pull request once it is retargeted to the base branch", async () => {
    const goal = feature();
    await fold(pullRequest({ headCommit: goal.head, baseBranch: "release" }));
    await fold(pullRequest({ headCommit: goal.head, remoteUpdatedAt: "2099-01-02T00:00:00Z" }));
    expect(store.mirror.findMirrored("pull_request", "P7")).toMatchObject({ feature_id: goal.id, link_source: "tmb" });
    expect(store.getFeature(goal.id)).toMatchObject({ state: "pr_open", prUrl: `https://${REMOTE}/pull/7` });
  });

  test("an older one read after the branch's current one does not take its place", async () => {
    const goal = feature();
    await fold(pullRequest({ headCommit: goal.head }, 9));
    await fold(pullRequest({ headCommit: goal.head, state: "merged", createdAt: "2098-01-01T00:00:00Z" }, 8));
    expect(store.getFeature(goal.id)).toMatchObject({ state: "pr_open", prUrl: `https://${REMOTE}/pull/9` });
  });

  test("links to the truest task of its head, which a merge makes done", async () => {
    const issueId = store.createIssue(PLANNER, { title: "truest" });
    const taskId = store.appendTask(PLANNER, { issueId, title: "own", state: "in_review", branch: BRANCH });
    store.updateTask(PLANNER, taskId, { reviewMode: "truest" });
    await fold(pullRequest());
    expect(store.getTask(taskId)!.prUrl).toBe(`https://${REMOTE}/pull/7`);
    expect(store.getIssue(issueId)).toMatchObject({ status: "in_review", statusCategory: "started" });
    await fold(pullRequest({ state: "merged" }));
    expect(store.getTask(taskId)!.state).toBe("done");
  });
});

describe("the review mark of a commit pushed later", () => {
  test("is sent once when a pull request's head is that commit, and a failure waits without failing the fold", async () => {
    const goal = feature();
    store.recordReviewMark(PLANNER, { featureId: goal.id, commitSha: goal.head, kind: "pass", state: "success", sentAt: null, description: "Passed" });
    await fold(pullRequest({ headCommit: goal.head }));
    expect(github.statuses(goal.head)).toEqual([]);
    git(project, "push", "-q", "origin", BRANCH);
    await fold(pullRequest({ headCommit: goal.head, remoteUpdatedAt: "2099-01-02T00:00:00Z" }));
    await fold(pullRequest({ headCommit: goal.head, remoteUpdatedAt: "2099-01-03T00:00:00Z" }));
    expect(github.statuses(goal.head)).toEqual([{ state: "success", context: "tmb/review", description: "Passed" }]);
  });
});
