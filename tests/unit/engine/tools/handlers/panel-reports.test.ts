// A panel reviewer's report never settles a feature branch: with reports alone no reader of coverage finds the tip
// covered, passed or failed, and a report recorded after a pass or a fail leaves that verdict standing.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Actor, integrationOrder, PANEL_REPORT } from "../../../../../src/engine/record/index.ts";
import { memoisedTipOf, OPEN_WORK_MAX, openWork, pendingExceptions } from "../../../../../src/engine/session/index.ts";
import { coveredCommits, featureBrief } from "../../../../../src/engine/tools/handlers/index.ts";
import { refreshLocalMerges } from "../../../../../src/engine/tools/handlers/pull-request-state.ts";
import { coveredThisRound } from "../../../../../src/engine/tools/handlers/review-coverage.ts";
import { context, FEATURE, featureWithWork, HUMAN, PLANNER, project, REVIEWER, store, useFeatureProject } from "./feature-branch-fixtures.ts";

setDefaultTimeout(30_000);

useFeatureProject();

const SYNCER: Actor = { kind: "tmb", source: "syncer" };

function report(featureId: string, commitSha: string, host: string): void {
  const by: Actor = { kind: "agent", role: "reviewer", host };
  store.appendReview(by, { featureId, commitSha, verdict: PANEL_REPORT, findings: [{ text: "It drops a row.", blocking: true }], runId: store.appendRun(by, { role: "reviewer", featureId }) });
}

/** What each reader of coverage says of the branch's tip. */
function readersAt(featureId: string, tip: string) {
  const brief = featureBrief(store, PLANNER, { feature: FEATURE }, context());
  const pullRequest = store.mirror.createMirrored(SYNCER, "pull_request", { url: "https://github.com/o/r/pull/1", repo_id: store.mirror.repoId(SYNCER, "."), state: "merged", remote: "github.com/o/r", remote_id: "P1", head_commit: tip });
  const read = {
    brief: { covered: brief.covered, coveredBy: brief.coveredBy, verdicts: brief.reviews.map((review) => review.verdict) },
    pushGate: coveredCommits(store).includes(tip),
    round: coveredThisRound(store, featureId),
    openWork: /tip \w{12} (not yet reviewed|passed review|failed review)/.exec(openWork(store, OPEN_WORK_MAX, memoisedTipOf(store, () => tip)))?.[1],
    attention: pendingExceptions(store, memoisedTipOf(store, () => tip)).filter((entry) => entry.workId === featureId).map((entry) => entry.cause),
    order: integrationOrder(store, () => tip)[0]!.entries[0]!.reasons,
    skippedGate: store.ungatedMergedPullRequests().some((merged) => merged.id === pullRequest),
  };
  // An approved branch stays so only while its tip is covered.
  store.updateFeature(HUMAN, featureId, { state: "approved" });
  refreshLocalMerges(store, HUMAN, project);
  return { ...read, approvalHolds: store.getFeature(featureId)!.state === "approved" };
}

const UNCOVERED = { pushGate: false, round: false, attention: [], skippedGate: true, approvalHolds: false };

describe("the readers of coverage, at a tip with panel reports", () => {
  test("find it neither covered, passed nor failed with reports alone", async () => {
    const { featureId, tip } = await featureWithWork();
    report(featureId, tip, "claude-code");
    report(featureId, tip, "codex");
    expect(readersAt(featureId, tip)).toEqual({ ...UNCOVERED, brief: { covered: false, coveredBy: null, verdicts: [] }, openWork: "not yet reviewed", order: ["not reviewed at its tip"] });
  });

  test("find a pass still covers it when a report comes after", async () => {
    const { featureId, tip } = await featureWithWork();
    store.appendReview(REVIEWER, { featureId, commitSha: tip, verdict: "pass" });
    report(featureId, tip, "codex");
    expect(readersAt(featureId, tip)).toEqual({ brief: { covered: true, coveredBy: "review", verdicts: ["pass"] }, pushGate: true, round: true, openWork: "passed review", attention: [], order: [], skippedGate: false, approvalHolds: true });
  });

  test("find a fail still a fail when a report comes after", async () => {
    const { featureId, tip } = await featureWithWork();
    store.appendReview(REVIEWER, { featureId, commitSha: tip, verdict: "fail", findings: [{ text: "Broken.", blocking: true }] });
    report(featureId, tip, "codex");
    expect(readersAt(featureId, tip)).toEqual({ ...UNCOVERED, brief: { covered: false, coveredBy: null, verdicts: ["fail"] }, openWork: "failed review", attention: ["review_failed"], order: ["review failed"] });
  });
});
