// A task's close pushes the feature branch to origin as a backup. Runs against real git repositories in a temporary folder.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import path from "node:path";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { featureStart, type TaskCloseResult, taskClose } from "../../../../../src/engine/tools/handlers/index.ts";
import { git } from "../../../../lib/git.ts";
import {
  HUMAN,
  WORKER,
  FEATURE,
  scratch,
  project,
  store,
  useFeatureProject,
  context,
  startTask,
  commitFile,
  tip,
} from "./feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useFeatureProject();

describe("pushing the feature branch as a backup", () => {
  beforeEach(() => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
  });

  function addOrigin(): string {
    const origin = path.join(scratch, "origin.git");
    git(scratch, "init", "-q", "--bare", origin);
    git(project, "remote", "add", "origin", origin);
    return origin;
  }

  async function closeOne(file: string): Promise<{ closed: TaskCloseResult; id: string; head: string }> {
    const started = startTask([path.dirname(file)]);
    const head = commitFile(started.worktree, file);
    return { closed: await taskClose(store, WORKER, { id: started.id }, context()), id: started.id, head };
  }

  test("pushes the folded feature branch to origin, never forced, and records it", async () => {
    const origin = addOrigin();
    const { closed, id, head } = await closeOne("src/a/one.ts");
    expect(closed.push).toEqual({ result: "pushed", detail: `pushed ${FEATURE} to origin` });
    expect(git(origin, "rev-parse", `refs/heads/${FEATURE}`)).toBe(head);
    expect(store.getTask(id)).toMatchObject({ pushResult: "pushed", pushDetail: `pushed ${FEATURE} to origin` });
    expect(closed.brief.push).toEqual(closed.push);
  });

  test("with no origin, the push is skipped and recorded so", async () => {
    const { closed, id } = await closeOne("src/a/one.ts");
    expect(closed.push).toEqual({ result: "skipped", detail: "the repository has no remote named origin" });
    expect(store.getTask(id)).toMatchObject({ state: "done", pushResult: "skipped" });
  });

  test("a rejected push is recorded as failed with git's message, and the task still closes", async () => {
    const origin = addOrigin();
    // origin holds an unrelated commit on the branch, so a push that is not forced is rejected.
    const unrelated = git(project, "commit-tree", "-m", "someone else's", `${tip()}^{tree}`);
    git(project, "push", "-q", "origin", `${unrelated}:refs/heads/${FEATURE}`);

    const { closed, id, head } = await closeOne("src/a/one.ts");
    expect(closed.push!.result).toBe("failed");
    expect(closed.push!.detail).toContain("rejected");
    expect(store.getTask(id)).toMatchObject({ state: "done", commitSha: head, pushResult: "failed", pushDetail: closed.push!.detail });
    expect(tip()).toBe(head);
    expect(git(origin, "rev-parse", `refs/heads/${FEATURE}`)).toBe(unrelated);
  });
});
