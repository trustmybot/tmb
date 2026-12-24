// The rule that links a pull request to its work by the record's evidence: its head commit first, then its head
// branch in the same repo, and none when several tasks or feature branches are named.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Store } from "../../../../src/engine/record/index.ts";
import type { LinkCandidate } from "../../../../src/engine/record/pull-request-links.ts";
import { openTestStore, PLANNER, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REVIEWER = { kind: "agent", role: "reviewer", host: "host-c" } as const;
const REMOTE = "github.com/o/r";
let store: Store;
let issueId: string;
let repo_id: string;
useStoreFixture(() => store.close());

beforeEach(() => {
  store = openTestStore();
  repo_id = store.mirror.repoId(SYNCER, ".");
  store.mirror.remoteOf(SYNCER, REMOTE, ".");
  issueId = store.createIssue(PLANNER, { title: "goal" });
});

const feature = (name: string, repo: string | null = null): string => store.createFeature(PLANNER, { name, baseBranch: "dev", baseCommit: "ba5e000", repo });
const task = (fields: { featureId?: string; branch?: string } = {}): string => store.appendTask(PLANNER, { issueId, title: "work", ...fields });
const folded = (id: string, commitSha: string): void => store.updateTask(PLANNER, id, { state: "done", move: { cause: "folded", causeRef: null }, commitSha });
const match = (candidate: Partial<LinkCandidate>) => store.mirror.linkEvidence().matchOf({ repo_id, head_commit: null, head_branch: null, head_remote: REMOTE, ...candidate });

describe("by commit", () => {
  test("a task's commit on a feature branch links the feature branch, and one of a task on none links the task", () => {
    const goal = feature("feat/a");
    folded(task({ featureId: goal, branch: "tmb/a" }), "aaa1111");
    const alone = task({ branch: "old/b" });
    folded(alone, "bbb2222");
    expect(match({ head_commit: "aaa1111" })).toEqual({ by: "commit", link: { feature_id: goal } });
    expect(match({ head_commit: "bbb2222" })).toEqual({ by: "commit", link: { task_id: alone } });
    expect(match({ head_commit: "ccc3333" })).toBeNull();
  });

  test("a reviewed commit, an earlier fold of a task closed again and the merge that brought the base in are on the feature branch", () => {
    const goal = feature("feat/a");
    const id = task({ featureId: goal });
    folded(id, "aaa1111");
    folded(id, "aaa2222");
    store.appendReview(REVIEWER, { featureId: goal, commitSha: "aaa3333", verdict: "pass" });
    store.updateFeature(PLANNER, goal, { state: "open" }, { from: "aaa3333", to: "aaa4444", how: "merged" });
    for (const head_commit of ["aaa1111", "aaa2222", "aaa3333", "aaa4444"]) expect(match({ head_commit })).toEqual({ by: "commit", link: { feature_id: goal } });
  });

  test("a commit of the base branch that a feature branch starts from or was moved to names none", () => {
    const goal = feature("feat/a");
    store.updateFeature(PLANNER, goal, { state: "open", baseCommit: "ba5e111" }, { from: "aaa1111", to: "ba5e111", how: "moved_to_base" });
    expect(match({ head_commit: "ba5e000" })).toBeNull();
    expect(match({ head_commit: "ba5e111" })).toBeNull();
  });

  test("comes before the branch name, also when it names more than one", () => {
    const [a, b] = [feature("feat/a"), feature("feat/b")];
    folded(task({ featureId: a }), "aaa1111");
    expect(match({ head_commit: "aaa1111", head_branch: "feat/b" })).toEqual({ by: "commit", link: { feature_id: a } });
    store.appendReview(REVIEWER, { featureId: b, commitSha: "aaa1111", verdict: "pass" });
    expect(match({ head_commit: "aaa1111", head_branch: "feat/b" })).toEqual({ by: "commit", ambiguous: { tasks: [expect.any(String)], features: ["feat/b", "feat/a"] } });
  });

  test("two tasks with one commit link none", () => {
    const goal = feature("feat/a");
    const both = [task({ featureId: goal }), task({ featureId: goal })];
    for (const id of both) folded(id, "aaa1111");
    expect(match({ head_commit: "aaa1111" })).toEqual({ by: "commit", ambiguous: { tasks: both, features: ["feat/a"] } });
  });
});

describe("by branch name", () => {
  test("a feature branch's name links it, and a task's branch links the task, on a feature branch or not", () => {
    const goal = feature("feat/a");
    const id = task({ featureId: goal, branch: "tmb/a" });
    expect(match({ head_branch: "feat/a" })).toEqual({ by: "branch_name", link: { feature_id: goal } });
    expect(match({ head_branch: "tmb/a", head_remote: "GitHub.com/O/R" })).toEqual({ by: "branch_name", link: { task_id: id } });
    expect(match({ head_branch: "feat/none" })).toBeNull();
  });

  test("a branch of another repo, a fork or an unknown repository names none", () => {
    feature("feat/a");
    const other = store.mirror.repoId(SYNCER, "web");
    store.mirror.remoteOf(SYNCER, "github.com/o/web", "web");
    expect(match({ head_branch: "feat/a", repo_id: other, head_remote: "github.com/o/web" })).toBeNull();
    expect(match({ head_branch: "feat/a", head_remote: "github.com/fork/r" })).toBeNull();
    expect(match({ head_branch: "feat/a", head_remote: null })).toBeNull();
  });

  test("a branch of two tasks links none, and one of a task and its own feature branch is one match", () => {
    const both = [task({ branch: "old/a" }), task({ branch: "old/a" })];
    expect(match({ head_branch: "old/a" })).toEqual({ by: "branch_name", ambiguous: { tasks: both, features: [] } });
    const goal = feature("feat/a");
    task({ featureId: goal, branch: "feat/a" });
    expect(match({ head_branch: "feat/a" })).toEqual({ by: "branch_name", link: { feature_id: goal } });
    feature("feat/b");
    const stranger = task({ branch: "feat/b" });
    expect(match({ head_branch: "feat/b" })).toEqual({ by: "branch_name", ambiguous: { tasks: [stranger], features: ["feat/b"] } });
  });
});
