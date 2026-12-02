// The branching strategy: what each review unit costs, which way the strategy was chosen, and the
// refusal while none is set.
import type { Actor, Store } from "../record/index.ts";
import { STRATEGY_KEY_BEFORE_RENAME } from "./setting-renames.ts";
import { readSettings, writeSetting } from "./settings.ts";
import type { RepoPolicies, ReviewMode, ReviewModeChooser } from "./setting-types.ts";

/** One line on what each review unit costs, as the questions show it. */
export const REVIEW_MODE_COSTS: Record<ReviewMode, string> = {
  agile: "one review of each feature branch as a whole; the fewer tokens",
  truest: "a review of every task before its push; more tokens, as every task is reviewed",
};

/**
 * Sets the branching strategy, and records which way it was set: init, the
 * planner, or the removed `onboard` command in older records.
 * A value equal to the current one records nothing. Returns whether it changed.
 */
export function chooseReviewMode(store: Store, actor: Actor, value: unknown, via: ReviewModeChooser): boolean {
  return store.transaction(() => writeSetting(store, actor, "branching_strategy", value, via));
}

/** The word that takes a repo's own branching strategy away, so it follows the workspace's again. */
export const WORKSPACE_REVIEW_MODE = "workspace";

/** The repos whose own branching strategy differs between two policies, by name. */
export function reviewModeChanges(before: RepoPolicies | null, after: RepoPolicies): string[] {
  return Object.keys(after).filter((name) => before?.[name]?.branching_strategy !== after[name]!.branching_strategy);
}

/**
 * Sets the repos setting, and records for each repo whose own branching strategy changed which way the
 * Human chose it, as chooseReviewMode does for the workspace's (trustmybot/tmb#216). A value equal
 * to the current one records nothing. Returns whether it changed.
 */
export function writeRepos(store: Store, actor: Actor, value: unknown, via: ReviewModeChooser): boolean {
  return store.transaction(() => {
    const before = readSettings(store).repos;
    if (!writeSetting(store, actor, "repos", value)) return false;
    const after = readSettings(store).repos!;
    for (const repo of reviewModeChanges(before, after)) {
      const old = before?.[repo]?.branching_strategy;
      const now = after[repo]!.branching_strategy;
      store.recordSettingChange(actor, {
        key: "branching_strategy",
        repo,
        oldValue: old === undefined ? null : JSON.stringify(old),
        newValue: now === undefined ? null : JSON.stringify(now),
        how: via,
      });
    }
    return true;
  });
}

/**
 * Which way the branching strategy in force was chosen, from the newest change under its key or the
 * older review_mode one; null when it is not set, or was set before tmb recorded the way.
 */
export function reviewModeChosenVia(store: Store): ReviewModeChooser | null {
  const changes = [store.newestSettingChange("branching_strategy"), store.newestSettingChange(STRATEGY_KEY_BEFORE_RENAME)];
  // Ids are ULIDs, so the greater id is the newer change.
  const newest = changes.reduce((a, b) => (a === null || (b !== null && b.id > a.id) ? b : a), null);
  return (newest?.how ?? null) as ReviewModeChooser | null;
}

/** The refusal of a task start while no branching strategy is set; it names the scan, the setting tool and the config key. */
export function noReviewMode(): string {
  return "no branching strategy is set; the planner applies the preset branching_strategy_scan recommends with settings_set, or set branching_strategy in .tmb/config.toml";
}
