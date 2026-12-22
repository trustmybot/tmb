// feature_start on a feature branch whose pull request merged or closed reopens the same record row
// for a new round on the same branch, taking the base branch in as feature_update does; a dropped
// branch, one still open and a name only git holds are refused. The previous round's pull request
// does not move the reopened branch again. Runs against real git repositories in a temporary folder.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FeatureReviewService, featureDrop, featureStart, featureWaive, reviewRecord, taskClose, type PullRequests } from "../../../../../src/engine/tools/handlers/index.ts";
import { refreshLocalMerges, settleFeatureByPullRequest } from "../../../../../src/engine/tools/handlers/pull-request-state.ts";
import { type Actor, featurePrerequisites, issueWorkDone } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import { branches, commitFile, context, FEATURE, HUMAN, issueId, PLANNER, project, asyncRefusal, refusal, REVIEWER, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useFeatureProject();

const SYNCER: Actor = { kind: "tmb", source: "syncer", remote: "the-merger" };
const OLD_PR = "https://github.com/o/r/pull/1";
const NEW_PR = "https://github.com/o/r/pull/2";

/** Commits `file` holding `text` on `branch`, checked out in the project folder for the commit; returns the commit. */
function commitOn(branch: string, file: string, text = `${file}\n`): string {
  git(project, "checkout", "-q", branch);
  mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
  writeFileSync(path.join(project, file), text);
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", `write ${file}`);
  const commit = git(project, "rev-parse", "HEAD");
  git(project, "checkout", "-q", "main");
  return commit;
}

/** A first round on FEATURE with one commit, whose pull request OLD_PR opened at its tip and ended `how`; returns the feature's id. */
function endedRound(how: "merged" | "closed"): string {
  const id = featureStart(store, PLANNER, { name: FEATURE }, context()).id;
  commitOn(FEATURE, "src/round1.ts");
  store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: OLD_PR, prHeadCommit: tip() });
  if (how === "merged") git(project, "merge", "-q", "--no-ff", "-m", "merge the first round", FEATURE);
  // Recorded as a fetched merge or a close records it, with the pull request's own row left open, as when its end was never folded.
  store.updateFeature(SYNCER, id, { state: how });
  return id;
}

/** As endedRound, but the first round's work is a task folded into FEATURE, so the record holds a tip tmb made. */
async function foldedRound(how: "merged" | "closed"): Promise<string> {
  const id = featureStart(store, PLANNER, { name: FEATURE }, context()).id;
  const started = startTask(["src/round1.ts"], { feature: FEATURE });
  commitFile(started.worktree, "src/round1.ts");
  await taskClose(store, WORKER, { id: started.id }, context());
  store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: OLD_PR, prHeadCommit: tip() });
  if (how === "merged") git(project, "merge", "-q", "--no-ff", "-m", "merge the first round", FEATURE);
  store.updateFeature(SYNCER, id, { state: how });
  return id;
}

/** review_feature's pass at `commit`, from a reviewer run this host started. */
async function passFeature(commit: string) {
  store.appendRun(REVIEWER, { role: "reviewer" });
  return await reviewRecord(store, REVIEWER, { feature: FEATURE, commit, verdict: "pass" }, context());
}

/** The detail of the feature's newest event. */
function newestEvent(id: string) {
  return store.history(id).at(-1)!;
}

