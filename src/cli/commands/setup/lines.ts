// The words setup says that depend only on what they are given: lists, host names and the lines on
// the review mode.
import type { HostAdapter } from "../../../adapters/index.ts";
import { type BranchingStrategy, type HostRole, type RepoPolicies, workingRepos } from "../../../engine/index.ts";

/** "A", "A and B", "A, B and C". */
export function listed(items: readonly string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

export function supportedHosts(adapters: readonly HostAdapter[]): string {
  return listed(adapters.map((adapter) => `${adapter.name} (${adapter.id})`));
}

/** The project's config file, where the Human sets a value outside a session. */
export const CONFIG_FILE = ".tmb/config.toml";

/**
 * Whether some repo tmb works in has no review mode: none for the project, and in a workspace,
 * a repo that is not exempt with no mode of its own either (trustmybot/tmb#263).
 */
export function reviewModeMissing(reviewMode: BranchingStrategy | null, repos: RepoPolicies | null | undefined): boolean {
  if (reviewMode !== null) return false;
  if (repos === null || repos === undefined) return true;
  return workingRepos(repos).some((name) => repos[name]!.branching_strategy === undefined);
}

/** Who fills the empty settings when the Human does not; the review mode has its own line (howReviewModeIsChosen). */
export function howEmptySettingsFill(role: HostRole): string {
  return role === "planner" ? "bro applies the ones it recommends" : "the planner's host applies the ones it recommends at its first session";
}

/**
 * How the review mode gets set while none is: the planner applies the workflow it recommends at the
 * first session and says which and why; the Human changes it by asking or by editing `config`, the
 * config file as the line shows it (the Human, 2026-12-01: "don't ask user questions, the Planner recommend").
 */
export function howReviewModeIsChosen(role: HostRole, config: string): string {
  const planner = role === "planner" ? "bro" : "the planner";
  return `No review mode is set yet: ${planner} applies the workflow it recommends at the first session and tells you which and why; to change it, ask ${planner} or edit ${config}. No task starts until it is set.`;
}
