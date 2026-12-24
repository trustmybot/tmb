// The teams of a remote's owner that the project's account is in (trustmybot/tmb#1042), as last read, once per
// remote on a sync_state row of its own: each login's slugs in `resume`, why the last read failed in `last_error`,
// and the wait the remote asked for. Teams that cannot be read stay as last read, so the sync goes on with those.
import { emptySyncRow, type Store, type SyncRow } from "../record/index.ts";
import { LISTS_EVERY_MS, listRepos, listsSource } from "./kept-lists.ts";
import type { Settings, SyncFilter } from "./setting-types.ts";
import { loginsOf, settingsOf, syncOf } from "./settings.ts";

export const TEAMS_ROW = "teams";

/** The filter values that count the account's teams as the account. */
const TEAM_FILTERS: readonly SyncFilter[] = ["review-requested", "team-mentioned"];

/**
 * `readAt` is when the remote was last asked, whether it answered or not, and `asked` the logins it was asked
 * about. `teams` holds each login's slugs, in lower case, by login. `told` says the planner was told that the
 * teams cannot be read, which a good read takes back.
 */
type KeptTeams = { readAt: string; asked: string[]; teams: Record<string, string[]>; told?: true };

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The remote's row; an item's address may give the remote's name in another case than origin does. */
function rowOf(store: Store, remote: string): SyncRow | undefined {
  const isTeams = (row: SyncRow): boolean => row.list === TEAMS_ROW;
  return store.mirror.syncRows(remote).find(isTeams) ?? store.mirror.syncRows().find((row) => isTeams(row) && sameName(row.remote, remote));
}

/** What the row holds; null when there is none or it cannot be read. */
function keptOf(row: SyncRow | undefined): KeptTeams | null {
  try {
    const kept = JSON.parse(row?.resume ?? "null") as KeptTeams | null;
    return kept !== null && typeof kept.readAt === "string" && Array.isArray(kept.asked) && kept.teams !== null && typeof kept.teams === "object" ? kept : null;
  } catch {
    return null;
  }
}

function keep(store: Store, remote: string, kept: KeptTeams, said: Partial<SyncRow>): void {
  store.mirror.putSyncRow({ ...(rowOf(store, remote) ?? emptySyncRow(remote, TEAMS_ROW)), ...said, resume: JSON.stringify(kept) });
}

/** Whether a filter in force counts the account's teams, so they are worth reading. */
export function usesTeams(settings: Settings): boolean {
  const sync = syncOf(settings);
  return settings.account !== null && [sync.issues, sync.pull_requests].some(({ enabled, filter }) => enabled && filter.some((value) => TEAM_FILTERS.includes(value)));
}

/** The slugs, in lower case, of the teams of the remote's owner that a login of the account is in, as last read; none while no filter in force counts them. */
export function accountTeams(store: Store, settings: Settings, remote: string): ReadonlySet<string> {
  const teams = usesTeams(settings) ? keptOf(rowOf(store, remote))?.teams : undefined;
  return new Set([...(loginsOf(settings.account) ?? [])].flatMap((login) => (teams !== undefined && Object.hasOwn(teams, login) ? teams[login]! : [])));
}

/** Whether the syncer should ask for the teams: a filter counts them, and they were not asked for a while, or never for one of the logins. */
export function teamsReadDue(store: Store, settings: Settings, remote: string, now: Date): boolean {
  if (!usesTeams(settings)) return false;
  const kept = keptOf(rowOf(store, remote));
  return kept === null || now.getTime() - Date.parse(kept.readAt) >= LISTS_EVERY_MS || [...loginsOf(settings.account)!].some((login) => !kept.asked.includes(login));
}

/** Keeps a read as the last of the remote: each login's slugs. */
export function keepTeams(store: Store, remote: string, teams: ReadonlyMap<string, readonly string[]>, now: Date): void {
  const slugs = Object.fromEntries([...teams].map(([login, each]) => [login, [...new Set(each.map((slug) => slug.toLowerCase()))].sort()]));
  keep(store, remote, { readAt: now.toISOString(), asked: [...teams.keys()], teams: slugs }, { lastError: null, waitUntil: null });
}

/** Keeps why the teams could not be read. Those last read stay, and the failed read counts as the last one, so the next waits its turn. */
export function teamsReadFailed(store: Store, remote: string, logins: Iterable<string>, now: Date, { why, waitUntil }: { why: string; waitUntil: string | null }): void {
  const before = keptOf(rowOf(store, remote));
  keep(store, remote, { teams: {}, ...before, readAt: now.toISOString(), asked: [...logins] }, { lastError: why.slice(0, 1000), waitUntil });
}

/** The remotes of the repos where a filter in force counts the account's teams, whose teams the last read did not get, with why, whether any were read before, whether the planner was told, and the workspace names of those repos. A read the remote only asked to wait for is none: it is made again by itself. */
export function unreadTeams(store: Store, projectDir: string, settings: Settings): { remote: string; repos: string[]; why: string; before: boolean; told: boolean }[] {
  const byRemote = Map.groupBy(listRepos(settings).filter((repo) => usesTeams(settingsOf(settings, repo))), (repo) => listsSource(projectDir, settings, repo).remote);
  return [...byRemote].flatMap(([remote, repos]) => {
    if (remote === null) return [];
    const row = rowOf(store, remote);
    const kept = keptOf(row);
    if (row === undefined || row.lastError === null || row.waitUntil !== null) return [];
    return [{ remote, repos: repos.filter((repo) => repo !== null), why: row.lastError, before: Object.keys(kept?.teams ?? {}).length > 0, told: kept?.told === true }];
  });
}

/** Counts it as told that the remote's teams cannot be read, until a read gets them. */
export function markTeamsTold(store: Store, remote: string): void {
  store.transaction(() => {
    const kept = keptOf(rowOf(store, remote));
    if (kept !== null) keep(store, remote, { ...kept, told: true }, {});
  });
}
