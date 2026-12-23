// Adoption never takes a worktree tmb made itself, one under .tmb/worktrees: only a host's worktree
// becomes a task's. Runs against real git repositories in a temporary folder.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { decide } from "../../../../../src/engine/index.ts";
import { featureStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { git } from "../../../../lib/git.ts";
import { HUMAN, FEATURE, project, store, useFeatureProject, context, startTask, tip } from "./feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useFeatureProject();

describe("a worker that names its task from the review worktree", () => {
  beforeEach(() => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
  });

  function reviewWorktree(): string {
    const folder = path.join(project, ".tmb", "worktrees", "review-abc");
    git(project, "worktree", "add", "-q", "--detach", folder, tip());
    return folder;
  }

  const close = (task: string, folder: string) =>
    decide({ type: "worker-in-folder", projectDir: project, host: "host-a", role: "worker", task, action: folder, closing: true });

  test("leaves it detached at its commit, and the task keeps its own worktree and branch", () => {
    const started = startTask(["src/a"]);
    const review = reviewWorktree();
    const commit = git(review, "rev-parse", "HEAD");

    const answer = close(started.id, review);
    expect(answer).toMatchObject({ decision: "allow", reason: expect.stringContaining("tmb made it") });
    expect(store.getTask(started.id)!.worktree).toBe(started.worktree);
    expect(git(started.worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe(started.branch);
    expect(git(review, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
    expect(git(review, "rev-parse", "HEAD")).toBe(commit);
  });

  test("two tasks whose workers start there are each allowed to close", () => {
    const first = startTask(["src/a"]);
    const second = startTask(["src/b"]);
    const review = reviewWorktree();

    expect(close(first.id, review).decision).toBe("allow");
    expect(close(second.id, review).decision).toBe("allow");
  });
});
