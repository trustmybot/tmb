// The workflow scan's judgement: each row of the scan table in docs/flows/2_ONBOARD.md, from its
// evidence to its preset and the facts it cites, and the built preset each preset maps to.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  builtPresetOf,
  LONG_LIVED_DAYS,
  type MergedPullRequest,
  recommendWorkflow,
  SMALL_PULL_REQUEST_LINES,
  type WorkflowEvidence,
  WORKFLOW_PRESETS,
  type WorkflowPresetId,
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
    [10, "long-lived, many issues", withPulls([1, 2, 3, 4].map((n) => pull(n, { closesIssues: n <= 2 ? 4 : 0, days: n <= 2 ? LONG_LIVED_DAYS : 3 }))), "one-per-topic", /2 of the last 4 .* open 14 days or more/],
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

describe("the built preset and the review mode it stores", () => {
  test("one per topic stores agile, one per task stores truest", () => {
    expect(builtPresetOf("one-per-topic")).toEqual({ builtPreset: "one-per-topic", reviewMode: "agile" });
    expect(builtPresetOf("one-per-task")).toEqual({ builtPreset: "one-per-task", reviewMode: "truest" });
  });

  test("each preset not built maps to its nearest built one", () => {
    for (const preset of ["github-flow", "gitflow", "gitlab-flow", "release-branches", "forking"] as const) {
      expect(builtPresetOf(preset)).toEqual({ builtPreset: "one-per-topic", reviewMode: "agile" });
    }
    for (const preset of ["trunk-based", "stacked"] as const) {
      expect(builtPresetOf(preset)).toEqual({ builtPreset: "one-per-task", reviewMode: "truest" });
    }
  });

  test("only the two built presets are marked built", () => {
    expect(Object.values(WORKFLOW_PRESETS).filter((preset) => preset.built).map((preset) => preset.id)).toEqual(["one-per-topic", "one-per-task"]);
  });

  test("the recommendation names the preset, the built preset and the review mode", () => {
    const result = recommendWorkflow(evidence({ localBranches: ["develop", "main"] }));
    expect(result.preset.name).toBe("GitFlow");
    expect(result.builtPreset.name).toBe("One per topic");
    expect(result.reviewMode).toBe("agile");
    const stacked = recommendWorkflow(withPulls([pull(1), pull(2, { baseBranch: "branch-1" })]));
    expect(stacked.builtPreset.id).toBe("one-per-task");
    expect(stacked.reviewMode).toBe("truest");
  });
});
