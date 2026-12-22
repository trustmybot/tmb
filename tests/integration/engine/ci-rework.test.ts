import { expect, setDefaultTimeout, test } from "bun:test";
import { taskHistory } from "../../../src/engine/tools/handlers/trail.ts";
import { taskStart } from "../../../src/engine/tools/handlers/index.ts";
import { foldPullRequest, type Ask } from "../../../src/syncer/index.ts";
import { context, FEATURE, PLANNER, REVIEWER, spec, store, useTaskProject } from "../../unit/engine/tools/handlers/tasks-fixtures.ts";

setDefaultTimeout(30_000);
useTaskProject();

test("a synced failure starts a task linked to its exact reviewed head", async () => {
  const feature = store.listFeatures().find((item) => item.name === FEATURE)!;
  const url = "https://github.com/trustmybot/tmb/pull/2";
  store.updateFeature(PLANNER, feature.id, { state: "pr_open", prUrl: url, prHeadCommit: "old" });
  const review = store.backdated("2026-01-01T00:00:00Z", () => store.appendReview(REVIEWER, { featureId: feature.id, commitSha: "old", verdict: "pass" }));
  const pull = {
    node_id: "P2", number: 2, html_url: url, title: "CI", body: "", state: "open", user: { login: "octocat" },
    head: { sha: "new", ref: FEATURE }, base: { ref: "main" },
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
  };
  const ask: Ask = async (request) => {
    const path = request.path;
    const body = path.includes("/commits?") ? [{ sha: "old" }, { sha: "new" }] :
      path.includes("/check-runs?") ? { check_runs: path.includes("/old/") ? [{
        id: 1, head_sha: "old", name: "build", conclusion: "failure", completed_at: "2026-01-03T00:00:00Z", html_url: url,
      }] : [] } : path.includes("/pulls/2") ? pull : { data: { nodes: [] } };
    return { sent: true, status: 200, headers: {}, body: JSON.stringify(body) };
  };
  expect(await foldPullRequest(store, ".", { host: "github.com", owner: "trustmybot", name: "tmb" }, ask, 2)).toMatchObject({ ok: true });
  const pr = store.mirror.pullRequestAt(url)!;
  const check = store.listFailedPullRequestChecks(pr.id)[0]!;
  const task = taskStart(store, PLANNER, spec({ feature: FEATURE, cause: "failed_check", cause_ref: check.id }), context());
  expect(store.reviewedCIRework()).toEqual([expect.objectContaining({
    taskId: task.id, branch: FEATURE, taskBranch: task.branch, pullRequestId: pr.id, checkId: check.id, headCommit: "old", reviewId: review,
  })]);
  store.backdated("2026-01-01T12:00:00Z", () => store.appendReview(REVIEWER, { featureId: feature.id, commitSha: "other", verdict: "fail" }));
  taskStart(store, PLANNER, { reopen: task.id, note: "Human feedback", cause: "human_feedback", cause_ref: pr.id }, context());
  expect(store.reviewedCIRework()).toHaveLength(1);
  store.backdated("2026-01-04T00:00:00Z", () => store.appendReview(REVIEWER, { featureId: feature.id, commitSha: "old", verdict: "fail" }));
  store.updateFeature(PLANNER, feature.id, { prUrl: "https://github.com/trustmybot/tmb/pull/3", prHeadCommit: "newer" });
  expect(taskHistory(store, PLANNER, { id: task.id }).failedChecks).toEqual([expect.objectContaining({
    id: check.id, pullRequestId: pr.id, headCommit: "old", name: "build", conclusion: "failure",
    url, pullRequestUrl: url, ownership: "feature", ownerFeatureId: feature.id,
  })]);
  expect(store.reviewedCIRework()).toHaveLength(1);
  store.backdated("2026-01-02T00:00:00Z", () => store.appendReview(REVIEWER, { featureId: feature.id, commitSha: "old", verdict: "fail" }));
  expect(store.reviewedCIRework()).toEqual([]);
  store.backdated("2026-01-05T00:00:00Z", () => store.appendReview(REVIEWER, { featureId: feature.id, commitSha: "old", verdict: "pass" }));
  expect(store.reviewedCIRework()).toEqual([]);
});

test("task pull requests identify the task branch and exclude unrelated failures", () => {
  const owner = taskStart(store, PLANNER, spec(), context());
  const other = taskStart(store, PLANNER, spec(), context());
  const url = "https://github.com/trustmybot/tmb/pull/4";
  store.updateTask(PLANNER, owner.id, { prUrl: url, prHeadCommit: "old" });
  const pr = store.mirror.pullRequestAt(url)!;
  store.backdated("2026-01-01T00:00:00Z", () => store.appendReview(REVIEWER, { taskId: owner.id, commitSha: "old", verdict: "pass" }));
  const check = store.ingestFailedPullRequestCheck(PLANNER, {
    pullRequestId: pr.id, remoteRunId: "42", attempt: 1, headCommit: "old", name: "build",
    conclusion: "failure", endedAt: "2026-01-02T00:00:00Z", url,
  });
  const rework = taskStart(store, PLANNER, { reopen: owner.id, note: "CI failed", cause: "failed_check", cause_ref: check }, context());
  expect(store.reviewedCIRework()).toEqual([expect.objectContaining({ branch: owner.branch, taskBranch: rework.branch })]);
  expect(taskHistory(store, PLANNER, { id: owner.id }).failedChecks).toEqual([expect.objectContaining({ id: check, ownership: "task" })]);
  expect(taskHistory(store, PLANNER, { id: other.id })).not.toHaveProperty("failedChecks");
});
