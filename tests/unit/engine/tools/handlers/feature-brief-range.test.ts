// feature_brief fixes what a review judges from the record: a first review reads from where the
// branch leaves its base, a later one only the commits since the newest recorded verdict on the
// tip's history; and it carries the doc review's findings over that range, as information.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { featureWaive, OPERATIONS, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import type { FeatureBrief } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { docReviewOf, featureBriefOf } from "../../../../../src/engine/tools/handlers/review-brief.ts";
import { git } from "../../../../lib/git.ts";
import { FEATURE, HUMAN, PLANNER, REVIEWER, WORKER, commitWork, context, project, spec, store, useTaskProject } from "./tasks-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTaskProject();

async function featureBrief(): Promise<FeatureBrief> {
  return (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, context())) as FeatureBrief;
}

/** Starts a task, commits `file` in its worktree and closes it, folding it into the feature branch; returns the new tip. */
async function landTask(file: string): Promise<string> {
  // Named: with no remote a waiver approves the branch, and only a named task opens it again.
  const started = taskStart(store, PLANNER, spec({ feature: FEATURE }), context());
  commitWork(started.worktree, file);
  await taskClose(store, WORKER, { id: started.id }, context());
  return git(project, "rev-parse", FEATURE);
}

/** Records a verdict on the feature branch at `commit`, as feature_review leaves it in the record. */
function recordReview(commit: string, verdict: "pass" | "fail"): void {
  store.appendReview(REVIEWER, { featureId: store.findFeature(FEATURE)!.id, commitSha: commit, verdict });
}

/** Commits `files` on the base branch, main, checked out in the project folder; returns the new commit. */
function commitOnBase(files: Record<string, string>): string {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "base");
  return git(project, "rev-parse", "HEAD");
}

/** Merges the base branch into the feature branch with a merge commit, as feature_update does; returns the merge. */
function mergeBaseIn(): string {
  const holder = `${project}-holder`;
  git(project, "worktree", "add", "-q", holder, FEATURE);
  git(holder, "merge", "-q", "--no-ff", "-m", "merge main", "main");
  const merge = git(holder, "rev-parse", "HEAD");
  git(project, "worktree", "remove", "--force", holder);
  return merge;
}

/** Commits `files` on the feature branch outside any task, through a checkout of its own; returns the new tip. */
function commitOnFeature(files: Record<string, string>): string {
  const holder = `${project}-holder`;
  git(project, "worktree", "add", "-q", holder, FEATURE);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(holder, file)), { recursive: true });
    writeFileSync(path.join(holder, file), text);
  }
  git(holder, "add", "-A");
  git(holder, "commit", "-q", "-m", "docs");
  const tip = git(holder, "rev-parse", "HEAD");
  git(project, "worktree", "remove", "--force", holder);
  return tip;
}

describe("feature_brief's reviewRange", () => {
  for (const side of ["ours", "theirs"] as const) {
    test(`a conflict resolution taking ${side} in a later round is in the files to read`, async () => {
      const first = await landTask("src/a/one.ts");
      recordReview(first, "pass");
      git(project, "checkout", "-q", "main");
      mkdirSync(path.join(project, "src/a"), { recursive: true });
      writeFileSync(path.join(project, "src/a/one.ts"), "the base's own\n");
      git(project, "add", "-A");
      git(project, "commit", "-q", "-m", "base writes the same file");
      const holder = `${project}-holder`;
      git(project, "worktree", "add", "-q", holder, FEATURE);
      git(holder, "merge", "-q", "--no-ff", "-X", side, "-m", "merge main", "main");
      git(project, "worktree", "remove", "--force", holder);
      expect((await featureBrief()).reviewRange.files).toContain("src/a/one.ts");
    });
  }

  test("a first review reads from the merge base to the tip", async () => {
    const tip = await landTask("src/a/one.ts");
    const brief = await featureBrief();
    expect(brief.reviewRange).toMatchObject({ from: brief.mergeBase, to: tip, round: "first", baseMerges: [] });
    expect(brief.reviewRange.files).toContain("src/a/one.ts");
    expect(brief.reviewRange.why).toContain("No earlier review");
  });

  test("a later review reads from the newest recorded verdict on the tip's history; a waiver does not move it", async () => {
    const first = await landTask("src/a/one.ts");
    recordReview(first, "pass");
    const second = await landTask("src/a/two.ts");
    recordReview(second, "fail");
    await featureWaive(store, HUMAN, { feature: FEATURE, reason: "the Human waived it" }, context());
    const third = await landTask("src/a/three.ts");
    const brief = await featureBrief();
    expect(brief.reviewRange).toMatchObject({ from: second, to: third, round: "later" });
    expect(brief.reviewRange.why).toContain(second.slice(0, 12));
  });

  test("a review at the tip itself is not where a later round starts", async () => {
    const first = await landTask("src/a/one.ts");
    recordReview(first, "fail");
    const second = await landTask("src/a/two.ts");
    recordReview(second, "fail");
    expect((await featureBrief()).reviewRange).toMatchObject({ from: first, to: second, round: "later" });
  });

  test("a recorded commit that is not an ancestor of the tip falls back to the merge base", async () => {
    const tip = await landTask("src/a/one.ts");
    git(project, "checkout", "-q", "-b", "elsewhere", "main");
    writeFileSync(path.join(project, "other.txt"), "other\n");
    git(project, "add", "other.txt");
    git(project, "commit", "-q", "-m", "elsewhere");
    const gone = git(project, "rev-parse", "HEAD");
    git(project, "checkout", "-q", "main");
    recordReview(gone, "pass");
    const brief = await featureBrief();
    expect(brief.reviewRange).toMatchObject({ from: brief.mergeBase, to: tip, round: "first" });
    expect(brief.reviewRange.why).toContain("No recorded review's commit is an ancestor of the tip");
  });
});

