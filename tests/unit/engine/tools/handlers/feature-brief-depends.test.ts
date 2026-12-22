// feature_brief lists the open feature branches a branch waits on, derived from its issues' blocked_by
// links on each read and never stored, each with its source issues and stage (IP-13).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { OPERATIONS, issueUpdate } from "../../../../../src/engine/tools/handlers/index.ts";
import type { FeatureBrief } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { FEATURE, HUMAN, PLANNER, context, issueId, project, store, useTaskProject } from "./tasks-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTaskProject();

const featureBrief = async (): Promise<FeatureBrief> => (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, context())) as FeatureBrief;

/** Serves the fixture's issue on FEATURE and `upstream` on a second open branch of the same repo and base. */
function twoBranches(upstream: string, base?: string): void {
  const feature = store.findFeature(FEATURE)!;
  store.appendTask(HUMAN, { issueId, title: "downstream", state: "in_progress", featureId: feature.id });
  const other = store.createFeature(HUMAN, { name: "feat/upstream", baseBranch: base ?? feature.baseBranch, baseCommit: feature.baseCommit, repo: feature.repo });
  store.appendTask(HUMAN, { issueId: upstream, title: "upstream", state: "in_progress", featureId: other });
}

describe("feature_brief's dependsOn", () => {
  test("names the branch waited on with both issue ids and the stage, and an unset stage as uncertain", async () => {
    const upstream = store.createIssue(HUMAN, { title: "Upstream" });
    twoBranches(upstream);
    await issueUpdate(store, HUMAN, { id: issueId, link: [{ kind: "blocked_by", target: upstream, stage: "integration" }] }, { projectDir: project });
    expect((await featureBrief()).dependsOn).toEqual([{ feature: "feat/upstream", issueId, blockedById: upstream, stage: "integration" }]);

    await issueUpdate(store, HUMAN, { id: issueId, unlink: [{ kind: "blocked_by", target: upstream }] }, { projectDir: project });
    await issueUpdate(store, HUMAN, { id: issueId, link: [{ kind: "blocked_by", target: upstream }] }, { projectDir: project });
    expect((await featureBrief()).dependsOn).toEqual([{ feature: "feat/upstream", issueId, blockedById: upstream, stage: "uncertain" }]);
  });

  test("is empty when the branch waited on is cut from another base", async () => {
    const upstream = store.createIssue(HUMAN, { title: "Upstream" });
    twoBranches(upstream, "release");
    store.linkIssues(issueId, "blocked_by", upstream, HUMAN, "validation");
    expect((await featureBrief()).dependsOn).toEqual([]);
  });
});
