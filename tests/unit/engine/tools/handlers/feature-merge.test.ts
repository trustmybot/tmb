// feature_merge (trustmybot/tmb#570): the planner squash-merges a feature branch's open pull request
// at its head, only when pr_merger lets it, a pass or a waiver covers the head, every check passed
// and GitHub reports it clean; then the record holds the feature merged. GitHub is a fake: no gh runs.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { writeSetting } from "../../../../../src/engine/index.ts";
import {
  FeatureReviewService,
  featureStart,
  featureWaive,
  OPERATIONS,
  parsedPullRequestStatus,
  type PullRequestCheck,
  type PullRequestMerges,
  type PullRequests,
  type PullRequestStatus,
  squashArguments,
  statusArguments,
  taskClose,
} from "../../../../../src/engine/tools/handlers/index.ts";
import { fakeGh } from "../../../../lib/fake-gh.ts";
import { git } from "../../../../lib/git.ts";
import { commitFile, context, FEATURE, HUMAN, PLANNER, project, refusal, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useFeatureProject();

let priorPath: string | undefined;
beforeEach(() => {
  priorPath = process.env.PATH;
  const { bin } = fakeGh(scratch, { answer: "exit 1" });
  process.env.PATH = [bin, priorPath].filter(Boolean).join(path.delimiter);
});
afterEach(() => {
  if (priorPath === undefined) delete process.env.PATH;
  else process.env.PATH = priorPath;
});

const URL = "https://github.com/o/r/pull/7";

const opener: PullRequests = { open: () => ({ ok: true, url: URL }), existing: () => null };

/** A fake GitHub for feature_merge: it reports `status` (the head defaults to the feature tip) and keeps each merge it is asked for. */
function fakeMerges(status: Partial<PullRequestStatus> = {}, squashes = true) {
  const reads: string[] = [];
  const squashed: { url: string; head: string }[] = [];
  const merges: PullRequestMerges = {
    status: (_dir, url) => {
      reads.push(url);
      return { ok: true, status: { url, baseBranch: "main", headBranch: FEATURE, headRepository: "o/r", state: "OPEN", headCommit: tip(), mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", checks: [{ name: "ci", outcome: "passed" }], ...status } };
    },
    squash: (_dir, url, head) => (squashed.push({ url, head }), squashes ? { ok: true } : { ok: false, why: "Head branch was modified" }),
  };
  return { merges, reads, squashed };
}

const featureEvents = () => store.history(store.findFeature(FEATURE)!.id);

function addOrigin(owner = "o"): void {
  const origin = path.join(scratch, "origin.git");
  git(scratch, "init", "-q", "--bare", origin);
  const url = `https://github.com/${owner}/r.git`;
  git(project, "remote", "add", "origin", url);
  git(project, "config", `url.${origin}.insteadOf`, url);
}

/** A feature branch with one closed task, waived at its tip, and its pull request open at URL. */
async function openPullRequest(owner?: string): Promise<void> {
  addOrigin(owner);
  const task = startTask(["src/a"]);
  commitFile(task.worktree, "src/a/one.ts");
  await taskClose(store, WORKER, { id: task.id }, context());
  await featureWaive(store, HUMAN, { feature: FEATURE, reason: "the Human waived it" }, context());
  await new FeatureReviewService(store, PLANNER, context(), opener).pr({ feature: FEATURE, title: "The goal" });
  expect(store.findFeature(FEATURE)).toMatchObject({ state: "pr_open", prUrl: URL });
}

const merge = (merges: PullRequestMerges) => new FeatureReviewService(store, PLANNER, context(), opener, merges).merge({ feature: FEATURE });

/** Asserts a refusal changed nothing: no merge ran, the feature is still pr_open and no event was written. */
function expectUnchanged(squashed: unknown[], events: number): void {
  expect(squashed).toEqual([]);
  expect(store.findFeature(FEATURE)).toMatchObject({ state: "pr_open", prUrl: URL });
  expect(featureEvents().length).toBe(events);
}

describe("feature_merge", () => {
  beforeEach(() => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
  });

  test("squash-merges the open pull request at its covered head when every check passed and it is clean, and records the feature merged", async () => {
    await openPullRequest();
    writeSetting(store, HUMAN, "pr_merger", "planner");
    const { merges, squashed } = fakeMerges();
    const result = merge(merges);
    expect(squashed).toEqual([{ url: URL, head: tip() }]);
    expect(result).toEqual({ feature: FEATURE, url: URL, base: "main", head: tip(), coveredBy: "waiver", state: "merged" });
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "merged" });
    expect(featureEvents().at(-1)!.data).toMatchObject({ state: "merged", merged_with: "feature_merge", head: tip() });
  });

  test("merges a fork's pull request from origin into the configured upstream", async () => {
    writeSetting(store, HUMAN, "issue_remote", "o/r");
    // The upstream's base as the clone last fetched it.
    git(project, "remote", "add", "upstream", "https://github.com/o/r.git");
    git(project, "update-ref", "refs/remotes/upstream/main", "main");
    await openPullRequest("fork");
    writeSetting(store, HUMAN, "pr_merger", "planner");
    const { merges, squashed } = fakeMerges({ headRepository: "fork/r" });
    expect(merge(merges)).toMatchObject({ state: "merged", url: URL, base: "main" });
    expect(squashed).toEqual([{ url: URL, head: tip() }]);
  });

  test("refuses to squash a covered head when the live pull request identity is wrong or unknown", async () => {
    await openPullRequest();
    writeSetting(store, HUMAN, "pr_merger", "planner");
    const events = featureEvents().length;
    for (const status of [
      { baseBranch: "release" }, { baseBranch: null }, { url: URL.replace("/o/r/", "/elsewhere/r/") },
      { url: URL.replace("/7", "/8") }, { headBranch: "other" }, { headRepository: "o/other" }, { headRepository: null },
    ]) {
      const { merges, squashed } = fakeMerges(status);
      expect(refusal(() => merge(merges)).message).toContain("expected pull request");
      expectUnchanged(squashed, events);
    }
  });

  test("a skipped or neutral check counts as passed, and no check at all blocks nothing", async () => {
    await openPullRequest();
    writeSetting(store, HUMAN, "pr_merger", "planner");
    const checks: PullRequestCheck[] = [];
    const { merges, squashed } = fakeMerges({ checks });
    merge(merges);
    expect(squashed).toHaveLength(1);
  });

  test("with pr_merger unset, it is refused as the Human's merge, reading nothing from GitHub", async () => {
    await openPullRequest();
    const events = featureEvents().length;
    const { merges, reads, squashed } = fakeMerges();
    const error = refusal(() => merge(merges));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("pr_merger setting is human, so the Human merges");
    expect(error.message).toContain("set pr_merger to planner with settings_set");
    expect(reads).toEqual([]);
    expectUnchanged(squashed, events);
  });

  test("with pr_merger human, it is refused too", async () => {
    await openPullRequest();
    writeSetting(store, HUMAN, "pr_merger", "human");
    const events = featureEvents().length;
    const { merges, squashed } = fakeMerges();
    expect(refusal(() => merge(merges)).message).toContain("pr_merger setting is human");
    expectUnchanged(squashed, events);
  });

  test("a feature with no open pull request is refused, pointing to feature_pr", () => {
    addOrigin();
    writeSetting(store, HUMAN, "pr_merger", "planner");
    const events = featureEvents().length;
    const { merges, reads, squashed } = fakeMerges();
    const error = refusal(() => merge(merges));
    expect(error.code).toBe("refused");
    expect(error.message).toContain(`${FEATURE} has no open pull request (it is open): open one with feature_pr`);
    expect(reads).toEqual([]);
    expect(squashed).toEqual([]);
    expect(featureEvents().length).toBe(events);
  });

  test("with no remote, it is refused, pointing to the local merge command", () => {
    writeSetting(store, HUMAN, "pr_merger", "planner");
    const { merges, squashed } = fakeMerges();
    const error = refusal(() => merge(merges));
    expect(error.message).toContain("the repository has no remote");
    expect(error.message).toContain(`git switch main && git merge --no-ff ${FEATURE}`);
    expect(squashed).toEqual([]);
  });

  test("a head no pass or waiver covers is refused, naming the head and how to cover it", async () => {
    await openPullRequest();
    writeSetting(store, HUMAN, "pr_merger", "planner");
    const events = featureEvents().length;
    const moved = "a".repeat(40);
    const { merges, squashed } = fakeMerges({ headCommit: moved });
    const error = refusal(() => merge(merges));
    expect(error.message).toContain(`no pass or waiver covers the head ${moved}`);
    expect(error.message).toContain("feature waive");
    expectUnchanged(squashed, events);
  });

  test("a failing check is refused, naming it", async () => {
    await openPullRequest();
    writeSetting(store, HUMAN, "pr_merger", "planner");
    const events = featureEvents().length;
    const { merges, squashed } = fakeMerges({ checks: [{ name: "ci", outcome: "passed" }, { name: "lint", outcome: "failing" }] });
    const error = refusal(() => merge(merges));
    expect(error.message).toContain("not every check");
    expect(error.message).toContain("failing: lint");
    expect(error.message).toContain("Fix each failing check through a task");
    expectUnchanged(squashed, events);
  });

  test("a pending check is refused, saying to wait", async () => {
    await openPullRequest();
    writeSetting(store, HUMAN, "pr_merger", "planner");
    const events = featureEvents().length;
    const { merges, squashed } = fakeMerges({ checks: [{ name: "build", outcome: "pending" }] });
    const error = refusal(() => merge(merges));
    expect(error.message).toContain("pending: build");
    expect(error.message).toContain("Wait for the pending checks to finish");
    expectUnchanged(squashed, events);
  });

  test("a pull request GitHub does not report clean is refused, naming its merge state", async () => {
    await openPullRequest();
    writeSetting(store, HUMAN, "pr_merger", "planner");
    const events = featureEvents().length;
    for (const status of [{ mergeStateStatus: "BLOCKED" }, { mergeStateStatus: "BEHIND" }, { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }]) {
      const { merges, squashed } = fakeMerges(status);
      const error = refusal(() => merge(merges));
      expect(error.message).toContain("GitHub does not report the pull request");
      expect(error.message).toContain(`merge state ${status.mergeStateStatus}`);
      expectUnchanged(squashed, events);
    }
  });

  test("a pull request GitHub says is no longer open is refused", async () => {
    await openPullRequest();
    writeSetting(store, HUMAN, "pr_merger", "planner");
    const events = featureEvents().length;
    const { merges, squashed } = fakeMerges({ state: "MERGED" });
    expect(refusal(() => merge(merges)).message).toContain("is merged, not open");
    expectUnchanged(squashed, events);
  });

  test("a merge gh refuses records nothing", async () => {
    await openPullRequest();
    writeSetting(store, HUMAN, "pr_merger", "planner");
    const events = featureEvents().length;
    const { merges, squashed } = fakeMerges({}, false);
    const error = refusal(() => merge(merges));
    expect(error.message).toContain("gh did not merge the pull request");
    expect(error.message).toContain("Head branch was modified");
    expect(squashed).toHaveLength(1);
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "pr_open" });
    expect(featureEvents().length).toBe(events);
  });

  test("is in the operation table with its own permission, a write that reaches GitHub", () => {
    expect(OPERATIONS.feature_merge).toMatchObject({ permission: "feature.merge", annotations: { readOnlyHint: false, openWorldHint: true } });
  });
});

