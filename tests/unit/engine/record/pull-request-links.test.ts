// The rule that links a pull request to its work by the record's evidence: its head commit first, then its head
// branch in the same repo, and none when several tasks or feature branches are named.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { failedChecksOfTask, type LinkedTask, pageFailedCheckWork, type Store } from "../../../../src/engine/record/index.ts";
import type { LinkCandidate, TaskLinkCandidate } from "../../../../src/engine/record/pull-request-links.ts";
import { basesBySettings, canDeliver, type LinkToWork } from "../../../../src/engine/record/work-base.ts";
import { dbPath, openTestStore, PLANNER, useStoreFixture } from "../../../lib/store-fixtures.ts";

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

describe("a link by evidence only traces", () => {
  const url = (number: number): string => `https://${REMOTE}/pull/${number}`;
  /** A pull request linked to the feature branch by its head commit, as the syncer links one it did not find to deliver it. */
  const byEvidence = (number: number, feature_id: string, state = "open", more: Record<string, unknown> = {}): string =>
    store.mirror.createMirrored(SYNCER, "pull_request", { repo_id, url: url(number), state, remote: REMOTE, remote_id: `P${number}`, feature_id, link_source: "commit", ...more });
  /** The feature branch's own pull request. */
  const byTmb = (number: number, feature_id: string): string => {
    store.updateFeature(PLANNER, feature_id, { prUrl: url(number), state: "pr_open" });
    return store.mirror.pullRequestAt(url(number))!.id;
  };
  const failed = (remoteId: string, headCommit: string) => ({ remoteId, name: "test", headCommit, conclusion: "failure", endedAt: "2099-01-01T00:00:00Z", url: null });

  test("a failed check on a commit both hold ends on the pull request tmb linked, whichever is read first, also when only the other's work has the commit", () => {
    const [a, b] = [feature("feat/a"), feature("feat/b")];
    folded(task({ featureId: a }), "aaa1111");
    const [own, evidence, unlinked] = [byTmb(1, a), byEvidence(2, a), store.mirror.createMirrored(SYNCER, "pull_request", { repo_id, url: url(3), state: "open", remote: REMOTE, remote_id: "P3" })];
    const other = byTmb(4, b);
    const holderOf = (remoteId: string) => store.failedChecks.pageFailedChecks({ limit: 100, offset: 0 }).checks.find((check) => check.remoteId === remoteId)!.pullRequestId;
    for (const [index, [order, ends]] of ([[[evidence, own], own], [[own, evidence], own], [[evidence, other], other], [[other, evidence], other], [[unlinked, evidence], evidence]] as const).entries()) {
      for (const id of order) store.recordFailedChecks(SYNCER, id, [failed(`CR${index}`, "aaa1111")]);
      expect(holderOf(`CR${index}`)).toBe(ends);
    }
  });

  test("its passed checks are not the branch's own, so they take no task off those a failure may come from", () => {
    const goal = feature("feat/a");
    const [first, second] = [task({ featureId: goal }), task({ featureId: goal })];
    const own = byTmb(1, goal);
    folded(first, "aaa1111");
    byEvidence(2, goal, "open", { head_commit: "aaa1111", checks: "success" });
    folded(second, "bbb2222");
    store.recordFailedChecks(SYNCER, own, [failed("CR1", "bbb2222")]);
    const work = () => pageFailedCheckWork(store, { limit: 1, offset: 0 }).checks[0]!;
    expect(work()).toMatchObject({ passedAt: null, mayComeFrom: [{ task: { id: first } }, { task: { id: second } }] });
    store.mirror.updateMirrored(SYNCER, "pull_request", own, { remote_id: "P1", head_commit: "aaa1111", checks: "success" });
    expect(work()).toMatchObject({ passedAt: "aaa1111", mayComeFrom: [{ task: { id: second } }] });
  });

  test("the feature branch's base is not taken for the base of a merged one that names none", () => {
    const goal = store.createFeature(PLANNER, { name: "feat/a", baseBranch: "release", baseCommit: "ba5e000" });
    byEvidence(2, goal, "merged", { head_commit: "aaa1111" });
    expect(store.ungatedMergedPullRequests()).toMatchObject([{ url: url(2), baseBranch: null }]);
  });
});

