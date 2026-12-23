// The planner's session start and `feature_list` with order read each feature branch's tip through the same
// git readers, so they agree when the branch is gone, when it moved past its review and when its base moved:
// the last recorded task commit never stands in as current coverage.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { OPERATIONS } from "../../../../src/engine/index.ts";
import type { IntegrationGroup } from "../../../../src/engine/record/index.ts";
import { git } from "../../../lib/git.ts";
import { context, HUMAN, onboarded, setUpEachTest, withStore } from "./session-start-fixtures.ts";

setDefaultTimeout(30_000);
let project: string;
setUpEachTest({
  get project() {
    return project;
  },
  set project(value) {
    project = value;
  },
});

const FEATURE = "feat/tips";

/** A git project with one feature branch whose done task's commit, its tip, a pass covers; gives that commit. */
function reviewedFeature(): string {
  git(project, "init", "-q", "-b", "main");
  writeFileSync(path.join(project, ".gitignore"), ".tmb/\n");
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "first");
  let tip = "";
  withStore((store) => {
    onboarded(store);
    OPERATIONS.feature_start.run(store, HUMAN, { name: FEATURE }, { projectDir: project });
    const feature = store.findFeature(FEATURE)!;
    tip = git(project, "rev-parse", FEATURE);
    const issueId = store.createIssue(HUMAN, { title: "Tips" });
    store.appendTask(HUMAN, { issueId, title: "work", state: "done", featureId: feature.id, commitSha: tip });
    store.appendReview(HUMAN, { featureId: feature.id, commitSha: tip, verdict: "pass" });
  });
  return tip;
}

function orderReasons(): string[] {
  let reasons: string[] = [];
  withStore((store) => {
    const [group] = OPERATIONS.feature_list.run(store, HUMAN, { order: true }, { projectDir: project }) as IntegrationGroup[];
    reasons = group!.entries[0]!.reasons;
  });
  return reasons;
}

const featureLine = (told: string) => told.split("\n").find((line) => line.startsWith(`- ${FEATURE} `))!;

describe("the session start and feature order agree on each tip", () => {
  test("a branch git no longer has: the start labels the last task commit's pass historical and raises no stale review", () => {
    const tip = reviewedFeature();
    git(project, "branch", "-D", FEATURE);
    const told = context();
    expect(featureLine(told)).toContain(`tip unread; its last recorded task commit ${tip.slice(0, 12)} passed review (historical, not current coverage);`);
    expect(told).not.toContain("review_stale");
    expect(orderReasons()).toEqual(["its tip cannot be read"]);
  });

  test("a branch moved past its review: both read the new tip as not covered", () => {
    reviewedFeature();
    const moved = git(project, "commit-tree", `${FEATURE}^{tree}`, "-p", FEATURE, "-m", "moved");
    git(project, "update-ref", `refs/heads/${FEATURE}`, moved);
    const told = context();
    expect(featureLine(told)).toContain(`tip ${moved.slice(0, 12)} not yet reviewed;`);
    expect(told).toContain(`feat/tips: review_stale (a passing review no longer covers the moved tip) at ${moved.slice(0, 12)}`);
    expect(orderReasons()).toEqual(["stale: review on an older commit"]);
  });

  test("a base that moved since the review: both say so", () => {
    const tip = reviewedFeature();
    writeFileSync(path.join(project, "later.txt"), "later\n");
    git(project, "add", "later.txt");
    git(project, "commit", "-q", "-m", "base moves");
    expect(featureLine(context())).toContain(`tip ${tip.slice(0, 12)} passed review, base moved since the review: merge it into the branch;`);
    expect(orderReasons()).toEqual(["base moved since the review: merge it into the branch"]);
  });
});
