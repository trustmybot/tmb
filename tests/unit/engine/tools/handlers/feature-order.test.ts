// feature_list with order: the open feature branches' integration order per repo and base branch, judged at
// each branch's tip in git, read only (IP-14, IP-15).
import { spawnSync } from "node:child_process";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { IntegrationGroup } from "../../../../../src/engine/record/index.ts";
import { OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { FEATURE, HUMAN, PLANNER, context, project, refusal, store, useTaskProject } from "./tasks-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTaskProject();

const featureList = (input: Record<string, unknown>) => OPERATIONS.feature_list.run(store, PLANNER, input, context());
const order = () => featureList({ order: true }) as IntegrationGroup[];
const tipOf = (name: string) => spawnSync("git", ["rev-parse", name], { cwd: project, encoding: "utf8" }).stdout.trim();
const newestEvent = () => store.newestEventId();

describe("feature_list with order", () => {
  test("judges each branch at its tip in git: a pass there makes it the next safe one", () => {
    expect(order()).toEqual([{ repo: null, baseBranch: "main", entries: [{ feature: FEATURE, position: 1, ready: false, reasons: ["not reviewed at its tip"] }], nextSafe: null }]);
    store.appendReview(HUMAN, { featureId: store.findFeature(FEATURE)!.id, commitSha: tipOf(FEATURE), verdict: "pass" });
    expect(order()[0]).toMatchObject({ entries: [{ feature: FEATURE, ready: true, reasons: [] }], nextSafe: FEATURE });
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

  test("writes nothing, not even a pull request refresh, and leaves the plain list as it was", () => {
    store.updateFeature(HUMAN, store.findFeature(FEATURE)!.id, { state: "pr_open" });
    const before = newestEvent();
    expect(order()[0]!.entries.map((entry) => entry.feature)).toEqual([FEATURE]);
    expect(newestEvent()).toBe(before);
    expect(featureList({})).toMatchObject([{ name: FEATURE, state: "pr_open" }]);
    expect(refusal(() => featureList({ order: "yes" })).code).toBe("invalid_input");
  });
});
