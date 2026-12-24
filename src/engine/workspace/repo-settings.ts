// The settings in force by repo, for a reader that goes over the rows of several repos, or tells the
// planner of several: a value counts only in the repos where it is in force (`settingsOf`).
import type { Store } from "../record/index.ts";
import { listRepos } from "./kept-lists.ts";
import type { RepoPolicy, Settings } from "./setting-types.ts";
import { loginsOf, readSettings, settingsOf } from "./settings.ts";

/** The settings in force for the repo a row's `repo_id` names; the workspace's for a row that names none, or one no setting names. */
export type SettingsByRepo = (repoId: unknown) => Settings;
/** The account's logins, in lower case, in the repo a row's `repo_id` names, as SettingsByRepo finds it; null when none is set there. */
export type LoginsByRepo = (repoId: unknown) => ReadonlySet<string> | null;

/** `read` of the settings in force for each repo asked about, once per repo. */
function byRepo<T>(store: Store, settings: Settings, read: (settings: Settings) => T): (repoId: unknown) => T {
  const found = new Map<unknown, T>();
  return (repoId) => {
    if (!found.has(repoId)) found.set(repoId, read(settingsOf(settings, typeof repoId === "string" ? store.repoNameById(repoId) : null)));
    return found.get(repoId)!;
  };
}

export const settingsByRepo = (store: Store, settings: Settings = readSettings(store)): SettingsByRepo => byRepo(store, settings, (inForce) => inForce);

export const loginsByRepo = (store: Store, settings: Settings = readSettings(store)): LoginsByRepo => byRepo(store, settings, (inForce) => loginsOf(inForce.account));

/** Whether a repo sets one of `names` itself, so that a message names the repo beside the value; never for the project folder. */
export const setsItsOwn = (settings: Settings, repo: string | null, ...names: (keyof RepoPolicy)[]): boolean => repo !== null && names.some((name) => settings.repos?.[repo]?.[name] !== undefined);

/** A remote in a message, with the `repos` on it that set one of `names` themselves. */
export function remoteNamed(settings: Settings, remote: string, repos: readonly (string | null)[], ...names: (keyof RepoPolicy)[]): string {
  const own = repos.filter((repo) => setsItsOwn(settings, repo, ...names));
  return own.length === 0 ? remote : `${remote} (the repo ${own.join(", ")})`;
}

/**
 * The repos tmb works in by the value `read` gives of the settings in force for each, in the order of
 * the settings; the one value of a single-repo project, or of a workspace with no repo yet, is under no name.
 */
export function reposByValue<T>(settings: Settings, read: (settings: Settings) => T): Map<T, string[]> {
  const found = new Map<T, string[]>();
  const repos = listRepos(settings);
  for (const repo of repos.length === 0 ? [null] : repos) {
    const value = read(settingsOf(settings, repo));
    found.set(value, [...(found.get(value) ?? []), ...(repo === null ? [] : [repo])]);
  }
  return found;
}