describe("the tasks a pull request is linked to", () => {
  const T = (minute: number): string => new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString();
  const at = <R>(minute: number, work: () => R): R => store.backdated(T(minute), work);
  const tasksOf = (commits: string[], fields: Partial<TaskLinkCandidate> = {}) =>
    store.mirror.linkEvidence().tasksOf({ id: "PR", repo_id, head_commit: null, head_branch: null, head_remote: REMOTE, feature_id: null, task_id: null, link_source: null, base_branch: "dev", opened_at: T(10), ended_at: null, ...fields }, commits);
  const byCommit = (...tasks: string[]): LinkedTask[] => tasks.map((id) => ({ task: id, linkSource: "commit" }));
  const byTmb = (...tasks: string[]): LinkedTask[] => tasks.map((id) => ({ task: id, linkSource: "tmb" }));

  test("each task with a commit in the list or at the head, an earlier fold and two tasks of one commit included, and none by a guess", () => {
    const [a, b, c, other] = [task({ featureId: feature("feat/a") }), task({ featureId: feature("feat/b") }), task(), store.appendTask(PLANNER, { issueId, title: "work", repo: "web" })];
    folded(a, "aaa1111");
    folded(a, "aaa2222");
    folded(b, "bbb1111");
    folded(c, "bbb1111");
    folded(other, "eee1111");
    expect(tasksOf(["aaa1111", "bbb1111"])).toEqual(byCommit(a, b, c));
    expect(tasksOf(["zzz"], { head_commit: "aaa2222" })).toEqual(byCommit(a));
    expect(tasksOf(["zzz", "eee1111"], { head_branch: "feat/a" })).toEqual([]);
  });

  test("a commit the record holds on the pull request's own base branch names none, but for one it brought there itself or that came after its end", () => {
    const id = task({ featureId: feature("feat/a") });
    at(1, () => folded(id, "aaa1111"));
    at(20, () => store.createFeature(PLANNER, { name: "feat/next", baseBranch: "dev", baseCommit: "aaa1111" }));
    expect(tasksOf(["aaa1111"])).toEqual([]);
    expect(tasksOf(["aaa1111"], { base_branch: "main" })).toEqual(byCommit(id));
    expect(tasksOf(["aaa1111"], { ended_at: T(15) })).toEqual(byCommit(id));
    folded(id, "ccc1111");
    const merged = store.mirror.createMirrored(SYNCER, "pull_request", { repo_id, url: `https://${REMOTE}/pull/9`, state: "merged", remote: REMOTE, remote_id: "P9", base_branch: "dev", merge_commit: "ccc1111", remote_merged_at: T(30) });
    expect(tasksOf(["ccc1111"])).toEqual([]);
    expect(tasksOf(["ccc1111"], { id: merged, ended_at: T(30) })).toEqual(byCommit(id));
  });

  test("the pull request tmb linked: its own task, or those folded into its feature branch in its own round, up to its end", () => {
    const goal = at(0, () => feature("feat/a"));
    const [first, late, second] = [1, 2, 3].map(() => task({ featureId: goal })) as [string, string, string];
    at(5, () => folded(first, "aaa1111"));
    at(12, () => folded(late, "aaa2222"));
    at(20, () => store.updateFeature(PLANNER, goal, { state: "open", baseCommit: "ba5e111" }, { reopened: true, reopened_from: "merged", from: "aaa1111", to: "ba5e111", how: "moved_to_base" }));
    at(25, () => folded(second, "ccc1111"));
    const own = { feature_id: goal, link_source: "tmb" } as const;
    expect(tasksOf([], own)).toEqual(byTmb(first, late));
    expect(tasksOf(["aaa2222"], { ...own, ended_at: T(11) })).toEqual([...byTmb(first), ...byCommit(late)]);
    expect(tasksOf([], { ...own, opened_at: T(22) })).toEqual(byTmb(second));
    expect(tasksOf([], { ...own, link_source: "commit" })).toEqual([]);
    expect(tasksOf([], { task_id: first, link_source: "tmb" })).toEqual(byTmb(first));
  });

  test("a fold written with the task state's older name counts", () => {
    const id = task({ featureId: feature("feat/a") });
    folded(id, "aaa1111");
    folded(id, "aaa2222");
    const db = new Database(dbPath);
    const triggers = db.query("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events'").all() as { name: string }[];
    for (const { name } of triggers) db.run(`DROP TRIGGER ${name}`);
    db.run("UPDATE events SET data = json_set(data, '$.state', 'closed') WHERE json_extract(data, '$.commit_sha') = 'aaa1111'");
    db.close();
    expect(tasksOf(["aaa1111"])).toEqual(byCommit(id));
  });

  test("are replaced whole but for a tmb link, by one event that changes no row of the pull request, and rebuilt from it", () => {
    const [a, b] = [task(), task()];
    const id = store.mirror.createMirrored(SYNCER, "pull_request", { repo_id, url: `https://${REMOTE}/pull/9`, state: "open", remote: REMOTE, remote_id: "P9" });
    const row = store.mirror.rowOf("pull_request", id);
    store.pullRequestTasks.recordTasks(SYNCER, id, [{ task: b, linkSource: "commit" }, { task: a, linkSource: "tmb" }]);
    const links = [...byTmb(a), ...byCommit(b)];
    expect(store.pullRequestTasks.list(id)).toEqual(links);
    const events = store.history(id).length;
    store.pullRequestTasks.recordTasks(SYNCER, id, [{ task: a, linkSource: "commit" }, { task: b, linkSource: "commit" }]);
    expect(store.history(id)).toHaveLength(events);
    store.pullRequestTasks.recordTasks(SYNCER, id, []);
    expect(store.pullRequestTasks.list(id)).toEqual(byTmb(a));
    expect(store.mirror.rowOf("pull_request", id)).toEqual(row);
    store.rebuildProjections();
    expect(store.pullRequestTasks.list(id)).toEqual(byTmb(a));
    expect(() => store.pullRequestTasks.recordTasks(SYNCER, id, [{ task: b, linkSource: "branch_name" as never }])).toThrow("must be one of tmb, commit");
  });

  test("lead a failed check of a pull request linked to no single work to those tasks, and no other's", () => {
    const [a, b, c] = [task(), task(), task()];
    const [both, none] = [1, 2].map((n) => store.mirror.createMirrored(SYNCER, "pull_request", { repo_id, url: `https://${REMOTE}/pull/${n}`, state: "open", remote: REMOTE, remote_id: `P${n}` })) as [string, string];
    for (const [index, id] of [both, none].entries()) store.recordFailedChecks(SYNCER, id, [{ remoteId: `CR${index}`, name: "test", headCommit: `f${index}`, conclusion: "failure", endedAt: "2099-01-01T00:00:00Z", url: null }]);
    store.pullRequestTasks.recordTasks(SYNCER, both, [{ task: a, linkSource: "commit" }, { task: b, linkSource: "commit" }]);
    const workOf = (id: string) => pageFailedCheckWork(store, { pullRequestIds: [id], limit: 1, offset: 0 }).checks[0]!;
    expect(workOf(both)).toMatchObject({ linked: true, mayComeFrom: [{ task: { id: a } }, { task: { id: b } }] });
    expect(workOf(none)).toMatchObject({ linked: false, mayComeFrom: [] });
    const caused = (id: string) => failedChecksOfTask(store, store.getTask(id)!).mayHaveCaused.map(({ check }) => check.pullRequestId);
    expect([caused(a), caused(c)]).toEqual([[both], []]);
  });
});

