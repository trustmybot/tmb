// The review worktree (finding 40): feature_brief hands the reviewer a clean worktree detached at the
// feature branch's tip, its dependency folders linked as a task's are. A later brief keeps it when it is clean at the tip, and replaces it otherwise; a verdict,
// an abandoned branch or a merged one removes it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { featureBrief, featureDrop, featureStart, refreshPullRequestStates, reviewWorktreePath, taskClose } from "../../../../../src/engine/tools/handlers/index.ts";
import { addDetachedWorktree, removeDetachedWorktree } from "../../../../../src/engine/tools/handlers/detached-worktree.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { git } from "../../../../lib/git.ts";
import { asyncRefusal, commitFile, context, FEATURE, featureWithWork, HUMAN, PLANNER, project, refusal, REVIEWER, scratch, startTask, store, tip, useFeatureProject, WORKER, passFeature as pass } from "./feature-branch-fixtures.ts";
import { allDone } from "../../../../lib/checklist.ts";

setDefaultTimeout(30_000);

useFeatureProject();

function brief() {
  return featureBrief(store, REVIEWER, { feature: FEATURE }, context());
}

function reviewWorktree(): string {
  return reviewWorktreePath(project, store.findFeature(FEATURE)!);
}

describe("feature_brief hands the reviewer a worktree at the tip", () => {
  test("the brief names a clean worktree detached at the branch's tip, under tmb's worktrees folder", async () => {
    await featureWithWork();
    const given = brief();
    expect(given.worktree).toBe(reviewWorktree());
    expect(given.worktree!.startsWith(path.join(project, ".tmb", "worktrees", "review-"))).toBe(true);
    expect(given.projectFolder).toBe(given.worktree!);
    expect(git(given.worktree!, "rev-parse", "HEAD")).toBe(tip());
    expect(git(given.worktree!, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
    expect(git(given.worktree!, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(existsSync(path.join(given.worktree!, "a.ts"))).toBe(true);
  });

  test("the main folder's dependency folders are linked into it, and it still reads as clean", async () => {
    mkdirSync(path.join(project, "deps"));
    writeFileSync(path.join(project, "deps", "lib.txt"), "a dependency\n");
    writeSetting(store, HUMAN, "shared_folders", ["deps"]);
    await featureWithWork();
    const given = brief();
    const link = path.join(given.worktree!, "deps");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(path.join(project, "deps"));
    expect(git(given.worktree!, "status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  test("a second brief replaces the old worktree with a clean one at the new tip", async () => {
    await featureWithWork();
    const first = brief();
    writeFileSync(path.join(first.worktree!, "left-behind.txt"), "a reviewer's leftover\n");
    const started = startTask(["b.txt"], { feature: FEATURE });
    commitFile(started.worktree, "b.txt");
    await taskClose(store, WORKER, allDone(store, started.id), context());
    const second = brief();
    expect(second.worktree).toBe(first.worktree);
    expect(git(second.worktree!, "rev-parse", "HEAD")).toBe(tip());
    expect(existsSync(path.join(second.worktree!, "left-behind.txt"))).toBe(false);
    expect(existsSync(path.join(second.worktree!, "b.txt"))).toBe(true);
    // git lists one review worktree for the branch, not two.
    const listed = git(project, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ") && line.includes("review-"));
    expect(listed).toHaveLength(1);
  });

  test("a second brief at an unchanged tip keeps the worktree and the files a running review left in it", async () => {
    await featureWithWork();
    const first = brief();
    const running = path.join(first.worktree!, "test-output.txt");
    writeFileSync(running, "a test run in progress\n");
    const second = brief();
    expect(second.worktree).toBe(first.worktree);
    expect(second.projectFolder).toBe(first.projectFolder);
    expect(readFileSync(running, "utf8")).toBe("a test run in progress\n");
    expect(git(second.worktree!, "rev-parse", "HEAD")).toBe(tip());
  });

  test("a second brief at an unchanged tip re-creates a worktree with an uncommitted change, or one that is gone", async () => {
    await featureWithWork();
    const first = brief();
    writeFileSync(path.join(first.worktree!, "a.ts"), "changed by hand\n");
    const second = brief();
    expect(git(second.worktree!, "status", "--porcelain", "--untracked-files=all")).toBe("");
    rmSync(second.worktree!, { recursive: true, force: true });
    const third = brief();
    expect(existsSync(path.join(third.worktree!, "a.ts"))).toBe(true);
    expect(git(third.worktree!, "rev-parse", "HEAD")).toBe(tip());
  });

  test("an abandoned branch's brief hands no worktree", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    featureDrop(store, PLANNER, { feature: FEATURE, reason: "not needed" }, context());
    const given = brief();
    expect(given.worktree).toBeNull();
    expect(existsSync(reviewWorktree())).toBe(false);
  });
});

describe("the review worktree goes when the review is done", () => {
  test("recording a verdict removes it", async () => {
    await featureWithWork();
    const given = brief();
    const result = await pass(tip());
    expect(result.covered).toBe(true);
    expect(result.cleanupProblem).toBeUndefined();
    expect(existsSync(given.worktree!)).toBe(false);
    expect(git(project, "worktree", "list", "--porcelain")).not.toContain("review-");
  });

  test("a change left in the review worktree refuses the verdict, records nothing and keeps the worktree", async () => {
    await featureWithWork();
    const given = brief();
    writeFileSync(path.join(given.worktree!, "a.ts"), "edited by the reviewer\n");
    const error = await asyncRefusal(() => pass(tip()));
    expect(error.message).toContain(`the folder under review at ${given.worktree}`);
    expect(error.message).toContain("a.ts: put it back");
    expect(store.listFeatureReviews(store.findFeature(FEATURE)!.id)).toEqual([]);
    expect(existsSync(given.worktree!)).toBe(true);
  });

  test("abandoning the branch removes it", async () => {
    await featureWithWork();
    const given = brief();
    featureDrop(store, PLANNER, { feature: FEATURE, reason: "not needed" }, context());
    expect(existsSync(given.worktree!)).toBe(false);
  });

  test("a merged branch's worktree is removed at the next refresh of the pull requests' states", async () => {
    await featureWithWork();
    const given = brief();
    store.updateFeature(HUMAN, store.findFeature(FEATURE)!.id, { state: "merged" });
    refreshPullRequestStates(store, HUMAN, project);
    expect(existsSync(given.worktree!)).toBe(false);
  });
});

describe("a detached worktree of a project in a subfolder of its repo", () => {
  test("its shared folder is linked in the project's folder, and its removal leaves the main folder's untouched", () => {
    const app = path.join(project, "app");
    mkdirSync(app);
    commitFile(project, "app/bun.lock");
    mkdirSync(path.join(app, "deps"));
    writeFileSync(path.join(app, "deps", "lib.txt"), "a dependency\n");
    const worktree = path.join(scratch, "detached");

    const added = addDetachedWorktree(app, worktree, git(project, "rev-parse", "HEAD"), ["deps"]);
    expect(added).toEqual({ worktree, projectFolder: path.join(worktree, "app") });
    expect(readlinkSync(path.join(worktree, "app", "deps"))).toBe(path.join(app, "deps"));
    expect(existsSync(path.join(worktree, "deps"))).toBe(false);
    expect(git(worktree, "status", "--porcelain", "--untracked-files=all")).toBe("");

    // An older tmb placed the link at the worktree's top.
    symlinkSync(path.join(app, "deps"), path.join(worktree, "deps"), "dir");
    expect(removeDetachedWorktree(app, worktree, ["deps"])).toBeNull();
    expect(existsSync(worktree)).toBe(false);
    expect(readFileSync(path.join(app, "deps", "lib.txt"), "utf8")).toBe("a dependency\n");
  });
});
