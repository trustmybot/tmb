// The presets as data on six axes, which are built, and the workflow scan's judgement: each row of
// the scan table in docs/flows/2_ONBOARD.md, from its evidence to its preset and the facts it cites,
// and the built preset each preset maps to.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  BUILT_PRESET_IDS,
  LONG_LIVED_DAYS,
  type MergedPullRequest,
  nearestBuiltPreset,
  type PresetAxes,
  recommendWorkflow,
  SMALL_PULL_REQUEST_LINES,
  type WorkflowEvidence,
  WORKFLOW_PRESETS,
  type WorkflowPresetId,
  unbuiltAxes,
} from "../../../../src/engine/workspace/workflow-presets.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

function evidence(overrides: Partial<WorkflowEvidence> = {}): WorkflowEvidence {
  return {
    hasHistory: true,
    baseBranch: "main",
    localBranches: ["main"],
    remoteBranches: ["origin/main"],
    remotes: ["origin"],
    tags: [],
    tagCount: 0,
    environmentBranches: [],
    github: null,
    unread: [],
    ...overrides,
  };
}

const DAY = 24 * 3_600_000;
const START = Date.parse("2026-01-01T00:00:00Z");

function pull(number: number, over: Partial<MergedPullRequest> & { days?: number } = {}): MergedPullRequest {
  const { days = 1, ...rest } = over;
  return {
    number,
    baseBranch: "main",
    headBranch: `branch-${number}`,
    createdAt: new Date(START + number * DAY).toISOString(),
    mergedAt: new Date(START + number * DAY + days * DAY).toISOString(),
    additions: 1000,
    deletions: 0,
    closesIssues: 0,
    ...rest,
  };
}

function withPulls(pulls: MergedPullRequest[], isFork = false): WorkflowEvidence {
  return evidence({ github: { repo: "acme/app", isFork, mergedPullRequests: pulls } });
}

