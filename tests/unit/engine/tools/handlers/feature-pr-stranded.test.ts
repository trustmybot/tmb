// A feature's pull request that merged at an older commit than its tip strands the commits folded in
// after it opened (trustmybot/tmb#548, part 3): the feature stays open, tmb names the commits not
// delivered, and feature_pr opens a new pull request when the stored one is no longer open.
// Runs against real git repositories in a temporary folder.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { FeatureReviewService, featureStart, taskClose, type PullRequests } from "../../../../../src/engine/tools/handlers/index.ts";
import { recordedPullRequestEnds, settleFeatureByPullRequest } from "../../../../../src/engine/tools/handlers/pull-request-state.ts";
import type { Actor } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import { commitFile, context, FEATURE, PLANNER, project, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useFeatureProject();

const SYNCER: Actor = { kind: "tmb", source: "syncer", remote: "the-merger" };
const OLD_PR = "https://github.com/o/r/pull/1";
const NEW_PR = "https://github.com/o/r/pull/2";

/** A task on FEATURE writing `file`, closed so its commit is folded into the branch; returns the new tip. */
async function foldTask(file: string): Promise<string> {
  const started = startTask([file], { feature: FEATURE });
  commitFile(started.worktree, file);
  await taskClose(store, WORKER, { id: started.id }, context());
  return tip();
}

/**
 * FEATURE with an origin, its first task folded in at `first`, reviewed and its pull request OLD_PR
 * opened by feature_pr at `first`; the service's open calls are kept in `calls`.
 */
async function openedAtFirst(): Promise<{ id: string; first: string; service: FeatureReviewService; calls: (readonly string[])[] }> {
  const origin = path.join(scratch, "origin.git");
  git(scratch, "init", "-q", "--bare", origin);
  git(project, "remote", "add", "origin", origin);
  git(project, "push", "-q", "origin", "main");
  const urls = [OLD_PR, NEW_PR];
  const calls: (readonly string[])[] = [];
  const pullRequests: PullRequests = { open: (_dir, args) => (calls.push(args), { ok: true, url: urls[calls.length - 1]! }), existing: () => null };
  const service = new FeatureReviewService(store, PLANNER, context(), pullRequests);
  const id = featureStart(store, PLANNER, { name: FEATURE }, context()).id;
  const first = await foldTask("src/first.ts");
  store.appendReview(PLANNER, { featureId: id, commitSha: first, verdict: "pass" });
  expect((await service.pr({ feature: FEATURE, title: "The goal" })).url).toBe(OLD_PR);
  return { id, first, service, calls };
}

/** The syncer folds the pull request at `url` as `state` at head `head`: its row first, then the feature. */
function syncerFolds(id: string, url: string, state: "merged" | "closed", head: string): string | null {
  store.mirror.updateMirrored(SYNCER, "pull_request", store.mirror.pullRequestAt(url)!.id, { remote: "github.com/o/r", remote_id: `PR_${url}`, state, head_commit: head });
  return settleFeatureByPullRequest(store, SYNCER, id, url, state);
}

describe("a pull request merged at an older commit than the feature's tip (trustmybot/tmb#548)", () => {
  test("leaves the feature open, names the commits not delivered, and feature_pr opens a new pull request for the tip", async () => {
    const { id, first, service, calls } = await openedAtFirst();
    const second = await foldTask("src/second.ts");
    const third = await foldTask("src/third.ts");
    const before = store.history(id).at(-1)!.id;

    expect(syncerFolds(id, OLD_PR, "merged", first)).toBe("open");
    expect(store.getFeature(id)!.state).toBe("open");
    expect(store.history(id).at(-1)).toMatchObject({ actor: SYNCER, data: { state: "open", merged_head: first, tip: third, undelivered: [second, third] } });
    const ends = recordedPullRequestEnds(store, { since: null, through: store.history(id).at(-1)!.id, exceptSession: null });
    const line = ends.find((each) => each.startsWith(`${FEATURE}:`))!;
    expect(line).toContain(`merged at ${first}`);
    expect(line).toContain(`2 commits were not delivered: ${second}, ${third}`);
    expect(line).toContain("feature_pr");
    expect(recordedPullRequestEnds(store, { since: null, through: before, exceptSession: null })).toEqual([]);

    store.appendReview(PLANNER, { featureId: id, commitSha: third, verdict: "pass" });
    const opened = await service.pr({ feature: FEATURE, title: "The rest" });
    expect(opened).toMatchObject({ url: NEW_PR, tip: third });
    expect(calls).toHaveLength(2);
    expect(store.getFeature(id)).toMatchObject({ state: "pr_open", prUrl: NEW_PR });
    expect(syncerFolds(id, NEW_PR, "merged", third)).toBe("merged");
  });

  test("a pull request merged at the feature's tip still moves the feature to merged", async () => {
    const { id, first } = await openedAtFirst();
    expect(syncerFolds(id, OLD_PR, "merged", first)).toBe("merged");
    expect(store.getFeature(id)!.state).toBe("merged");
    expect(store.history(id).at(-1)!.data).not.toHaveProperty("undelivered");
  });
});

describe("feature_pr on a feature in pr_open whose stored pull request is no longer open (trustmybot/tmb#548)", () => {
  for (const state of ["merged", "closed"] as const) {
    test(`a stored pull request the record holds ${state} gets a new one for the tip, not the old url`, async () => {
      const { id, first, service, calls } = await openedAtFirst();
      const second = await foldTask("src/second.ts");
      // The row's end is recorded, the feature's is not yet.
      store.mirror.updateMirrored(SYNCER, "pull_request", store.mirror.pullRequestAt(OLD_PR)!.id, { remote: "github.com/o/r", remote_id: "PR_1", state, head_commit: first });
      expect(store.getFeature(id)!.state).toBe("pr_open");
      store.appendReview(PLANNER, { featureId: id, commitSha: second, verdict: "pass" });
      const opened = await service.pr({ feature: FEATURE, title: "The rest" });
      expect(opened).toMatchObject({ url: NEW_PR, tip: second });
      expect(calls).toHaveLength(2);
      expect(store.getFeature(id)).toMatchObject({ state: "pr_open", prUrl: NEW_PR });
    });
  }

  test("a stored pull request still open is updated by the push, and no new one opens", async () => {
    const { id, service, calls } = await openedAtFirst();
    const second = await foldTask("src/second.ts");
    store.appendReview(PLANNER, { featureId: id, commitSha: second, verdict: "pass" });
    expect((await service.pr({ feature: FEATURE, title: "The goal" })).url).toBe(OLD_PR);
    expect(calls).toHaveLength(1);
  });
});