describe("the base branch of the work", () => {
  const can = (link: Partial<LinkToWork>, baseOfRepo = (_: string): string | null => "dev") => canDeliver({ link_source: "commit", base_branch: "dev", feature_base: null, repo: ".", ...link }, baseOfRepo);

  test("a pull request can deliver work tmb linked it to, and by any other link only work whose own base it goes into", () => {
    expect(can({ link_source: "tmb", base_branch: null })).toBe(true);
    for (const link_source of ["commit", "branch_name", null] as const) {
      expect([can({ link_source }), can({ link_source, base_branch: "release" }), can({ link_source, feature_base: "feat/below" }), can({ link_source, base_branch: "feat/below", feature_base: "feat/below" })]).toEqual([true, false, false, true]);
    }
  });

  test("an unknown base on either side proves nothing", () => {
    expect([can({ base_branch: null }), can({}, () => null), can({ base_branch: null }, () => null)]).toEqual([false, false, false]);
  });

  test("a repo's base is its own in a workspace of several, else the project's, and the settings are read once, only when asked for", () => {
    let reads = 0;
    const several = basesBySettings(() => (reads++, { base_branch: "main", repos: { api: { base_branch: "dev" }, web: {} } }));
    expect(reads).toBe(0);
    expect(["api", "web", "gone"].map(several)).toEqual(["dev", null, null]);
    expect(reads).toBe(1);
    expect(basesBySettings(() => ({ base_branch: "main", repos: null }))(".")).toBe("main");
    expect(basesBySettings(() => null)(".")).toBeNull();
  });
});
