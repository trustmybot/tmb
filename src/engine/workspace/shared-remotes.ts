// Repos of a workspace whose issues come from one remote. A remote has one set of kept lists, so it can only
// be read one way: by the settings of the first of its repos, by path, whose sync is on (TRAJECTORY.md,
// "Repos on one remote"). What is sent to it needs the item's own repo to allow it too (operations.ts).
import { listsSource } from "./kept-lists.ts";
import { workingRepos } from "./repos.ts";
import type { Settings, SyncSettings } from "./setting-types.ts";
import { settingsOf, syncerRuns, syncOf } from "./settings.ts";

/** The repos tmb works in whose sync is on, by path; none in a single-repo project. */
const syncingRepos = (settings: Settings): string[] => (settings.repos === null ? [] : workingRepos(settings.repos).filter((repo) => syncerRuns(settingsOf(settings, repo))).sort());

/** What of a `sync` says how the remote is read: all but `direction` and `push`, which say what is sent. */
function readPart<T extends SyncSettings>(sync: T): Omit<T, "issues"> & { issues: Partial<NonNullable<T["issues"]>> } {
  const { direction: _direction, push: _push, ...issues } = sync.issues ?? {};
  return { ...sync, issues: issues as Partial<NonNullable<T["issues"]>> };
}

const readAlike = (settings: Settings, one: string, other: string): boolean => Bun.deepEquals(readPart(syncOf(settingsOf(settings, one))), readPart(syncOf(settingsOf(settings, other))));

/** Whether a repo itself sets something of how its remote is read. */
function setsItsRead(settings: Settings, repo: string): boolean {
  const { issues, ...others } = readPart(settings.repos?.[repo]?.sync ?? {});
  return Object.keys(issues).length > 0 || Object.keys(others).length > 0;
}

/** The remote each repo's issues come from, in the letter case remotes are compared in; git is asked once per repo, and only when needed. */
function comparedRemotes(projectDir: string, settings: Settings): (repo: string) => string | null {
  const remotes = new Map<string, string | null>();
  return (repo) => {
    if (!remotes.has(repo)) remotes.set(repo, compared(listsSource(projectDir, settings, repo).remote));
    return remotes.get(repo)!;
  };
}

/** GitHub ignores case in a repository's name. */
const compared = (remote: string | null): string | null => remote?.toLowerCase() ?? null;

/** The repos whose settings must all allow a change that is sent: the issue's own, null for the project folder, then the `others`. `decider` is the one that decides for the remote, null when none is known. */
export type MustAllow = { own: string | null; others: string[]; decider: string | null };

/**
 * Which repos must allow a change sent to an issue of `own` on `remote`, a `host/owner/name`: always `own`, and the first repo by path on
 * that remote whose sync is on. When none is on it, every repo whose sync is on: a clone's origin keeps the old name of a repository renamed
 * or moved on GitHub, while its issues carry the new one, so any of them may be the one that decides. A single-repo project has `own` alone.
 */
export function mustAllow(projectDir: string, settings: Settings, own: string | null, remote: string): MustAllow {
  const syncing = syncingRepos(settings);
  const remoteOf = comparedRemotes(projectDir, settings);
  const decider = syncing.find((repo) => remoteOf(repo) === compared(remote)) ?? null;
  return { own, others: (decider === null ? syncing : [decider]).filter((repo) => repo !== own), decider };
}

/**
 * The repo that decides for the remote a repo's issues come from: the first by path on that remote whose sync is on.
 * A repo whose sync is off, or on a remote of its own, is its own.
 */
export function syncDeciders(projectDir: string, settings: Settings): (repo: string | null) => string | null {
  const syncing = syncingRepos(settings);
  const remoteOf = comparedRemotes(projectDir, settings);
  return (repo) => {
    if (repo === null || !syncing.includes(repo)) return repo;
    return syncing.find((each) => each === repo || (remoteOf(repo) !== null && remoteOf(each) === remoteOf(repo)))!;
  };
}

/** The settings in force for a repo, as settingsOf gives them, with the `sync` its remote is read by: for reading, as its `direction` and `push` may be another repo's. */
export function settingsSynced(projectDir: string, settings: Settings): (repo: string | null) => Settings {
  const [first, ...rest] = syncingRepos(settings);
  // Repos that all read alike need no git to tell who decides.
  if (first === undefined || rest.every((repo) => readAlike(settings, first, repo))) return (repo) => settingsOf(settings, repo);
  const deciderOf = syncDeciders(projectDir, settings);
  return (repo) => ({ ...settingsOf(settings, repo), sync: settingsOf(settings, deciderOf(repo)).sync });
}

/** A repo whose `sync` would read its remote otherwise than it is read: whether that is the repo's own, who decides, and one line that says so. */
export type SyncNoEffect = { own: boolean; decider: string; line: string };

/** Whether the `sync` in force for a repo has no effect on what is read, as another repo decides for its remote; null when it has, or reads the same. Its `direction` and `push` always count. */
export function syncNoEffect(projectDir: string, settings: Settings, deciderOf = syncDeciders(projectDir, settings)): (repo: string | null) => SyncNoEffect | null {
  return (repo) => {
    const decider = deciderOf(repo);
    if (repo === null || decider === null || decider === repo || readAlike(settings, repo, decider)) return null;
    const own = setsItsRead(settings, repo);
    const { remote } = listsSource(projectDir, settings, repo);
    const line = `${repo}: ${own ? "its own sync has no effect on what is read" : "the workspace's sync has no effect on what is read there"}: ${decider} is on ${remote} too, and a remote is read by the settings of the first of its repos, by path, whose sync is on`;
    return { own, decider, line };
  };
}
