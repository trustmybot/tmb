// A task's close pushes the feature branch to origin as a backup. Runs against real git repositories in a temporary folder.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import {
  FeatureReviewService,
  featurePr,
  featureStart,
  featureWaive,
  type PullRequests,
  type TaskCloseResult,
  taskClose,
  taskDrop,
} from "../../../../../src/engine/tools/handlers/index.ts";
import { git } from "../../../../lib/git.ts";
import {
  HUMAN,
  PLANNER,
  WORKER,
  FEATURE,
  scratch,
  project,
  store,
  useFeatureProject,
  context,
  refusal,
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

describe("feature_pr while a task on the branch is open", () => {
  const NEEDER = "feat/needs-it";

  beforeEach(() => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
  });

  function addOrigin(): string {
    const origin = path.join(scratch, "origin.git");
    git(scratch, "init", "-q", "--bare", origin);
    git(project, "remote", "add", "origin", origin);
    return origin;
  }

  /** A fake GitHub that opens every pull request and keeps the arguments it was given. */
  function fakePullRequests(): PullRequests & { calls: (readonly string[])[] } {
    const calls: (readonly string[])[] = [];
    return { calls, open: (_dir, args) => (calls.push(args), { ok: true, url: "https://github.com/o/r/pull/1" }), existing: () => null };
  }

  const waive = () => featureWaive(store, HUMAN, { feature: FEATURE, reason: "the Human waived it" }, context());
  const featureEvents = () => store.history(store.findFeature(FEATURE)!.id);

  test("is refused naming each task not done, before any push or record write; done and abandoned tasks do not count", async () => {
    const origin = addOrigin();
    const closed = startTask(["src/a"]);
    commitFile(closed.worktree, "src/a/one.ts");
    await taskClose(store, WORKER, { id: closed.id }, context());
    const abandoned = startTask(["src/b"]);
    taskDrop(store, PLANNER, { id: abandoned.id, reason: "not needed" }, context());
    const open = startTask(["src/c"]);
    // A commit only on the feature branch, covered, so a push the refusal should not make would show on origin. It is
    // recorded as a waiver straight in the record: feature_waive refuses a tip tmb did not make, and this test is about the open task.
    git(project, "update-ref", `refs/heads/${FEATURE}`, git(project, "commit-tree", `${tip()}^{tree}`, "-p", tip(), "-m", "unpushed"));
    store.recordWaiver(HUMAN, { featureId: store.findFeature(FEATURE)!.id, commitSha: tip(), reason: "the Human waived it", detail: { feature: FEATURE } });
    const onOrigin = git(origin, "rev-parse", `refs/heads/${FEATURE}`);
    expect(onOrigin).not.toBe(tip());
    const events = featureEvents().length;
    const pullRequests = fakePullRequests();

    const error = refusal(() => new FeatureReviewService(store, PLANNER, context(), pullRequests).pr({ feature: FEATURE, title: "The goal" }));
    expect(error.code).toBe("refused");
    expect(error.message).toBe(
      `1 task(s) on ${FEATURE} are not done yet (${open.id}); a pull request opens when the topic is done. If another branch needs this code now, pass needed_by with its name`,
    );
    expect(git(origin, "rev-parse", `refs/heads/${FEATURE}`)).toBe(onOrigin);
    expect(pullRequests.calls).toEqual([]);
    expect(featureEvents().length).toBe(events);
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "open", prUrl: null });
  });

  test("with needed_by it passes that check, so only the review gate stands", () => {
    startTask(["src/c"]);
    const error = refusal(() => featurePr(store, PLANNER, { feature: FEATURE, title: "The goal", needed_by: NEEDER }, context()));
    expect(error.message).toContain(`the pull request of ${FEATURE} opens only after the reviewer passes the branch`);
    expect(error.message).not.toContain("still open");
  });

  test("with needed_by the early pull request opens, its body and the record naming the branch that needs it", () => {
    addOrigin();
    startTask(["src/c"]);
    waive();
    const pullRequests = fakePullRequests();
    const result = new FeatureReviewService(store, PLANNER, context(), pullRequests).pr({ feature: FEATURE, title: "The goal", needed_by: ` ${NEEDER} ` });
    expect(result.url).toBe("https://github.com/o/r/pull/1");
    const args = pullRequests.calls[0]!;
    expect(args[args.indexOf("--body") + 1]).toContain(`Opened before the topic is done: ${NEEDER} needs this code now.`);
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "pr_open" });
    expect(featureEvents().at(-1)!.data).toMatchObject({ state: "pr_open", needed_by: NEEDER });
  });

  test("the body names the preset's merge style after the caller's body and the needed_by line, before tmb's review line", () => {
    addOrigin();
    startTask(["src/c"]);
    waive();
    const pullRequests = fakePullRequests();
    new FeatureReviewService(store, PLANNER, context(), pullRequests).pr({ feature: FEATURE, title: "The goal", body: "What it does.", needed_by: NEEDER });
    const args = pullRequests.calls[0]!;
    const parts = args[args.indexOf("--body") + 1]!.split("\n\n");
    expect(parts.slice(0, 3)).toEqual(["What it does.", `Opened before the topic is done: ${NEEDER} needs this code now.`, "Merge with: squash (Feature branch)."]);
    expect(parts).toHaveLength(4);
  });

  test("with no remote, needed_by makes the branch ready and stays in the record", () => {
    startTask(["src/c"]);
    waive();
    expect(featurePr(store, PLANNER, { feature: FEATURE, title: "The goal", needed_by: NEEDER }, context()).url).toBeNull();
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "approved" });
    expect(featureEvents().at(-1)!.data).toMatchObject({ state: "approved", needed_by: NEEDER });
  });

  test("with every task done, the pull request opens without needed_by", async () => {
    const closed = startTask(["src/a"]);
    commitFile(closed.worktree, "src/a/one.ts");
    await taskClose(store, WORKER, { id: closed.id }, context());
    waive();
    expect(featurePr(store, PLANNER, { feature: FEATURE, title: "The goal" }, context()).url).toBeNull();
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "approved" });
    expect(featureEvents().at(-1)!.data).not.toHaveProperty("needed_by");
  });
});