describe("feature_brief's reviewRange after a merge of the base branch", () => {
  test("names the merge in baseMerges, and its files hold the branch's commit and none only the base changed", async () => {
    const verdict = await landTask("src/a/one.ts");
    recordReview(verdict, "fail");
    const based = commitOnBase({ "src/base/only.ts": "export const base = 1;\n" });
    const merge = mergeBaseIn();
    const tip = commitOnFeature({ "src/a/own.ts": "export const own = 1;\n" });
    const brief = await featureBrief();
    expect(brief.reviewRange).toMatchObject({ from: verdict, to: tip, round: "later", baseMerges: [{ commit: merge, base: based }] });
    expect(brief.reviewRange.files).toEqual(["src/a/own.ts"]);
    expect(brief.reviewRange.why).toContain(merge.slice(0, 12));
    expect(brief.reviewRange.why).toContain("conflict resolutions");
  });

  test("with no merge of the base in the range, baseMerges is empty and files are the range's", async () => {
    const verdict = await landTask("src/a/one.ts");
    recordReview(verdict, "pass");
    const tip = await landTask("src/a/two.ts");
    const brief = await featureBrief();
    expect(brief.reviewRange).toMatchObject({ from: verdict, to: tip, baseMerges: [], files: ["src/a/two.ts"] });
  });
});

describe("featureBriefOf, as session start reads it", () => {
  test("carries no review range, so it runs none of the range's git lookups", async () => {
    await landTask("src/a/one.ts");
    const brief = featureBriefOf(store, project, store.findFeature(FEATURE)!);
    expect("reviewRange" in brief).toBe(false);
    expect(brief.groups.length).toBe(1);
  });
});

const VOCABULARY = "| key | aliases | retired |\n|---|---|---|\n| listener | | watcher |\n";
const GUIDE = "# Guide\n\nHello.\n";

describe("feature_brief's docFindings", () => {
  test("names a defect on a line the range changed and leaves out one before the range", async () => {
    commitOnFeature({ "docs/models/vocabulary.md": VOCABULARY, "docs/guide.md": GUIDE });
    const before = commitOnFeature({ "docs/guide.md": `${GUIDE}The watcher reads [the old plan](old-plan.md).\n` });
    recordReview(before, "fail");
    commitOnFeature({ "docs/guide.md": `${GUIDE}The watcher reads [the old plan](old-plan.md).\nSee [the plan](plan.md).\n` });
    const brief = await featureBrief();
    expect(brief.reviewRange).toMatchObject({ from: before, round: "later" });
    const sites = brief.docFindings!.flatMap((finding) => finding.sites.map((site) => `${finding.type} ${finding.subject} ${site.page}:${site.line}`));
    expect(sites).toEqual(["missing_path docs/plan.md docs/guide.md:5"]);
    expect(brief.docReviewProblem).toBeUndefined();
  });

  test("on a first review the same defects inside the range are all named", async () => {
    commitOnFeature({ "docs/models/vocabulary.md": VOCABULARY, "docs/guide.md": `${GUIDE}The watcher reads [the plan](plan.md).\n` });
    const types = (await featureBrief()).docFindings!.map((finding) => finding.type).sort();
    expect(types).toEqual(["missing_path", "retired_name"]);
  });

  test("after a merge of the base branch, leaves out a defect the base brought in and names one the branch added", async () => {
    const verdict = commitOnFeature({ "docs/models/vocabulary.md": VOCABULARY, "docs/guide.md": GUIDE });
    recordReview(verdict, "fail");
    commitOnBase({ "docs/base.md": "# Base\n\nThe watcher reads [the old plan](old-plan.md).\n" });
    mergeBaseIn();
    commitOnFeature({ "docs/guide.md": `${GUIDE}See [the plan](plan.md).\n` });
    const brief = await featureBrief();
    expect(brief.reviewRange.baseMerges.length).toBe(1);
    const sites = brief.docFindings!.flatMap((finding) => finding.sites.map((site) => `${finding.type} ${finding.subject} ${site.page}:${site.line}`));
    expect(sites).toEqual(["missing_path docs/plan.md docs/guide.md:4"]);
    expect(brief.docReviewProblem).toBeUndefined();
  });

  test("is empty when the range touches no doc page", async () => {
    await landTask("src/a/one.ts");
    const brief = await featureBrief();
    expect(brief.docFindings).toEqual([]);
    expect(brief.docReviewProblem).toBeUndefined();
  });

  test("says why when the doc review cannot run, and refuses nothing", async () => {
    const tip = commitOnFeature({ "docs/guide.md": `${GUIDE}See it.\n` });
    const missing = "0".repeat(40);
    const docs = docReviewOf(store, project, { from: missing, to: tip, round: "later", why: "", baseMerges: [], files: [] }, missing, context());
    expect(docs.docFindings).toEqual([]);
    expect(docs.docReviewProblem).toContain(`the doc review of ${missing.slice(0, 12)}..${tip.slice(0, 12)} could not run`);
  });
});