describe("feature_start reopens a merged or closed feature branch", () => {
  test("a merged one: the same row is open again from the base tip, the base fast-forwarded into the branch, and the event says reopened", () => {
    const id = endedRound("merged");
    const oldTip = tip();
    const base = commitOn("main", "src/later.ts");
    const events = store.history(id).length;

    const reopened = featureStart(store, PLANNER, { name: FEATURE }, context());

    expect(reopened).toMatchObject({ id, name: FEATURE, baseBranch: "main", baseCommit: base, state: "open" });
    expect(store.listFeatures().map((feature) => feature.id)).toEqual([id]);
    expect(store.getFeature(id)).toMatchObject({ state: "open", baseCommit: base, baseMergedCommit: base });
    // The base holds the merged branch, so the branch moves onto it without a merge commit.
    expect(tip()).toBe(base);
    expect(store.history(id)).toHaveLength(events + 1);
    expect(newestEvent(id)).toMatchObject({ type: "updated", actor: PLANNER, data: { reopened: true, reopened_from: "merged", from: oldTip, to: base, how: "fast_forward", state: "open", base_commit: base } });
  });

  test("a closed one: the base is merged into the branch, keeping its own work", () => {
    const id = endedRound("closed");
    const oldTip = tip();
    const base = commitOn("main", "src/theirs.ts");

    const reopened = featureStart(store, PLANNER, { name: FEATURE }, context());

    expect(reopened).toMatchObject({ id, state: "open", baseCommit: base });
    const merged = tip();
    expect(git(project, "rev-list", "--parents", "-n", "1", merged).split(" ").slice(1)).toEqual([oldTip, base]);
    expect(git(project, "ls-tree", "-r", "--name-only", merged).split("\n")).toEqual(expect.arrayContaining(["src/round1.ts", "src/theirs.ts"]));
    expect(newestEvent(id)).toMatchObject({ data: { reopened: true, reopened_from: "closed", from: oldTip, to: merged, how: "merged" } });
  });

  test("a closed one the base has not moved past keeps its tip", () => {
    const id = endedRound("closed");
    const oldTip = tip();
    const base = git(project, "rev-parse", "main");
    expect(featureStart(store, PLANNER, { name: FEATURE }, context())).toMatchObject({ id, state: "open", baseCommit: base });
    expect(tip()).toBe(oldTip);
    expect(newestEvent(id)).toMatchObject({ data: { reopened: true, reopened_from: "closed", from: oldTip, to: oldTip, how: "none" } });
  });

  test("a checkout holding the branch moves with it", () => {
    endedRound("merged");
    const base = commitOn("main", "src/later.ts");
    const holder = path.join(scratch, "holder");
    git(project, "worktree", "add", "-q", holder, FEATURE);
    featureStart(store, PLANNER, { name: FEATURE }, context());
    expect(git(holder, "rev-parse", "HEAD")).toBe(base);
  });

  test("a base merge that conflicts refuses, names the files and changes neither the branch nor the record", () => {
    const id = endedRound("closed");
    commitOn(FEATURE, "README.md", "ours\n");
    commitOn("main", "README.md", "theirs\n");
    const oldTip = tip();
    const before = store.getFeature(id);
    const events = store.history(id).length;

    const error = refusal(() => featureStart(store, PLANNER, { name: FEATURE }, context()));

    expect(error.code).toBe("refused");
    expect(error.message).toContain(`into the feature branch ${FEATURE} conflicts in:\nREADME.md\n`);
    expect(error.message).toContain(`Nothing changed: ${FEATURE} stays at ${oldTip}.`);
    expect(tip()).toBe(oldTip);
    expect(store.getFeature(id)).toEqual(before);
    expect(store.history(id)).toHaveLength(events);
  });
});

