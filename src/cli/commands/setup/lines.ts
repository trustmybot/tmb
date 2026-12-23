// The words setup says that depend only on what they are given: lists and host names.
import type { HostAdapter } from "../../../adapters/index.ts";
import { FIRST_COMMIT_EXAMPLE, type HostRole } from "../../../engine/index.ts";

/** "A", "A and B", "A, B and C". */
export function listed(items: readonly string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

export function supportedHosts(adapters: readonly HostAdapter[]): string {
  return listed(adapters.map((adapter) => `${adapter.name} (${adapter.id})`));
}

/**
 * Init's line for a repo with no commit yet (trustmybot/tmb#464): the project's own repo when `repo`
 * is null, else the workspace repo it names.
 */
export function noCommitYetLine(repo: string | null): string {
  const which = repo === null ? "This project's repo" : `The repo ${repo}`;
  return `${which} has no commit yet, so work starts after its first commit, which the Human makes, ${FIRST_COMMIT_EXAMPLE}.`;
}

/** The project's config file, where the Human sets a value outside a session. */
export const CONFIG_FILE = ".tmb/config.toml";

/** Who fills the empty settings when the Human does not. */
export function howEmptySettingsFill(role: HostRole): string {
  return role === "planner" ? "bro applies the ones it recommends" : "the planner's host applies the ones it recommends at its first session";
}