describe("recommendWorkflow: one test per row of the scan table, in its order", () => {
  const rows: [number, string, WorkflowEvidence, WorkflowPresetId, RegExp][] = [
    [1, "no history", evidence({ hasHistory: false, baseBranch: null, localBranches: [], remoteBranches: [], remotes: [] }), "github-flow", /no commit, branch or remote/],
    [2, "develop beside main", evidence({ localBranches: ["develop", "main"] }), "gitflow", /`develop` and `main` both exist/],
    [3, "release/* and hotfix/*", evidence({ localBranches: ["main", "release/next", "hotfix/crash"] }), "gitflow", /hotfix branches: `hotfix\/crash`/],
    [4, "release/x.y, no develop", evidence({ localBranches: ["main"], remoteBranches: ["origin/main", "origin/release/2.3"] }), "release-branches", /`release\/2.3`/],
    [5, "environment branches main is merged into", evidence({ environmentBranches: [{ branch: "production", mergesFromBase: 3, atBaseCommit: false }] }), "gitlab-flow", /`production` holds 3 merge\(s\) of `main`/],
    [6, "an upstream remote", evidence({ remotes: ["origin", "upstream"] }), "forking", /an `upstream` remote/],
    [7, "stacked pull requests", withPulls([pull(1), pull(2, { baseBranch: "branch-1" })]), "stacked", /#2 merged into `branch-1`, the branch of #1/],
    [8, "small, quick pull requests", withPulls([1, 2, 3, 4, 5].map((n) => pull(n, { additions: SMALL_PULL_REQUEST_LINES, days: 1 }))), "trunk-based", /5 of the last 5 merged pull requests into `main` changed at most/],
    [9, "one pull request per issue", withPulls([1, 2, 3].map((n) => pull(n, { closesIssues: 1, days: 5 }))), "github-flow", /3 of the last 3 .* each closed one issue/],
    [10, "long-lived, many issues", withPulls([1, 2, 3, 4].map((n) => pull(n, { closesIssues: n <= 2 ? 4 : 0, days: n <= 2 ? LONG_LIVED_DAYS : 3 }))), "feature-branch", /2 of the last 4 .* open 14 days or more/],
  ];

  for (const [row, label, facts, preset, cited] of rows) {
    test(`row ${row}, ${label}: ${preset}`, () => {
      const result = recommendWorkflow(facts);
      expect(result.preset.id).toBe(preset);
      expect(result.matched[0]!.row).toBe(row);
      expect(result.matched[0]!.preset).toBe(preset);
      expect(result.matched[0]!.facts.join("\n")).toMatch(cited);
      expect(result.fallback).toBeNull();
    });
  }

  test("a GitHub fork matches the forking row with the repo named", () => {
    const result = recommendWorkflow(withPulls([], true));
    expect(result.preset.id).toBe("forking");
    expect(result.matched[0]!.facts).toEqual(["acme/app is a fork on GitHub"]);
  });

  test("the first matching row names the preset; every matching row is listed in order", () => {
    const result = recommendWorkflow(evidence({ localBranches: ["develop", "main", "release/1.0", "hotfix/x"], remotes: ["origin", "upstream"] }));
    expect(result.preset.id).toBe("gitflow");
    expect(result.matched.map((match) => match.row)).toEqual([2, 3, 6]);
  });

  test("release/x.y beside develop is not the release-branches row", () => {
    const result = recommendWorkflow(evidence({ localBranches: ["dev", "main", "release/2.3"] }));
    expect(result.matched.map((match) => match.row)).toEqual([2]);
  });

  test("an environment branch main never reached matches nothing", () => {
    const result = recommendWorkflow(evidence({ environmentBranches: [{ branch: "production", mergesFromBase: 0, atBaseCommit: false }] }));
    expect(result.matched).toEqual([]);
  });

  test("fewer merged pull requests than the minimum show no pattern", () => {
    const result = recommendWorkflow(withPulls([1, 2].map((n) => pull(n, { additions: 1, days: 0.5 }))));
    expect(result.matched).toEqual([]);
  });

  test("a pull request open just over two days is not quick", () => {
    const result = recommendWorkflow(withPulls([1, 2, 3].map((n) => pull(n, { additions: 1, days: 2.01 }))));
    expect(result.matched.map((match) => match.preset)).not.toContain("trunk-based");
  });

  test("with no row matching, the preset is the one from the project alone and says why", () => {
    const result = recommendWorkflow(evidence());
    expect(result.matched).toEqual([]);
    expect(result.preset.id).toBe("github-flow");
    expect(result.fallback).toMatch(/no row of the scan table matched/);
  });

  test("the same evidence gives the same answer", () => {
    const facts = evidence({ localBranches: ["develop", "main"] });
    expect(recommendWorkflow(facts)).toEqual(recommendWorkflow(structuredClone(facts)));
  });
});

describe("the presets' axes", () => {
  // The preset table of docs/flows/3_WORKFLOW.md ("Branching strategies"), row by row.
  const TABLE: Record<WorkflowPresetId, PresetAxes> = {
    "feature-branch": { baseBranches: "one", branchHolds: "topic", pullRequestOpens: "unit-done", releaseBranches: "none", mergeStyle: "squash", baseSync: "merge" },
    "github-flow": { baseBranches: "one", branchHolds: "task", pullRequestOpens: "unit-done", releaseBranches: "none", mergeStyle: "merge", baseSync: "rebase" },
    "trunk-based": { baseBranches: "one", branchHolds: "task", pullRequestOpens: "unit-done", releaseBranches: "none", mergeStyle: "squash", baseSync: "rebase" },
    gitflow: { baseBranches: "develop-and-main", branchHolds: "topic", pullRequestOpens: "unit-done", releaseBranches: "release-and-hotfix", mergeStyle: "merge", baseSync: "merge" },
    "gitlab-flow": { baseBranches: "environments", branchHolds: "issue", pullRequestOpens: "unit-done", releaseBranches: "promotion", mergeStyle: "merge", baseSync: "merge" },
    "release-branches": { baseBranches: "one", branchHolds: "issue", pullRequestOpens: "unit-done", releaseBranches: "versioned", mergeStyle: "squash", baseSync: "rebase" },
    forking: { baseBranches: "upstream", branchHolds: "issue", pullRequestOpens: "unit-done", releaseBranches: "none", mergeStyle: "merge", baseSync: "merge" },
    stacked: { baseBranches: "one", branchHolds: "task", pullRequestOpens: "stacked", releaseBranches: "none", mergeStyle: "rebase", baseSync: "rebase" },
  };

  test("each preset carries the six axes of the table in 3_WORKFLOW.md, in the table's order", () => {
    expect(Object.keys(WORKFLOW_PRESETS)).toEqual(Object.keys(TABLE));
    for (const [id, axes] of Object.entries(TABLE)) expect(WORKFLOW_PRESETS[id as WorkflowPresetId]).toMatchObject({ id, ...axes });
  });

  test("feature-branch, github-flow and trunk-based are built, the rest are not", () => {
    expect(Object.values(WORKFLOW_PRESETS).filter((preset) => preset.built).map((preset) => preset.id)).toEqual(["feature-branch", "github-flow", "trunk-based"]);
    expect(BUILT_PRESET_IDS).toEqual(["feature-branch", "github-flow", "trunk-based"]);
  });

  test("built follows the axis values, not the preset: a value not built on any axis makes a preset not built", () => {
    const githubFlow = TABLE["github-flow"];
    expect(unbuiltAxes(githubFlow)).toEqual([]);
    expect(unbuiltAxes({ ...githubFlow, baseBranches: "develop-and-main" })).toEqual([]);
    expect(unbuiltAxes({ ...githubFlow, branchHolds: "issue" })).toEqual([]);
    expect(unbuiltAxes({ ...githubFlow, baseBranches: "upstream" })).toEqual(["baseBranches"]);
    expect(unbuiltAxes({ ...githubFlow, pullRequestOpens: "draft" })).toEqual(["pullRequestOpens"]);
    expect(unbuiltAxes({ ...githubFlow, releaseBranches: "promotion", baseBranches: "environments" })).toEqual(["baseBranches", "releaseBranches"]);
    for (const preset of Object.values(WORKFLOW_PRESETS)) expect(preset.built).toBe(unbuiltAxes(preset).length === 0);
  });

  test("each preset not built names the axis tmb does not build", () => {
    expect(unbuiltAxes(WORKFLOW_PRESETS.gitflow)).toEqual(["releaseBranches"]);
    expect(unbuiltAxes(WORKFLOW_PRESETS["gitlab-flow"])).toEqual(["baseBranches", "releaseBranches"]);
    expect(unbuiltAxes(WORKFLOW_PRESETS["release-branches"])).toEqual(["releaseBranches"]);
    expect(unbuiltAxes(WORKFLOW_PRESETS.forking)).toEqual(["baseBranches"]);
    expect(unbuiltAxes(WORKFLOW_PRESETS.stacked)).toEqual(["pullRequestOpens"]);
  });
});

describe("the built preset that stands in", () => {
  test("a built preset stands for itself", () => {
    for (const id of BUILT_PRESET_IDS) expect(nearestBuiltPreset(id)).toBe(id);
  });

  test("GitFlow, GitLab Flow, release branches and forking store feature-branch; stacked stores github-flow", () => {
    for (const preset of ["gitflow", "gitlab-flow", "release-branches", "forking"] as const) expect(nearestBuiltPreset(preset)).toBe("feature-branch");
    expect(nearestBuiltPreset("stacked")).toBe("github-flow");
  });

  test("the recommendation names the preset, the built preset, the branching strategy it stores and the axis that differs", () => {
    const result = recommendWorkflow(evidence({ localBranches: ["develop", "main"] }));
    expect(result.preset.name).toBe("GitFlow");
    expect(result.builtPreset.name).toBe("Feature branch");
    expect(result.branchingStrategy).toBe("feature-branch");
    expect(result.unbuiltAxes).toEqual(["releaseBranches"]);
    const stacked = recommendWorkflow(withPulls([pull(1), pull(2, { baseBranch: "branch-1" })]));
    expect(stacked.builtPreset.id).toBe("github-flow");
    expect(stacked.branchingStrategy).toBe("github-flow");
    expect(stacked.unbuiltAxes).toEqual(["pullRequestOpens"]);
  });

  test("a recommended built preset stores itself and differs on no axis", () => {
    const result = recommendWorkflow(evidence({ hasHistory: false, baseBranch: null, localBranches: [], remoteBranches: [], remotes: [] }));
    expect(result.preset.id).toBe("github-flow");
    expect(result.branchingStrategy).toBe("github-flow");
    expect(result.unbuiltAxes).toEqual([]);
  });
});