describe("delivery across feature rounds", () => {
  test("reopening a merged feature keeps the delivered task and dependency satisfied until more work is assigned", async () => {
    const id = await foldedRound("merged");
    store.updateIssue(HUMAN, issueId, { state: "closed" });
    const dependentIssue = store.createIssue(HUMAN, { title: "Dependent work" });
    store.linkIssues(dependentIssue, "blocked_by", issueId, HUMAN, "validation");
    const dependent = store.createFeature(PLANNER, { name: "feat/dependent", baseBranch: "main", baseCommit: tip() });
    store.appendTask(PLANNER, { issueId: dependentIssue, featureId: dependent, title: "Dependent task" });
    expect(issueWorkDone(store, issueId)).toBe(true);

    featureStart(store, PLANNER, { name: FEATURE }, context());

    expect(issueWorkDone(store, issueId)).toBe(true);
    expect(featurePrerequisites(store, store.getFeature(dependent)!)).toEqual({ ordered: [], unverified: [] });

    store.updateIssue(HUMAN, issueId, { state: "open" });
    const next = startTask(["src/round2.ts"], { feature: FEATURE });
    commitFile(next.worktree, "src/round2.ts");
    await taskClose(store, WORKER, { id: next.id }, context());
    expect(issueWorkDone(store, issueId)).toBe(false);
    expect(featurePrerequisites(store, store.getFeature(dependent)!).ordered).toEqual([
      { feature: store.getFeature(id)!.name, issueId: dependentIssue, blockedById: issueId, stage: "validation" },
    ]);
  });

  test("reopening a feature closed without a merge keeps its undelivered task in dependency ordering", async () => {
    await foldedRound("closed");
    const dependentIssue = store.createIssue(HUMAN, { title: "Dependent work" });
    store.linkIssues(dependentIssue, "blocked_by", issueId, HUMAN, "validation");
    const dependent = store.createFeature(PLANNER, { name: "feat/dependent", baseBranch: "main", baseCommit: tip() });
    store.appendTask(PLANNER, { issueId: dependentIssue, featureId: dependent, title: "Dependent task" });

    featureStart(store, PLANNER, { name: FEATURE }, context());

    expect(issueWorkDone(store, issueId)).toBe(false);
    expect(featurePrerequisites(store, store.getFeature(dependent)!).ordered).toEqual([
      { feature: FEATURE, issueId: dependentIssue, blockedById: issueId, stage: "validation" },
    ]);
  });

  test("a partial merge credits only the work included in its head", async () => {
    const id = featureStart(store, PLANNER, { name: FEATURE }, context()).id;
    const first = startTask(["src/round1.ts"], { feature: FEATURE });
    commitFile(first.worktree, "src/round1.ts");
    await taskClose(store, WORKER, { id: first.id }, context());
    const head = commitOn(FEATURE, "src/other-delivered-work.ts");
    store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: OLD_PR, prHeadCommit: head });
    const undeliveredIssue = store.createIssue(HUMAN, { title: "Work beyond the merged head" });
    const second = startTask(["src/round2.ts"], { feature: FEATURE, issue_id: undeliveredIssue });
    commitFile(second.worktree, "src/round2.ts");
    await taskClose(store, WORKER, { id: second.id }, context());
    git(project, "merge", "-q", "--no-ff", "-m", "merge the PR head", head);

    expect(settleFeatureByPullRequest(store, SYNCER, id, OLD_PR, "merged")).toBe("open");

    expect(issueWorkDone(store, issueId)).toBe(true);
    expect(issueWorkDone(store, undeliveredIssue)).toBe(false);

    store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: NEW_PR, prHeadCommit: tip() });
    expect(settleFeatureByPullRequest(store, SYNCER, id, NEW_PR, "closed")).toBe("closed");
    featureStart(store, PLANNER, { name: FEATURE }, context());

    expect(issueWorkDone(store, issueId)).toBe(true);
    expect(issueWorkDone(store, undeliveredIssue)).toBe(false);
  });
});

describe("review_feature at the reopened tip", () => {
  test("after a reopen that merges the base in, the verdict is recorded at the merged tip", async () => {
    const id = await foldedRound("closed");
    const oldTip = tip();
    commitOn("main", "src/theirs.ts");
    featureStart(store, PLANNER, { name: FEATURE }, context());
    const reopenedTip = tip();
    expect(reopenedTip).not.toBe(oldTip);
    expect(newestEvent(id)).toMatchObject({ data: { how: "merged", from: oldTip, to: reopenedTip } });

    expect((await passFeature(reopenedTip)).covered).toBe(true);
    expect(store.listFeatureReviews(id).at(-1)!.commitSha).toBe(reopenedTip);
  });

  test("after a reopen that fast-forwards a merged feature, the verdict is recorded at the base tip", async () => {
    const id = await foldedRound("merged");
    const base = commitOn("main", "src/later.ts");
    featureStart(store, PLANNER, { name: FEATURE }, context());
    expect(tip()).toBe(base);
    expect(newestEvent(id)).toMatchObject({ data: { how: "fast_forward", to: base } });

    expect((await passFeature(base)).covered).toBe(true);
    expect(store.listFeatureReviews(id).at(-1)!.commitSha).toBe(base);
  });
});

