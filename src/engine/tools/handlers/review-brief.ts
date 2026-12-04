// A feature branch's review brief: where it leaves the base branch, its tip, each task's commits
// as the groups to review in, its reviews and waivers, and whether one covers the tip.
import { runGit } from "../../platform/index.ts";
import type { Feature, Store } from "../../record/index.ts";
import { docOf } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { featureDir, featureTip, knownBase } from "./feature-branches.ts";
import { isAncestor } from "./fold.ts";
import { type FeatureBrief, type ReviewGroup, summaryOf } from "./review-inputs.ts";
import { allWaivers, coverageAt } from "./review-coverage.ts";

/** The line that names a feature branch to the reviewer. */
export function reviewLine(name: string): string {
  return `feature=${name}`;
}

/**
 * The feature branch name a reviewer's start prompt names with its reviewLine, or null when it
 * names none. A name runs to the next space; a trailing full stop is the sentence's, since git
 * refuses a branch name that ends in one.
 */
export function featureNameInPrompt(prompt: string): string | null {
  const match = /(?<![0-9A-Za-z_])feature=(\S+)/u.exec(prompt);
  const name = match ? match[1]!.replace(/\.+$/u, "") : "";
  return name === "" ? null : name;
}

/**
 * The task id a reviewer's start prompt names with a truest task's review line, review_task=<id>,
 * upper case, or null when it names none.
 */
export function reviewTaskIdInPrompt(prompt: string): string | null {
  return reviewTaskIdsInPrompt(prompt)[0] ?? null;
}

/**
 * Every distinct task id a reviewer's start prompt names with review_task=<id> lines, upper case,
 * in the order they first appear; two or more make a group review (trustmybot/tmb#442).
 */
export function reviewTaskIdsInPrompt(prompt: string): string[] {
  const lines = prompt.matchAll(/(?<![0-9A-Za-z_])review_task=([0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25})(?![0-9A-Za-z])/gu);
  return [...new Set([...lines].map((match) => match[1]!.toUpperCase()))];
}

/**
 * Each closed task's commits on the branch, in the order they landed: along the branch's own line
 * of commits from where it leaves the base branch. A merge of the base branch starts the next
 * group after it, so no group shows the base's changes as the task's.
 */
function groupsOf(store: Store, projectDir: string, feature: Feature, mergeBase: string, tip: string): ReviewGroup[] {
  const listed = runGit(projectDir, ["rev-list", "--reverse", "--first-parent", "--parents", `${mergeBase}..${tip}`]);
  const lines = listed.ok ? listed.stdout.split("\n").filter((line) => line !== "").map((line) => line.split(" ")) : [];
  const tasks = new Map(
    store
      .listFeatureTasks(feature.id)
      .filter((task) => task.commitSha !== null)
      .map((task) => [task.commitSha!, task]),
  );
  let from = lines[0]?.[1] ?? mergeBase;
  const groups: ReviewGroup[] = [];
  for (const [sha, ...parents] of lines) {
    const task = tasks.get(sha!);
    if (task !== undefined) {
      groups.push({ task: task.id, title: task.title, kind: task.kind, from, to: sha!, ...docOf(store, task) });
      from = sha!;
    } else if (parents.length > 1) {
      // A merge of the base branch: what came in with it is the base's, not the next task's.
      from = sha!;
    }
  }
  return groups;
}

/**
 * Where the branch leaves the base branch on origin, so a commit made on the local base branch
 * and never pushed is part of the diff the reviewer sees; the local base branch when there is no origin copy.
 */
function mergeBaseOf(projectDir: string, feature: Feature, tip: string): string {
  const remoteBase = `refs/remotes/origin/${feature.baseBranch}`;
  const onOrigin = runGit(projectDir, ["rev-parse", "--verify", "--quiet", remoteBase]).ok;
  const merged = runGit(projectDir, ["merge-base", onOrigin ? remoteBase : feature.baseBranch, tip]);
  return merged.ok ? merged.stdout : feature.baseCommit;
}

/**
 * Refuses when `tip` does not hold the tip of the feature's base branch: its fetched copy on origin,
 * or the local base branch when there is no origin copy or the local one is ahead, as the brief's
 * holdsBase reads it. `doing` names what was refused. A base branch git cannot read refuses with git's reason.
 */
export function requireTipHoldsBase(dir: string, feature: Feature, tip: string, doing: string): void {
  const base = knownBase(dir, feature.baseBranch, `the feature branch ${feature.name}`);
  if (isAncestor(dir, base, tip)) return;
  throw new HandlerError(
    "refused",
    `the feature branch ${feature.name} at ${tip} does not hold the tip of its base branch ${feature.baseBranch} (${base}), so ${doing}. The planner runs feature_update for ${feature.name} to take the base in, then the branch is reviewed again at its new tip`,
  );
}

/** The brief of a feature branch; `projectDir` is the project's folder, and git runs in the feature's repo. */
export function featureBriefOf(store: Store, projectDir: string, feature: Feature): FeatureBrief {
  const dir = featureDir(store, projectDir, feature);
  const tip = featureTip(dir, feature);
  const reviews = store.listFeatureReviews(feature.id);
  const waivers = allWaivers(store).filter((waiver) => waiver.featureId === feature.id);
  const mergeBase = mergeBaseOf(dir, feature, tip);
  let base: string | null = null;
  try {
    base = knownBase(dir, feature.baseBranch, `the feature branch ${feature.name}`);
  } catch {
    // A base branch git cannot read leaves the brief without it.
  }
  const coveredBy = coverageAt(reviews, waivers, tip);
  return {
    name: feature.name,
    state: feature.state,
    repo: feature.repo,
    baseBranch: feature.baseBranch,
    baseCommit: feature.baseCommit,
    mergeBase,
    tip,
    base,
    holdsBase: base !== null && isAncestor(dir, base, tip),
    groups: groupsOf(store, dir, feature, mergeBase, tip),
    reviews: reviews.map(summaryOf),
    waivers: waivers.map(({ featureId: _, ...waiver }) => waiver),
    covered: coveredBy !== null,
    coveredBy,
    prUrl: feature.prUrl,
    reviewLine: reviewLine(feature.name),
  };
}
