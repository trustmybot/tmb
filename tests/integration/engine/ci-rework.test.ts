// From a failure the syncer reads to the fix that names it (trustmybot/tmb#864): a fold of the pull request
// records the failed check, task_start takes it as a cause, and failed_check_list and task_history lead back.
// The remote's answers are small ones in GitHub's shapes. No network.
import { expect, setDefaultTimeout, test } from "bun:test";
import { type FailedCheckList, OPERATIONS, taskStart } from "../../../src/engine/tools/handlers/index.ts";
import { taskHistory } from "../../../src/engine/tools/handlers/trail.ts";
import { type Ask, foldPullRequest } from "../../../src/syncer/index.ts";
import { context, FEATURE, PLANNER, REVIEWER, spec, store, useTaskProject } from "../../unit/engine/tools/handlers/tasks-fixtures.ts";
import { failedChecksAnswer, graphqlStandIn, pullRequestNode } from "../../unit/syncer/sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
useTaskProject();

const url = (number: number) => `https://github.com/trustmybot/tmb/pull/${number}`;
const escaped = () => OPERATIONS.failed_check_list.run(store, PLANNER, { escaped_review: true }) as FailedCheckList;
const reviewAt = (at: string, commitSha: string, verdict: string, of: { featureId: string } | { taskId: string }) =>
  store.backdated(at, () => store.appendReview(REVIEWER, { ...of, commitSha, verdict }));

/** The remote with one open pull request, whose head is `new` and whose earlier commit `old` failed `build`. */
const ask: Ask = async (request) => {
  if (typeof request.graphql?.variables.id === "string") {
    const checkRuns = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: "CR1", name: "build", conclusion: "FAILURE", completedAt: "2026-01-03T00:00:00Z", detailsUrl: url(2) }] };
    const suites = (nodes: unknown[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
    return failedChecksAnswer([
      { id: "C_old", oid: "old", status: null, checkSuites: suites([{ id: "S1", checkRuns }]) },
      { id: "C_new", oid: "new", status: null, checkSuites: suites([]) },
    ]);
  }
  if (request.graphql !== undefined) return graphqlStandIn({ P2: pullRequestNode({ checks: "SUCCESS" }) })(request);
  const pull = {
    node_id: "P2", number: 2, html_url: url(2), title: "CI", body: "", state: "open", merged_at: null, draft: false, user: { login: "octocat" }, labels: [], assignees: [],
    head: { sha: "new", ref: FEATURE, repo: { full_name: "trustmybot/tmb" } }, base: { sha: "base", ref: "main", repo: { full_name: "trustmybot/tmb" } },
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
  };
  return { sent: true, status: 200, headers: {}, body: JSON.stringify(request.path.includes("/pulls/2") ? pull : []) };
};

test("a synced failure starts a task linked to its exact reviewed head", async () => {
  const feature = store.findFeature(FEATURE)!;
  store.updateFeature(PLANNER, feature.id, { state: "pr_open", prUrl: url(2), prHeadCommit: "old" });
  const review = reviewAt("2026-01-01T00:00:00Z", "old", "pass", { featureId: feature.id });
  expect(await foldPullRequest(store, ".", { host: "github.com", owner: "trustmybot", name: "tmb" }, ask, 2)).toMatchObject({ ok: true });
  const pr = store.mirror.pullRequestAt(url(2))!;
  const [check] = store.listFailedChecks(pr.id);
  expect(check).toMatchObject({ name: "build", headCommit: "old", conclusion: "failure" });

  // It is listed before any task names it.
  expect(escaped()).toMatchObject({ total: 1, failedChecks: [{ id: check!.id, passedReviews: [{ id: review }], fixedBy: [] }] });
  const task = taskStart(store, PLANNER, spec({ feature: FEATURE, cause: "failed_check", cause_ref: check!.id }), context());
  const found = { total: 1, failedChecks: [{ id: check!.id, pullRequest: url(2), commit: "old", passedReviews: [{ id: review }], fixedBy: [{ task: task.id }] }] };
  expect(escaped()).toMatchObject(found);

  // Another commit's verdict, a later reason to reopen the fix and a later verdict on the commit change nothing.
  reviewAt("2026-01-01T12:00:00Z", "other", "fail", { featureId: feature.id });
  taskStart(store, PLANNER, { reopen: task.id, note: "Human feedback", cause: "human_feedback", cause_ref: pr.id }, context());
  reviewAt("2026-01-04T00:00:00Z", "old", "fail", { featureId: feature.id });
  // Nor does the branch's next pull request.
  store.updateFeature(PLANNER, feature.id, { prUrl: url(3), prHeadCommit: "newer" });
  expect(escaped()).toMatchObject(found);
  expect(taskHistory(store, PLANNER, { id: task.id }).failedChecks).toMatchObject({ startedToFix: [{ id: check!.id, pullRequest: url(2), commit: "old", name: "build", conclusion: "failure" }], mayHaveCaused: [] });

  // A fail that took the pass back before the check ended means the review caught it; a pass after the check does not undo that.
  reviewAt("2026-01-02T00:00:00Z", "old", "fail", { featureId: feature.id });
  expect(escaped().total).toBe(0);
  reviewAt("2026-01-05T00:00:00Z", "old", "pass", { featureId: feature.id });
  expect(escaped().total).toBe(0);
});

test("a task's own pull request leads its failure to that task, and to no other", () => {
  const owner = taskStart(store, PLANNER, spec(), context());
  const other = taskStart(store, PLANNER, spec(), context());
  store.updateTask(PLANNER, owner.id, { prUrl: url(4), prHeadCommit: "old" });
  const pr = store.mirror.pullRequestAt(url(4))!;
  reviewAt("2026-01-01T00:00:00Z", "old", "pass", { taskId: owner.id });
  store.recordFailedChecks({ kind: "tmb", source: "syncer" }, pr.id, [{ remoteId: "CR42", name: "build", headCommit: "old", conclusion: "failure", endedAt: "2026-01-02T00:00:00Z", url: url(4) }]);
  const check = store.listFailedChecks(pr.id)[0]!.id;
  taskStart(store, PLANNER, { reopen: owner.id, note: "CI failed", cause: "failed_check", cause_ref: check }, context());
  expect(escaped()).toMatchObject({ total: 1, failedChecks: [{ id: check, fixedBy: [{ task: owner.id }] }] });
  expect(taskHistory(store, PLANNER, { id: owner.id }).failedChecks).toMatchObject({ startedToFix: [{ id: check }], mayHaveCaused: [{ id: check }] });
  expect(taskHistory(store, PLANNER, { id: other.id })).not.toHaveProperty("failedChecks");
});