describe("feature_start still refuses", () => {
  test("an open, pr_open or approved feature branch: its next task goes on it", () => {
    const id = featureStart(store, PLANNER, { name: FEATURE }, context()).id;
    for (const state of ["open", "pr_open", "approved"]) {
      if (state !== "open") store.updateFeature(PLANNER, id, { state });
      const error = refusal(() => featureStart(store, PLANNER, { name: FEATURE }, context()));
      expect(error.code).toBe("refused");
      expect(error.message).toBe(`the feature branch ${FEATURE} is still ${state}; start its next task on it with task_start, and finish it before starting it again`);
      expect(store.getFeature(id)!.state).toBe(state);
    }
  });

  test("a name only git holds, with no record row", () => {
    git(project, "branch", "feat/in-git");
    const error = refusal(() => featureStart(store, PLANNER, { name: "feat/in-git" }, context()));
    expect(error.code).toBe("refused");
    expect(error.message).toBe("the branch feat/in-git already exists in git; pick another name");
    expect(store.listFeatures()).toEqual([]);
  });

  test("a dropped (abandoned) feature branch: a new name is needed", () => {
    const id = featureStart(store, PLANNER, { name: FEATURE }, context()).id;
    featureDrop(store, HUMAN, { feature: FEATURE, reason: "not needed" }, context());
    const events = store.history(id).length;
    const error = refusal(() => featureStart(store, PLANNER, { name: FEATURE }, context()));
    expect(error.code).toBe("refused");
    expect(error.message).toBe(`the feature branch ${FEATURE} was abandoned (not needed), and a dropped branch is not reopened; start the work on a new name`);
    expect(store.getFeature(id)!.state).toBe("abandoned");
    expect(store.history(id)).toHaveLength(events);
  });

  test("a second open branch from the session that reopened one", () => {
    endedRound("merged");
    const planner = { ...PLANNER, session: store.openSession({ host: "host-a", hostSessionId: "s2", role: "planner" }) };
    featureStart(store, planner, { name: FEATURE }, context());
    const error = refusal(() => featureStart(store, planner, { name: "feat/second" }, context()));
    expect(error.message).toContain(`this session already has the open feature branch ${FEATURE}`);
    expect(branches()).toEqual([FEATURE, "main"].sort());
  });
});

