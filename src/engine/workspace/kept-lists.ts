// The lists last read of each remote, once per remote, on a sync_state row of its own, kept in
// `resume`: not a polled list, so it has no claim, full pass, synced time or error, only the wait
// the remote asked for when it refused the read. No settings are written
// from them: a list that follows the remote is read from here (lists-in-force.ts).
import { issueRepoOf } from "../platform/index.ts";
import { emptySyncRow, type Store } from "../record/index.ts";
import { settingsFromRemoteLists, type RemoteLists } from "./remote-lists.ts";
import { repoDirOf, workingRepos } from "./repos.ts";
import { FROM_REMOTE, type LabelList, type Settings } from "./setting-types.ts";
import { issueRemoteOf, readSettings, requiredOf } from "./settings.ts";

export const REMOTE_LISTS_ROW = "remote_lists";

export type ListName = "labels" | "types" | "fields";
export const LIST_NAMES: readonly ListName[] = ["labels", "types", "fields"];

/** Names on a remote, by the kind of list. */
export type NewNames = { [K in ListName]?: string[] };

/**
 * `readAt` is when the remote was last asked, whether it answered or not. `added` holds the names
 * a read brought that the one before it did not, while the remote still has them; `told` those of
 * them each repo's planner was told, by its workspace name, or `.` in a single-repo project.
 */
export type KeptLists = { readAt: string; lists: RemoteLists; added?: NewNames; told?: Record<string, NewNames> };

/** What the row holds; with no lists while the remote was only ever asked in vain. */
function rowOf(store: Store, remote: string): KeptLists | { readAt: string; lists?: undefined } | null {
  const row = store.mirror.syncRows(remote).find((each) => each.list === REMOTE_LISTS_ROW);
  try {
    const kept = JSON.parse(row?.resume ?? "null") as KeptLists | null;
    return kept !== null && typeof kept.readAt === "string" ? kept : null;
  } catch {
    return null;
  }
}

/** The last lists read of `remote`, a `host/owner/name`, or null when none is kept or the row cannot be read. */
export function keptRemoteLists(store: Store, remote: string): KeptLists | null {
  const kept = rowOf(store, remote);
  return kept !== null && Array.isArray(kept.lists?.labels) ? (kept as KeptLists) : null;
}

/** Writes the row; the wait on it stays as it is unless `wait` gives another. */
function keep(store: Store, remote: string, kept: KeptLists | { readAt: string }, wait: { waitUntil?: string | null } = {}): void {
  const row = store.mirror.syncRows(remote).find((each) => each.list === REMOTE_LISTS_ROW) ?? emptySyncRow(remote, REMOTE_LISTS_ROW);
  store.mirror.putSyncRow({ ...row, ...wait, resume: JSON.stringify(kept) });
}

function namesOf(lists: RemoteLists): Record<ListName, string[]> {
  const names = (list: { name: string }[] | null) => (list ?? []).map((each) => each.name);
  return { labels: names(lists.labels), types: names(lists.types), fields: names(lists.fields) };
}

/**
 * Keeps a read as the last of `remote`, with its time, and which of its names are new. Types,
 * fields or a sign-in this read did not get stay as last read.
 */
export function keepRemoteLists(store: Store, remote: string, lists: RemoteLists, readAt: Date = new Date()): void {
  store.transaction(() => {
    const kept = keptRemoteLists(store, remote);
    const before = kept === null ? null : namesOf(kept.lists);
    const viewer = lists.viewer ?? kept?.lists.viewer;
    const merged = { ...lists, types: lists.types ?? kept?.lists.types ?? null, fields: lists.fields ?? kept?.lists.fields ?? null, ...(viewer === undefined ? {} : { viewer }) };
    const now = namesOf(merged);
    const added: NewNames = {};
    for (const name of LIST_NAMES) {
      // A part not read, now or before, says nothing about what is new.
      const unread = before === null || lists[name] === null || kept!.lists[name] === null;
      const fresh = unread ? [] : now[name].filter((each) => !before[name].includes(each));
      const all = [...new Set([...(kept?.added?.[name] ?? []), ...fresh])].filter((each) => merged[name] === null || now[name].includes(each));
      if (all.length > 0) added[name] = all;
    }
    keep(store, remote, { ...kept, readAt: readAt.toISOString(), lists: merged, ...(Object.keys(added).length === 0 && kept?.added === undefined ? {} : { added }) }, { waitUntil: null });
  });
}

/** The least time between two reads of one remote's lists by the syncer. */
export const LISTS_EVERY_MS = 60 * 60_000;

/** Whether one of the repo's lists is the word that says to follow the remote. */
export function followsRemote(settings: Settings, repo: string | null): boolean {
  const own = repo === null ? undefined : settings.repos?.[repo];
  return LIST_NAMES.some((name) => (own?.[name] ?? settings[name]) === FROM_REMOTE);
}

