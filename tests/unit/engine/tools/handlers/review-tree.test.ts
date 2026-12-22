// The tree check at a verdict (trustmybot/tmb#303): feature_review and task_review are taken only
// when the folder under review is clean, ignored files and tmb's own files aside, and its HEAD is the tip the verdict
// names; in agile mode the branch's tip must also be the last one tmb made. A refusal records nothing.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { featureStart, featureUpdate, reviewRecord, taskClose, taskReview } from "../../../../../src/engine/tools/handlers/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { git } from "../../../../lib/git.ts";
import { asyncRefusal, commitFile, context, FEATURE, HUMAN, PLANNER, project, refusal, REVIEWER, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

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

/** The files a Claude Code init writes for tmb, as its adapter names them. */
const HOST_OWN_FILES = [".claude/agents/reviewer.md", ".claude/agents/worker.md", ".mcp.json", ".claude/settings.local.json"];

async function passFeature(commit: string, ownFiles?: readonly string[]) {
  store.appendRun(REVIEWER, { role: "reviewer" });
  const hostOwnFiles = ownFiles === undefined ? undefined : () => [...ownFiles];
  return await reviewRecord(store, REVIEWER, { feature: FEATURE, commit, verdict: "pass" }, { ...context(), hostOwnFiles });
}

/** What tmb init leaves in a project: its lines appended to .gitignore, and its agent files and .mcp.json written. */
function initLeftovers(folder: string): void {
  const gitignore = path.join(folder, ".gitignore");
  // As tmb appends: a newline first when the file does not end with one.
  const separator = readFileSync(gitignore, "utf8").endsWith("\n") ? "" : "\n";
  appendFileSync(gitignore, `${separator}.mcp.json\n.claude/settings.local.json\n`);
  mkdirSync(path.join(folder, ".claude", "agents"), { recursive: true });
  writeFileSync(path.join(folder, ".claude", "agents", "reviewer.md"), "tmb's reviewer\n");
  writeFileSync(path.join(folder, ".claude", "agents", "worker.md"), "tmb's worker\n");
  writeFileSync(path.join(folder, ".mcp.json"), "{}\n");
}

describe("feature_review takes a verdict only on an untouched tree", () => {
  test("a clean project folder records the verdict as before", async () => {
    const goal = await featureWithWork();
    expect((await passFeature(goal.tip)).covered).toBe(true);
    expect(store.listFeatureReviews(goal.featureId)).toHaveLength(1);
  });

  test("a dirty project folder is refused, names each dirty file, and records nothing", async () => {
    const goal = await featureWithWork();
    writeFileSync(path.join(project, "README.md"), "edited by the reviewer\n");
    writeFileSync(path.join(project, "new.txt"), "a file the reviewer made\n");
    const error = await asyncRefusal(() => passFeature(goal.tip));
    expect(error.message).toContain("README.md: put it back with `git checkout -- README.md`");
    expect(error.message).toContain("new.txt (untracked): commit it, move it out of the folder, or add it to .gitignore");
    expect(error.message).toContain("the reviewer edits nothing");
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("an ignored file never counts", async () => {
    const goal = await featureWithWork();
    mkdirSync(path.join(project, ".tmb", "scratch"), { recursive: true });
    writeFileSync(path.join(project, ".tmb", "scratch", "notes.txt"), "ignored\n");
    expect((await passFeature(goal.tip)).covered).toBe(true);
  });

  test("a folder that differs from HEAD only by tmb's own files records the verdict", async () => {
    const goal = await featureWithWork();
    initLeftovers(project);
    expect((await passFeature(goal.tip, HOST_OWN_FILES)).covered).toBe(true);
    expect(store.listFeatureReviews(goal.featureId)).toHaveLength(1);
  });

  test("tmb's .gitignore lines count as tmb's when the file had no newline at its end", async () => {
    await featureWithWork();
    writeFileSync(path.join(project, ".gitignore"), ".tmb/");
    git(project, "commit", "-q", "-am", "no newline at the end");
    featureUpdate(store, PLANNER, { feature: FEATURE }, context());
    initLeftovers(project);
    expect((await passFeature(tip(), HOST_OWN_FILES)).covered).toBe(true);
  });

  test("without the host's own files, only tmb's folder line in .gitignore is tmb's", async () => {
    const goal = await featureWithWork();
    appendFileSync(path.join(project, ".gitignore"), ".tmb/\n");
    expect((await passFeature(goal.tip)).covered).toBe(true);
    appendFileSync(path.join(project, ".gitignore"), ".mcp.json\n");
    const error = await asyncRefusal(() => passFeature(goal.tip));
    expect(error.message).toContain(".gitignore: put it back with `git checkout -- .gitignore`");
  });

  test("a .gitignore change beyond tmb's lines, or another untracked file, is still refused and named", async () => {
    const goal = await featureWithWork();
    initLeftovers(project);
    appendFileSync(path.join(project, ".gitignore"), "secrets/\n");
    writeFileSync(path.join(project, "notes.txt"), "the reviewer's\n");
    const error = await asyncRefusal(() => passFeature(goal.tip, HOST_OWN_FILES));
    expect(error.message).toContain(".gitignore: put it back with `git checkout -- .gitignore`");
    expect(error.message).toContain("notes.txt (untracked): commit it, move it out of the folder, or add it to .gitignore");
    expect(error.message).not.toContain("reviewer.md");
    expect(error.message).not.toContain(".mcp.json");
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("a .gitignore line of tmb's taken away is still refused", async () => {
    const goal = await featureWithWork();
    writeFileSync(path.join(project, ".gitignore"), ".mcp.json\n");
    const error = await asyncRefusal(() => passFeature(goal.tip, HOST_OWN_FILES));
    expect(error.message).toContain(".gitignore: put it back");
  });

  test("no refusal tells the reviewer to delete a file", async () => {
    const goal = await featureWithWork();
    writeFileSync(path.join(project, "README.md"), "edited\n");
    writeFileSync(path.join(project, "loose.txt"), "untracked\n");
    writeFileSync(path.join(project, "staged.txt"), "new and staged\n");
    git(project, "add", "staged.txt");
    const error = await asyncRefusal(() => passFeature(goal.tip));
    expect(error.message).not.toMatch(/\b(remove|delete|rm)\b/i);
    expect(error.message).toContain("staged.txt (staged): unstage it with `git reset -- staged.txt`, then, as it is new, commit it, move it out of the folder, or add it to .gitignore");
  });

  test("a checkout holding the feature branch is the folder under review: dirty there is refused", async () => {
    const goal = await featureWithWork();
    const holder = path.join(scratch, "holder");
    git(project, "worktree", "add", "-q", holder, FEATURE);
    writeFileSync(path.join(holder, "a.txt"), "edited\n");
    const error = await asyncRefusal(() => passFeature(goal.tip));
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
    const error = await asyncRefusal(() => passFeature(theirs));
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
    expect((await passFeature(updated.to)).covered).toBe(true);
    expect(store.listFeatureReviews(goal.featureId).at(-1)!.commitSha).toBe(updated.to);
  });

  test("right after a feature_update fast-forward, the verdict is recorded too", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    commitFile(project, "base.txt");
    const updated = featureUpdate(store, PLANNER, { feature: FEATURE }, context());
    expect(updated.how).toBe("fast_forward");
    expect((await passFeature(updated.to)).covered).toBe(true);
  });
});

describe("task_review takes a verdict only on an untouched worktree", () => {
  async function inReview(file = "t.txt") {
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    const started = startTask([file]);
    const sha = commitFile(started.worktree, file);
    await taskClose(store, WORKER, { id: started.id }, context());
    return { ...started, sha };
  }

  async function passTask(id: string, commit: string, ownFiles?: readonly string[]) {
    store.appendRun(REVIEWER, { role: "reviewer" });
    const hostOwnFiles = ownFiles === undefined ? undefined : () => [...ownFiles];
    return await taskReview(store, REVIEWER, { id, commit, verdict: "pass" }, { ...context(), hostOwnFiles });
  }

  test("a clean worktree at the commit records the verdict as before", async () => {
    const task = await inReview();
    expect((await passTask(task.id, task.sha)).covered).toBe(true);
  });

  test("a dirty worktree is refused, names each dirty file, and records nothing", async () => {
    const task = await inReview();
    writeFileSync(path.join(task.worktree, "t.txt"), "edited\n");
    writeFileSync(path.join(task.worktree, "extra.txt"), "new\n");
    git(task.worktree, "add", "extra.txt");
    const error = await asyncRefusal(() => passTask(task.id, task.sha));
    expect(error.message).toContain("t.txt: put it back with `git checkout -- t.txt`");
    expect(error.message).toContain("extra.txt (staged)");
    expect(store.listTaskReviews(task.id)).toEqual([]);
  });

  test("a worktree whose HEAD moved off the commit is refused, naming both commits", async () => {
    const task = await inReview();
    const moved = commitFile(task.worktree, "review-note.txt");
    const error = await asyncRefusal(() => passTask(task.id, task.sha));
    expect(error.message).toContain(moved);
    expect(error.message).toContain(task.sha);
    expect(store.listTaskReviews(task.id)).toEqual([]);
  });

  test("an ignored file in the worktree never counts", async () => {
    const task = await inReview();
    mkdirSync(path.join(task.worktree, ".tmb"), { recursive: true });
    writeFileSync(path.join(task.worktree, ".tmb", "x"), "ignored\n");
    expect((await passTask(task.id, task.sha)).covered).toBe(true);
  });

  test("a worktree that differs only by tmb's own files records the verdict; another untracked file is refused", async () => {
    const task = await inReview();
    initLeftovers(task.worktree);
    expect((await passTask(task.id, task.sha, HOST_OWN_FILES)).covered).toBe(true);
    const other = await inReview("u.txt");
    initLeftovers(other.worktree);
    writeFileSync(path.join(other.worktree, "stray.txt"), "x\n");
    const error = await asyncRefusal(() => passTask(other.id, other.sha, HOST_OWN_FILES));
    expect(error.message).toContain("stray.txt (untracked): commit it, move it out of the folder, or add it to .gitignore");
    expect(error.message).not.toContain("worker.md");
  });

  test("a worktree that is gone leaves the clean project folder as the folder under review", async () => {
    const task = await inReview();
    rmSync(task.worktree, { recursive: true, force: true });
    expect((await passTask(task.id, task.sha)).covered).toBe(true);
  });
});
