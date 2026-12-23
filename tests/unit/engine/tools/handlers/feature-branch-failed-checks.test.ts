// The tasks a failed check may come from when the base was merged into the feature branch with plain
// git: the folds are the ones the real close records, on a real repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { featureStart, taskClose } from "../../../../../src/engine/tools/handlers/index.ts";
import { pageFailedCheckWork } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import { commitFile, context, FEATURE, HUMAN, mergeInto, project, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useFeatureProject();

const URL = "https://github.com/o/r/pull/1";

async function land(file: string): Promise<{ id: string; commit: string }> {
  const started = startTask([file], { feature: FEATURE });
  commitFile(started.worktree, file);
  await taskClose(store, WORKER, { id: started.id }, context());
  return { id: started.id, commit: tip() };
}

/** A base commit merged into the feature branch by plain git; returns the merge. */
function handMerge(): string {
  commitFile(project, "base.txt");
  return mergeInto(project, path.join(scratch, "holder"), FEATURE);
}

function pullRequest() {
  featureStart(store, HUMAN, { name: FEATURE }, context());
  store.updateFeature(HUMAN, store.findFeature(FEATURE)!.id, { prUrl: URL });
  const id = store.mirror.pullRequestAt(URL)!.id;
  const read = (head_commit: string, checks: string) => store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "pull_request", id, { remote_id: "R1", head_commit, checks });
  return {
    passed: (commit: string) => read(commit, "success"),
    fails: (commit: string) => {
      read(commit, "failure");
      store.recordFailedChecks({ kind: "tmb", source: "syncer" }, id, [{ remoteId: "CR1", name: "test", headCommit: commit, conclusion: "failure", endedAt: "2099-01-01T00:00:00Z", url: "https://ci.example/1" }]);
      const found = pageFailedCheckWork(store, { limit: 10, offset: 0 }).checks[0]!;
      return { tasks: found.mayComeFrom.map((each) => each.task.id), passedAt: found.passedAt };
    },
  };
}

describe("a base merge made with plain git", () => {
  test("a pass on it, then a task folded: only that task may have broken the check", async () => {
    const pr = pullRequest();
    await land("a.txt");
    await land("b.txt");
    const merge = handMerge();
    pr.passed(merge);
    const c = await land("c.txt");
    expect(pr.fails(c.commit)).toEqual({ tasks: [c.id], passedAt: merge });
  });

  test("a failure on it after a pass: no task, and what passed", async () => {
    const pr = pullRequest();
    const a = await land("a.txt");
    pr.passed(a.commit);
    expect(pr.fails(handMerge())).toEqual({ tasks: [], passedAt: a.commit });
  });

  test("a pass on a merge that does not hold B, first shown after B, does not leave B out", async () => {
    const pr = pullRequest();
    const a = await land("a.txt");
    commitFile(project, "base.txt");
    // A merge of the base into the branch as it was, kept off the branch.
    const aside = git(project, "commit-tree", `${FEATURE}^{tree}`, "-p", FEATURE, "-p", "main", "-m", "aside");
    const b = await land("b.txt");
    pr.passed(aside);
    expect(pr.fails(b.commit)).toEqual({ tasks: [a.id, b.id], passedAt: null });
  });
});
