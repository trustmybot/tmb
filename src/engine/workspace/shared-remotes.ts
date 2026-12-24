// Repos of a workspace whose issues come from one remote. A remote has one set of kept lists, so it can only
// be read one way: by the settings of the first of its repos, by path, whose sync is on (TRAJECTORY.md,
// "Repos on one remote").
import { listsSource } from "./kept-lists.ts";
import { workingRepos } from "./repos.ts";
import { setsItsOwn } from "./repo-settings.ts";
import type { Settings } from "./setting-types.ts";
import { settingsOf, syncerRuns, syncOf } from "./settings.ts";

/** The repos tmb works in whose sync is on, by path; none in a single-repo project. */
const syncingRepos = (settings: Settings): string[] => (settings.repos === null ? [] : workingRepos(settings.repos).filter((repo) => syncerRuns(settingsOf(settings, repo))).sort());

const syncsAlike = (settings: Settings, one: string, other: string): boolean => Bun.deepEquals(syncOf(settingsOf(settings, one)), syncOf(settingsOf(settings, other)));

/**
 * The repo that decides for the remote a repo's issues come from: the first by path on that remote whose sync is on.
 * A repo whose sync is off, or on a remote of its own, is its own. Each remote is asked of git once, and only when needed.
 */
export function syncDeciders(projectDir: string, settings: Settings): (repo: string | null) => string | null {
  const syncing = syncingRepos(settings);
  const remotes = new Map<string, string | null>();
  const remoteOf = (repo: string): string | null => {
    // GitHub ignores case in a repository's name.
    if (!remotes.has(repo)) remotes.set(repo, listsSource(projectDir, settings, repo).remote?.toLowerCase() ?? null);
    return remotes.get(repo)!;
  };
  return (repo) => {
    if (repo === null || !syncing.includes(repo)) return repo;
    return syncing.find((each) => each === repo || (remoteOf(repo) !== null && remoteOf(each) === remoteOf(repo)))!;
  };
}

/** The settings in force for a repo, as settingsOf gives them, with the `sync` its remote is read by. */
export function settingsSynced(projectDir: string, settings: Settings): (repo: string | null) => Settings {
  const [first, ...rest] = syncingRepos(settings);
  // Repos that all sync alike need no git to tell who decides.
  if (first === undefined || rest.every((repo) => syncsAlike(settings, first, repo))) return (repo) => settingsOf(settings, repo);
  const deciderOf = syncDeciders(projectDir, settings);
  return (repo) => ({ ...settingsOf(settings, repo), sync: settingsOf(settings, deciderOf(repo)).sync });
}

/** A repo whose `sync` differs from the one its remote is read by: whether it is the repo's own, who decides, and one line that says so. */
export type SyncNoEffect = { own: boolean; decider: string; line: string };

/** Whether the `sync` in force for a repo has no effect, as another repo decides for its remote; null when it has, or says the same. */
export function syncNoEffect(projectDir: string, settings: Settings, deciderOf = syncDeciders(projectDir, settings)): (repo: string | null) => SyncNoEffect | null {
  return (repo) => {
    const decider = deciderOf(repo);
    if (repo === null || decider === null || decider === repo || syncsAlike(settings, repo, decider)) return null;
    const own = setsItsOwn(settings, repo, "sync");
    const { remote } = listsSource(projectDir, settings, repo);
    const line = `${repo}: ${own ? "its own sync has no effect" : "the workspace's sync has no effect there"}: ${decider} is on ${remote} too, and a remote syncs by the settings of the first of its repos, by path, whose sync is on`;
    return { own, decider, line };
  };
}
