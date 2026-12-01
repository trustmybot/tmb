// The tree check at a verdict (trustmybot/tmb#303): review_feature and review_task are taken only
// when the folder under review is clean, ignored files aside, and its HEAD is the tip the verdict
// names; in agile mode the branch's tip must also be the last one tmb made. A refusal records nothing.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { featureStart, featureUpdate, reviewRecord, taskClose, taskReview } from "../../../../../src/engine/tools/handlers/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { git } from "../../../../lib/git.ts";
import { commitFile, context, FEATURE, HUMAN, PLANNER, project, refusal, REVIEWER, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useFeatureProject();

/** A feature branch with one task folded into it; returns its id and tip. */
async function featureWithWork(): Promise<{ featureId: string; tip: string }> {
  featureStart(store, HUMAN, { name: FEATURE }, context());
  const started = startTask(["a.txt"], { feature: FEATURE });
  commitFile(started.worktree, "a.txt");
  await taskClose(store, WORKER, { id: started.id }, context());
  return { featureId: store.findFeature(FEATURE)!.id, tip: tip() };
}

function passFeature(commit: string) {
  store.appendRun(REVIEWER, { role: "reviewer" });
  return reviewRecord(store, REVIEWER, { feature: FEATURE, commit, verdict: "pass" }, context());
}

describe("review_feature takes a verdict only on an untouched tree", () => {
  test("a clean project folder records the verdict as before", async () => {
    const goal = await featureWithWork();
    expect(passFeature(goal.tip).covered).toBe(true);
    expect(store.listFeatureReviews(goal.featureId)).toHaveLength(1);
  });

  test("a dirty project folder is refused, names each dirty file, and records nothing", async () => {
    const goal = await featureWithWork();
    writeFileSync(path.join(project, "README.md"), "edited by the reviewer\n");
    writeFileSync(path.join(project, "new.txt"), "a file the reviewer made\n");
    const error = refusal(() => passFeature(goal.tip));
    expect(error.message).toContain("README.md: put it back with `git checkout -- README.md`");
    expect(error.message).toContain("new.txt (untracked): remove it");
    expect(error.message).toContain("the reviewer edits nothing");
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("an ignored file never counts", async () => {
    const goal = await featureWithWork();
    mkdirSync(path.join(project, ".tmb", "scratch"), { recursive: true });
    writeFileSync(path.join(project, ".tmb", "scratch", "notes.txt"), "ignored\n");
    expect(passFeature(goal.tip).covered).toBe(true);
  });

  test("a checkout holding the feature branch is the folder under review: dirty there is refused", async () => {
    const goal = await featureWithWork();
    const holder = path.join(scratch, "holder");
    git(project, "worktree", "add", "-q", holder, FEATURE);
    writeFileSync(path.join(holder, "a.txt"), "edited\n");
    const error = refusal(() => passFeature(goal.tip));
    expect(error.message).toContain(holder);
    expect(error.message).toContain("a.txt: put it back");
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("a reviewer's commit on the branch itself is refused, naming the tip and the last tip tmb made", async () => {
    const goal = await featureWithWork();
    const holder = path.join(scratch, "holder");
    git(project, "worktree", "add", "-q", holder, FEATURE);
    const theirs = commitFile(holder, "b.txt");
    git(project, "worktree", "remove", "--force", holder);
    const error = refusal(() => passFeature(theirs));
    expect(error.message).toContain(`is at ${theirs}`);
    expect(error.message).toContain(`last tip tmb made is ${goal.tip}`);
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("right after a feature_update merge, a clean folder at the merged tip records the verdict", async () => {
    const goal = await featureWithWork();
    commitFile(project, "base.txt");
    const updated = featureUpdate(store, PLANNER, { feature: FEATURE }, context());
    expect(updated.how).toBe("merged");
    expect(tip()).toBe(updated.to);
    expect(passFeature(updated.to).covered).toBe(true);
    expect(store.listFeatureReviews(goal.featureId).at(-1)!.commitSha).toBe(updated.to);
  });

  test("right after a feature_update fast-forward, the verdict is recorded too", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    commitFile(project, "base.txt");
    const updated = featureUpdate(store, PLANNER, { feature: FEATURE }, context());
    expect(updated.how).toBe("fast_forward");
    expect(passFeature(updated.to).covered).toBe(true);
  });
});

describe("review_task takes a verdict only on an untouched worktree", () => {
  async function inReview(file = "t.txt") {
    writeSetting(store, HUMAN, "review_mode", "truest");
    const started = startTask([file]);
    const sha = commitFile(started.worktree, file);
    await taskClose(store, WORKER, { id: started.id }, context());
    return { ...started, sha };
  }

  function passTask(id: string, commit: string) {
    store.appendRun(REVIEWER, { role: "reviewer" });
    return taskReview(store, REVIEWER, { id, commit, verdict: "pass" }, context());
  }

  test("a clean worktree at the commit records the verdict as before", async () => {
    const task = await inReview();
    expect(passTask(task.id, task.sha).covered).toBe(true);
  });

  test("a dirty worktree is refused, names each dirty file, and records nothing", async () => {
    const task = await inReview();
    writeFileSync(path.join(task.worktree, "t.txt"), "edited\n");
    writeFileSync(path.join(task.worktree, "extra.txt"), "new\n");
    git(task.worktree, "add", "extra.txt");
    const error = refusal(() => passTask(task.id, task.sha));
    expect(error.message).toContain("t.txt: put it back with `git checkout -- t.txt`");
    expect(error.message).toContain("extra.txt (staged)");
    expect(store.listTaskReviews(task.id)).toEqual([]);
  });

  test("a worktree whose HEAD moved off the commit is refused, naming both commits", async () => {
    const task = await inReview();
    const moved = commitFile(task.worktree, "review-note.txt");
    const error = refusal(() => passTask(task.id, task.sha));
    expect(error.message).toContain(moved);
    expect(error.message).toContain(task.sha);
    expect(store.listTaskReviews(task.id)).toEqual([]);
  });

  test("an ignored file in the worktree never counts", async () => {
    const task = await inReview();
    mkdirSync(path.join(task.worktree, ".tmb"), { recursive: true });
    writeFileSync(path.join(task.worktree, ".tmb", "x"), "ignored\n");
    expect(passTask(task.id, task.sha).covered).toBe(true);
  });

  test("a worktree that is gone leaves the clean project folder as the folder under review", async () => {
    const task = await inReview();
    rmSync(task.worktree, { recursive: true, force: true });
    expect(passTask(task.id, task.sha).covered).toBe(true);
  });
});
