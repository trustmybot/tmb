// The push gate and a squash made by hand: the base branch takes a commit whose tree is that of a
// clean merge of a covered tip into the commit's parent, and nothing with any other change in it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { judgePush } from "../../../../src/engine/hooks/push-gate.ts";
import { featureStart, featureWaive, taskClose } from "../../../../src/engine/tools/handlers/index.ts";
import { git } from "../../../lib/git.ts";
import { commitFile, context, FEATURE, HUMAN, project, startTask, store, tip, useFeatureProject, WORKER } from "../tools/handlers/feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useFeatureProject();

/** A feature branch holding one task's two commits, its tip waived; main has moved on since it was cut. */
async function coveredBranch(): Promise<string> {
  featureStart(store, HUMAN, { name: FEATURE }, context());
  const started = startTask(["a.txt", "b.txt"], { feature: FEATURE });
  commitFile(started.worktree, "a.txt");
  commitFile(started.worktree, "b.txt");
  await taskClose(store, WORKER, { id: started.id }, context());
  await featureWaive(store, HUMAN, { feature: FEATURE, reason: "the Human waived it" }, context());
  const covered = tip();
  commitFile(project, "moved.txt");
  return covered;
}

/** Judges a push of main's tip, onto a remote that holds `before`. */
function pushMain(before: string) {
  const head = git(project, "rev-parse", "main");
  return judgePush(project, "origin", `refs/heads/main ${head} refs/heads/main ${before}\n`);
}

describe("a local squash of a covered branch", () => {
  test("goes to the base branch", async () => {
    await coveredBranch();
    const before = git(project, "rev-parse", "main");
    git(project, "merge", "-q", "--squash", FEATURE);
    git(project, "commit", "-q", "-m", "the goal");
    expect(pushMain(before).decision).toBe("allow");
  });

  test("with another change squashed in is refused", async () => {
    await coveredBranch();
    const before = git(project, "rev-parse", "main");
    git(project, "merge", "-q", "--squash", FEATURE);
    commitFile(project, "extra.txt");
    expect(pushMain(before).decision).toBe("deny");
  });

  test("with a plain commit on top is refused, naming that commit alone", async () => {
    await coveredBranch();
    const before = git(project, "rev-parse", "main");
    git(project, "merge", "-q", "--squash", FEATURE);
    git(project, "commit", "-q", "-m", "the goal");
    commitFile(project, "extra.txt");
    const refused = pushMain(before);
    expect(refused.decision).toBe("deny");
    expect(refused.reason).toContain("write extra.txt");
    expect(refused.reason).not.toContain("the goal");
  });

  test("of only part of the covered branch is refused", async () => {
    const covered = await coveredBranch();
    const before = git(project, "rev-parse", "main");
    git(project, "merge", "-q", "--squash", `${covered}~1`);
    git(project, "commit", "-q", "-m", "half the goal");
    expect(pushMain(before).decision).toBe("deny");
  });

  test("an empty commit is refused", async () => {
    await coveredBranch();
    const before = git(project, "rev-parse", "main");
    git(project, "commit", "-q", "--allow-empty", "-m", "nothing");
    expect(pushMain(before).decision).toBe("deny");
  });
});