/**
 * Whether the syncer should read the remote's lists: they were not asked for a while, and are of
 * use, as lists kept before, or to a repo of this remote that follows it or requires something.
 */
export function listsReadDue(store: Store, projectDir: string, remote: string, now: Date): boolean {
  const asked = rowOf(store, remote);
  if (asked !== null && now.getTime() - Date.parse(asked.readAt) < LISTS_EVERY_MS) return false;
  if (keptRemoteLists(store, remote) !== null) return true;
  const settings = readSettings(store);
  // Every repo of the remote counts: only the first one polled gets this far. A repo's remote asks git, so it is asked last.
  return listRepos(settings).some(
    (repo) => (followsRemote(settings, repo) || Object.values(requiredOf(settings, repo)).some((value) => value !== false)) && listsSource(projectDir, settings, repo).remote === remote,
  );
}

/**
 * A read that failed changes no list, and counts as the last one, so the next waits its turn. The wait
 * the remote asked for is kept on the row, where every other ask that heeds a wait on any row finds it.
 */
export function listsReadFailed(store: Store, remote: string, now: Date, waitUntil: string | null): void {
  keep(store, remote, { ...rowOf(store, remote), readAt: now.toISOString() }, { waitUntil });
}

/** The names new on the remote that a list written in the config file lacks, by repo, not told yet. */
export function untoldRemoteNames(store: Store, projectDir: string): { repo: string | null; remote: string; names: NewNames }[] {
  const settings = readSettings(store);
  return listRepos(settings).flatMap((repo) => {
    const own = repo === null ? undefined : settings.repos?.[repo];
    const written = LIST_NAMES.flatMap((name) => {
      const list = own?.[name] ?? settings[name];
      return list === null || list === FROM_REMOTE ? [] : [{ name, list }];
    });
    if (written.length === 0) return [];
    const { remote } = listsSource(projectDir, settings, repo);
    const kept = remote === null ? null : keptRemoteLists(store, remote);
    if (remote === null || kept?.added === undefined) return [];
    const names: NewNames = {};
    for (const { name, list } of written) {
      const held = new Set([...heldNames(name, list), ...(kept.told?.[repo ?? "."]?.[name] ?? [])]);
      const fresh = (kept.added[name] ?? []).filter((each) => !held.has(each));
      if (fresh.length > 0) names[name] = fresh;
    }
    return Object.keys(names).length === 0 ? [] : [{ repo, remote, names }];
  });
}

/** Counts `names` as told to the repo's planner. */
export function markNamesTold(store: Store, remote: string, repo: string | null, names: NewNames): void {
  store.transaction(() => {
    const kept = keptRemoteLists(store, remote);
    if (kept === null) return;
    const key = repo ?? ".";
    const told: NewNames = { ...kept.told?.[key] };
    for (const name of LIST_NAMES) if (names[name] !== undefined) told[name] = [...new Set([...(told[name] ?? []), ...names[name]])];
    keep(store, remote, { ...kept, told: { ...kept.told, [key]: told } });
  });
}

/** The names a written list holds, a label's mapping included. */
function heldNames(name: ListName, list: object): string[] {
  if (name !== "labels") return Object.keys(list);
  const { groups = {}, other = {}, mapping = {} } = list as LabelList;
  return [...Object.values(groups).flatMap((group) => Object.keys(group.labels ?? {})), ...Object.keys(other), ...Object.keys(mapping)];
}

/** The repos tmb works in by their workspace names, or the one project folder, named null. */
export const listRepos = (settings: Settings): (string | null)[] => (settings.repos === null ? [null] : workingRepos(settings.repos));

/** The repos whose `labels` are set neither for themselves nor by default. */
export function reposWithNoLabels(settings: Settings): (string | null)[] {
  return settings.labels !== null ? [] : listRepos(settings).filter((repo) => repo === null || settings.repos![repo]!.labels === undefined);
}

/** A repo's folder, and the remote its issues come from as `host/owner/name`; null when it names no GitHub repository. */
export function listsSource(projectDir: string, settings: Settings, repo: string | null): { dir: string; issueRemote: string | null; remote: string | null } {
  const dir = repo === null ? projectDir : repoDirOf(projectDir, repo);
  const issueRemote = issueRemoteOf(settings, repo);
  const found = issueRepoOf(dir, issueRemote);
  return { dir, issueRemote, remote: found === null ? null : `${found.host}/${found.owner}/${found.name}` };
}

/** The last lists kept for the repo's remote; null when none is. */
export function keptListsOf(store: Store, projectDir: string, settings: Settings, repo: string | null): KeptLists | null {
  const { remote } = listsSource(projectDir, settings, repo);
  return remote === null ? null : keptRemoteLists(store, remote);
}