describe("after a reopen, the previous round's end", () => {
  test("the old pull request's merge or close, folded late, does not move the feature back", () => {
    const id = endedRound("merged");
    featureStart(store, PLANNER, { name: FEATURE }, context());
    // The record still links the old pull request until feature_pr opens the new one.
    expect(store.getFeature(id)!.prUrl).toBe(OLD_PR);
    const events = store.history(id).length;
    expect(settleFeatureByPullRequest(store, SYNCER, id, OLD_PR, "merged")).toBeNull();
    expect(settleFeatureByPullRequest(store, SYNCER, id, OLD_PR, "closed")).toBeNull();
    expect(store.getFeature(id)!.state).toBe("open");
    expect(store.history(id)).toHaveLength(events);
  });

  test("the base holding the previous round's tip does not count as a local merge of the new round", () => {
    const id = endedRound("merged");
    featureStart(store, PLANNER, { name: FEATURE }, context());
    store.updateFeature(PLANNER, id, { state: "approved" });
    refreshLocalMerges(store, PLANNER, project);
    expect(store.getFeature(id)!.state).toBe("approved");
    // Work of the new round, merged locally, does.
    commitOn(FEATURE, "src/round2.ts");
    git(project, "merge", "-q", "--no-ff", "-m", "merge the second round", FEATURE);
    refreshLocalMerges(store, PLANNER, project);
    expect(store.getFeature(id)!.state).toBe("merged");
  });

  test("feature_pr opens a new pull request, the old review at the old tip covers nothing new, and only the new pull request moves it", async () => {
    const origin = path.join(scratch, "origin.git");
    git(scratch, "init", "-q", "--bare", origin);
    git(project, "remote", "add", "origin", origin);
    git(project, "push", "-q", "origin", "main");
    const urls = [OLD_PR, NEW_PR];
    const calls: (readonly string[])[] = [];
    const pullRequests: PullRequests = { open: (_dir, args) => (calls.push(args), { ok: true, url: urls[calls.length - 1]! }), existing: () => null };
    const service = new FeatureReviewService(store, PLANNER, context(), pullRequests);

    const id = featureStart(store, PLANNER, { name: FEATURE }, context()).id;
    // The first round's work is a task folded in: feature_pr takes only a tip tmb made.
    const started = startTask(["src/round1.ts"], { feature: FEATURE });
    commitFile(started.worktree, "src/round1.ts");
    await taskClose(store, WORKER, { id: started.id }, context());
    const oldTip = tip();
    store.appendReview(PLANNER, { featureId: id, commitSha: oldTip, verdict: "pass" });
    expect((await service.pr({ feature: FEATURE, title: "Round one" })).url).toBe(OLD_PR);
    git(project, "merge", "-q", "--no-ff", "-m", "merge the first round", FEATURE);
    git(project, "push", "-q", "origin", "main");
    expect(settleFeatureByPullRequest(store, SYNCER, id, OLD_PR, "merged")).toBe("merged");

    featureStart(store, PLANNER, { name: FEATURE }, context());
    expect(tip()).not.toBe(oldTip);
    const refused = await asyncRefusal(() => service.pr({ feature: FEATURE, title: "Round two" }));
    expect(refused.message).toContain(`its newest review was at ${oldTip}, and the branch has moved since`);
    expect(calls).toHaveLength(1);

    await featureWaive(store, HUMAN, { feature: FEATURE, reason: "the second round is a test" }, context());
    const opened = await service.pr({ feature: FEATURE, title: "Round two" });
    expect(opened.url).toBe(NEW_PR);
    expect(calls).toHaveLength(2);
    expect(store.getFeature(id)).toMatchObject({ state: "pr_open", prUrl: NEW_PR });
    expect(settleFeatureByPullRequest(store, SYNCER, id, OLD_PR, "merged")).toBeNull();
    expect(settleFeatureByPullRequest(store, SYNCER, id, NEW_PR, "merged")).toBe("merged");
  });
});

/**
 * A first round on FEATURE writing src/round1.ts, its pull request OLD_PR opened at that tip and
 * squash-merged: the base gets one new commit with the branch's changes, then a later base commit
 * changes the same file. Returns the feature's id, the merged head and the base tip.
 */
function squashedRound(): { id: string; head: string; base: string } {
  const id = featureStart(store, PLANNER, { name: FEATURE }, context()).id;
  commitOn(FEATURE, "src/round1.ts", "round one\n");
  const head = tip();
  store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: OLD_PR, prHeadCommit: head });
  git(project, "merge", "-q", "--squash", FEATURE);
  git(project, "commit", "-q", "-m", "round one (#1)");
  store.updateFeature(SYNCER, id, { state: "merged" });
  const base = commitOn("main", "src/round1.ts", "round one, changed on the base\n");
  return { id, head, base };
}

