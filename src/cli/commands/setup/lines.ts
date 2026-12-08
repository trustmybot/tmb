// The words setup says that depend only on what they are given: lists, host names and the lines on
// the branching strategy.
import type { HostAdapter } from "../../../adapters/index.ts";
import { type BranchingStrategy, FIRST_COMMIT_EXAMPLE, type HostRole, type RepoPolicies, workingRepos } from "../../../engine/index.ts";

/** "A", "A and B", "A, B and C". */
export function listed(items: readonly string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

export function supportedHosts(adapters: readonly HostAdapter[]): string {
  return listed(adapters.map((adapter) => `${adapter.name} (${adapter.id})`));
}

/**
 * Init's line for a repo with no commit yet (trustmybot/tmb#464): the project's own repo when `repo`
 * is null, else the workspace repo it names. Its how-to is the task_start refusal's.
 */
export function noCommitYetLine(repo: string | null): string {
  const which = repo === null ? "This project's repo" : `The repo ${repo}`;
  return `${which} has no commit yet, so work starts after its first commit, which the Human makes, ${FIRST_COMMIT_EXAMPLE}.`;
}

/** The project's config file, where the Human sets a value outside a session. */
export const CONFIG_FILE = ".tmb/config.toml";

/**
 * Whether some repo tmb works in has no branching strategy: none for the project, and in a workspace,
 * a repo that is not exempt with no strategy of its own either (trustmybot/tmb#263).
 */
export function branchingStrategyMissing(strategy: BranchingStrategy | null, repos: RepoPolicies | null | undefined): boolean {
  if (strategy !== null) return false;
  if (repos === null || repos === undefined) return true;
  return workingRepos(repos).some((name) => repos[name]!.branching_strategy === undefined);
}

/** Who fills the empty settings when the Human does not; the branching strategy has its own line (howBranchingStrategyIsChosen). */
export function howEmptySettingsFill(role: HostRole): string {
  return role === "planner" ? "bro applies the ones it recommends" : "the planner's host applies the ones it recommends at its first session";
}

/**
 * How the branching strategy gets set while none is: the planner applies the preset it recommends at the
 * first session and says which and why; the Human changes it by asking or by editing `config`, the
 * config file as the line shows it (the Human, 2026-12-01: "don't ask user questions, the Planner recommend").
 */
export function howBranchingStrategyIsChosen(role: HostRole, config: string): string {
  const planner = role === "planner" ? "bro" : "the planner";
  return `No branching strategy is set yet: ${planner} applies the preset it recommends at the first session and tells you which and why; to change it, ask ${planner} or edit ${config}. No task starts until it is set.`;
}
