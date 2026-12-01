// The review mode: what each mode costs, which way it was chosen, and the refusal while none is set.
import type { Actor, Store } from "../record/index.ts";
import { readSettings, writeSetting } from "./settings.ts";
import type { RepoPolicies, ReviewMode, ReviewModeChooser } from "./setting-types.ts";

/** One line on what each mode costs, as the questions show it. */
export const REVIEW_MODE_COSTS: Record<ReviewMode, string> = {
  agile: "one review of each feature branch as a whole; the fewer tokens",
  truest: "a review of every task before its push; more tokens, as every task is reviewed",
};

/** The mode tmb recommends when it asks, the documented default. */
export const RECOMMENDED_REVIEW_MODE: ReviewMode = "agile";

/**
 * Sets the review mode as the Human chose it, and records which way they chose: init, the
 * planner, or the removed `onboard` command in older records.
 * A value equal to the current one records nothing. Returns whether it changed.
 */
export function chooseReviewMode(store: Store, actor: Actor, value: unknown, via: ReviewModeChooser): boolean {
  return store.transaction(() => writeSetting(store, actor, "review_mode", value, via));
}

/** The word that takes a repo's own review mode away, so it follows the workspace's again. */
export const WORKSPACE_REVIEW_MODE = "workspace";

/** The repos whose own review mode differs between two policies, by name. */
export function reviewModeChanges(before: RepoPolicies | null, after: RepoPolicies): string[] {
  return Object.keys(after).filter((name) => before?.[name]?.review_mode !== after[name]!.review_mode);
}

/**
 * Sets the repos setting, and records for each repo whose own review mode changed which way the
 * Human chose it, as chooseReviewMode does for the workspace's (trustmybot/tmb#216). A value equal
 * to the current one records nothing. Returns whether it changed.
 */
export function writeRepos(store: Store, actor: Actor, value: unknown, via: ReviewModeChooser): boolean {
  return store.transaction(() => {
    const before = readSettings(store).repos;
    if (!writeSetting(store, actor, "repos", value)) return false;
    const after = readSettings(store).repos!;
    for (const repo of reviewModeChanges(before, after)) {
      const old = before?.[repo]?.review_mode;
      const now = after[repo]!.review_mode;
      store.recordSettingChange(actor, {
        key: "review_mode",
        repo,
        oldValue: old === undefined ? null : JSON.stringify(old),
        newValue: now === undefined ? null : JSON.stringify(now),
        how: via,
      });
    }
    return true;
  });
}

/** Which way the review mode in force was chosen; null when it is not set, or was set before tmb recorded the way. */
export function reviewModeChosenVia(store: Store): ReviewModeChooser | null {
  const newest = store.newestSettingChange("review_mode");
  return (newest?.how ?? null) as ReviewModeChooser | null;
}

/** The refusal of a task start while no review mode is set; it names the scan, the setting tool and the config key. */
export function noReviewMode(): string {
  return "no review mode is set; the planner applies the workflow branching_strategy_scan recommends with settings_set, or set review_mode in .tmb/config.toml";
}
