// feature_list with order: the open feature branches' integration order per repo and base branch, judged at
// each branch's tip in git, read only (IP-14, IP-15).
import { spawnSync } from "node:child_process";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { IntegrationGroup } from "../../../../../src/engine/record/index.ts";
import { OPERATIONS, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { git } from "../../../../lib/git.ts";
import { FEATURE, HUMAN, PLANNER, context, issueId, project, refusal, spec, store, useTaskProject } from "./tasks-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTaskProject();

const featureList = (input: Record<string, unknown>) => OPERATIONS.feature_list.run(store, PLANNER, input, context());
const order = () => featureList({ order: true }) as IntegrationGroup[];
const tipOf = (name: string) => spawnSync("git", ["rev-parse", name], { cwd: project, encoding: "utf8" }).stdout.trim();
const newestEvent = () => store.newestEventId();

describe("feature_list with order", () => {
  test("judges each branch at its tip in git: a pass there makes it the next candidate", () => {
    expect(order()).toEqual([{ repo: null, baseBranch: "main", entries: [{ feature: FEATURE, position: 1, ready: false, reasons: ["not reviewed at its tip"] }], nextCandidate: null }]);
    store.appendReview(HUMAN, { featureId: store.findFeature(FEATURE)!.id, commitSha: tipOf(FEATURE), verdict: "pass" });
    expect(order()[0]).toMatchObject({ entries: [{ feature: FEATURE, ready: true, reasons: [] }], nextCandidate: FEATURE });
  });

  test("a branch git no longer has is not ready, and others keep their place", () => {
    const feature = store.findFeature(FEATURE)!;
    store.createFeature(HUMAN, { name: "feat/gone", baseBranch: "main", baseCommit: feature.baseCommit, repo: null });
    store.appendReview(HUMAN, { featureId: feature.id, commitSha: tipOf(FEATURE), verdict: "pass" });
    expect(order()[0]!.entries).toEqual([
      { feature: FEATURE, position: 1, ready: true, reasons: [] },
      { feature: "feat/gone", position: 2, ready: false, reasons: ["its tip cannot be read"] },
    ]);
  });

  test("a reviewed tip that no longer holds the base's head is held back until it does", () => {
    store.appendReview(HUMAN, { featureId: store.findFeature(FEATURE)!.id, commitSha: tipOf(FEATURE), verdict: "pass" });
    writeFileSync(path.join(project, "later.txt"), "later\n");
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "base moves");
    expect(order()[0]).toMatchObject({ entries: [{ feature: FEATURE, ready: false, reasons: ["base moved since the review: merge it into the branch"] }], nextCandidate: null });
  });

  test("a base branch git cannot read says so", () => {
    store.appendReview(HUMAN, { featureId: store.findFeature(FEATURE)!.id, commitSha: tipOf(FEATURE), verdict: "pass" });
    git(project, "branch", "-m", "main", "trunk");
    expect(order()[0]!.entries[0]).toMatchObject({ ready: false, reasons: ["its base could not be read"] });
  });

  test("an unverified prerequisite holds back the merge only: task_start on the blocked issue still starts", () => {
    const upstream = store.createIssue(HUMAN, { title: "Upstream, no branch" });
    store.linkIssues(issueId, "blocked_by", upstream, HUMAN, "validation");
    const started = taskStart(store, PLANNER, spec(), context());
    expect(store.getTask(started.id)!.state).toBe("in_progress");
    expect(order()[0]!.entries[0]!.reasons).toContain(`unverified prerequisite: issue ${issueId} blocked by ${upstream} for validation (open, and no open branch here serves it)`);
  });

  test("writes nothing, not even a pull request refresh, and leaves the plain list as it was", () => {
    store.updateFeature(HUMAN, store.findFeature(FEATURE)!.id, { state: "pr_open" });
    const before = newestEvent();
    expect(order()[0]!.entries.map((entry) => entry.feature)).toEqual([FEATURE]);
    expect(newestEvent()).toBe(before);
    expect(featureList({})).toMatchObject([{ name: FEATURE, state: "pr_open" }]);
    expect(refusal(() => featureList({ order: "yes" })).code).toBe("invalid_input");
  });
});