describe("feature_start reopens a squash-merged feature branch", () => {
  test("a tip at the merged pull request's head moves to the base tip: no merge, no conflict", () => {
    const { id, head, base } = squashedRound();
    const events = store.history(id).length;

    const reopened = featureStart(store, PLANNER, { name: FEATURE }, context());

    expect(reopened).toMatchObject({ id, state: "open", baseCommit: base });
    expect(tip()).toBe(base);
    expect(store.history(id)).toHaveLength(events + 1);
    expect(newestEvent(id)).toMatchObject({ type: "updated", data: { reopened: true, reopened_from: "merged", from: head, to: base, how: "moved_to_base", state: "open" } });
  });

  test("a checkout holding the branch moves with it", () => {
    const { base } = squashedRound();
    const holder = path.join(scratch, "holder");
    git(project, "worktree", "add", "-q", holder, FEATURE);
    featureStart(store, PLANNER, { name: FEATURE }, context());
    expect(git(holder, "rev-parse", "HEAD")).toBe(base);
    expect(git(holder, "status", "--porcelain")).toBe("");
  });

  test("a branch with commits after the merged head still merges the base and reports the conflict", () => {
    const { id } = squashedRound();
    commitOn(FEATURE, "src/round1.ts", "after the merge\n");
    const oldTip = tip();
    const before = store.getFeature(id);

    const error = refusal(() => featureStart(store, PLANNER, { name: FEATURE }, context()));

    expect(error.code).toBe("refused");
    expect(error.message).toContain(`into the feature branch ${FEATURE} conflicts in:\nsrc/round1.ts\n`);
    expect(tip()).toBe(oldTip);
    expect(store.getFeature(id)).toEqual(before);
  });

  test("a closed one at its pull request's head still merges the base", () => {
    const id = featureStart(store, PLANNER, { name: FEATURE }, context()).id;
    commitOn(FEATURE, "src/round1.ts", "round one\n");
    store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: OLD_PR, prHeadCommit: tip() });
    store.updateFeature(SYNCER, id, { state: "closed" });
    commitOn("main", "src/round1.ts", "theirs\n");
    const error = refusal(() => featureStart(store, PLANNER, { name: FEATURE }, context()));
    expect(error.message).toContain("conflicts in:\nsrc/round1.ts\n");
  });

  test("review_feature records a verdict at the moved tip, and feature_pr pushes it over the old round on origin", async () => {
    const origin = path.join(scratch, "origin.git");
    git(scratch, "init", "-q", "--bare", origin);
    git(project, "remote", "add", "origin", origin);
    git(project, "push", "-q", "origin", "main");
    const calls: (readonly string[])[] = [];
    const pullRequests: PullRequests = { open: (_dir, args) => (calls.push(args), { ok: true, url: NEW_PR }), existing: () => null };
    const service = new FeatureReviewService(store, PLANNER, context(), pullRequests);

    const { id, head, base } = squashedRound();
    git(project, "push", "-q", "origin", "main", FEATURE);
    expect(git(origin, "rev-parse", FEATURE)).toBe(head);

    featureStart(store, PLANNER, { name: FEATURE }, context());
    expect(tip()).toBe(base);
    expect((await passFeature(base)).covered).toBe(true);
    expect(store.listFeatureReviews(id).at(-1)!.commitSha).toBe(base);

    const opened = await service.pr({ feature: FEATURE, title: "Round two" });
    expect(opened).toMatchObject({ url: NEW_PR, tip: base });
    expect(git(origin, "rev-parse", FEATURE)).toBe(base);
  });

  test("feature_pr after the move does not overwrite a branch someone else moved on origin", async () => {
    const origin = path.join(scratch, "origin.git");
    git(scratch, "init", "-q", "--bare", origin);
    git(project, "remote", "add", "origin", origin);
    git(project, "push", "-q", "origin", "main");
    const pullRequests: PullRequests = { open: () => ({ ok: true, url: NEW_PR }), existing: () => null };
    const service = new FeatureReviewService(store, PLANNER, context(), pullRequests);

    const { base } = squashedRound();
    // feature_start cuts from origin's base, so the squash and the base commit reach origin first.
    git(project, "push", "-q", "origin", "main");
    // Someone else's commit on origin's copy of the branch, after the merged head.
    const other = commitOn(FEATURE, "src/theirs.ts");
    git(project, "push", "-q", "origin", FEATURE);
    git(project, "update-ref", `refs/heads/${FEATURE}`, git(project, "rev-parse", `${other}^`));

    featureStart(store, PLANNER, { name: FEATURE }, context());
    expect(tip()).toBe(base);
    await passFeature(base);
    const error = await asyncRefusal(() => service.pr({ feature: FEATURE, title: "Round two" }));
    expect(error.message).toContain("the push did not happen");
    expect(git(origin, "rev-parse", FEATURE)).toBe(other);
  });
});