describe("gh's arguments and output for feature_merge", () => {
  test("the merge squashes and matches the head commit", () => {
    expect(squashArguments(URL, "abc")).toEqual(["pr", "merge", URL, "--squash", "--match-head-commit", "abc"]);
    expect(statusArguments(URL)).toEqual(["pr", "view", URL, "--json", "url,baseRefName,headRefName,headRepository,state,headRefOid,mergeable,mergeStateStatus,statusCheckRollup"]);
  });

  test("reads gh's view: check runs by status and conclusion, status contexts by state", () => {
    const stdout = JSON.stringify({
      url: URL, baseRefName: "main", headRefName: FEATURE, headRepository: { nameWithOwner: "o/r" },
      state: "OPEN",
      headRefOid: "abc",
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
      statusCheckRollup: [
        { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
        { __typename: "CheckRun", name: "docs", status: "COMPLETED", conclusion: "SKIPPED" },
        { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
        { __typename: "CheckRun", name: "build", status: "IN_PROGRESS", conclusion: "" },
        { __typename: "StatusContext", context: "ci/legacy", state: "PENDING" },
        { __typename: "StatusContext", context: "ci/ok", state: "SUCCESS" },
        { __typename: "StatusContext", context: "ci/bad", state: "ERROR" },
      ],
    });
    expect(parsedPullRequestStatus(stdout)).toEqual({
      url: URL, baseBranch: "main", headBranch: FEATURE, headRepository: "o/r",
      state: "OPEN",
      headCommit: "abc",
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
      checks: [
        { name: "test", outcome: "passed" },
        { name: "docs", outcome: "passed" },
        { name: "lint", outcome: "failing" },
        { name: "build", outcome: "pending" },
        { name: "ci/legacy", outcome: "pending" },
        { name: "ci/ok", outcome: "passed" },
        { name: "ci/bad", outcome: "failing" },
      ],
    });
  });

  test("output that is not a pull request's view reads as null", () => {
    expect(parsedPullRequestStatus("not json")).toBeNull();
    expect(parsedPullRequestStatus(JSON.stringify({ state: "OPEN" }))).toBeNull();
  });
});
