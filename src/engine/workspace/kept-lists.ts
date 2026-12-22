// The last lists read of each remote, and what each repo took from them, on a sync_state row of
// its own, kept in `resume`: not a polled list, so it has no claim, full pass, synced time or error.
import { issueRepoOf } from "../platform/index.ts";
import { type Actor, emptySyncRow, type Store } from "../record/index.ts";
import { settingsFromRemoteLists, type RemoteLists } from "./remote-lists.ts";
import { repoDirOf, workingRepos } from "./repos.ts";
import type { IssueFields, IssueTypes, LabelList, Settings } from "./setting-types.ts";
import { issueRemoteOf, readSettings, requiredOf, writeSetting } from "./settings.ts";

export const REMOTE_LISTS_ROW = "remote_lists";

/** The lists a repo took from its remote, each as it was written; one not taken is left out. */
export type TakenLists = { labels?: LabelList; types?: IssueTypes; fields?: IssueFields };

type ListName = keyof TakenLists;
const LIST_NAMES: readonly ListName[] = ["labels", "types", "fields"];

/** The names new on the remote beside a list the Human edited. */
export type NewNames = { [K in ListName]?: string[] };

/**
 * `taken` and `news` are by repo: its workspace name, or `.` for the project folder of a single-repo
 * project. `news` holds the new names the planner is still to be told and those it was told.
 * `readAt` is when the remote was last asked, whether it answered or not.
 */
export type KeptLists = { readAt: string; lists: RemoteLists; taken?: Record<string, TakenLists>; news?: Record<string, { waiting: NewNames; told: NewNames }> };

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

function keep(store: Store, remote: string, kept: KeptLists | { readAt: string }): void {
  store.mirror.putSyncRow({ ...emptySyncRow(remote, REMOTE_LISTS_ROW), resume: JSON.stringify(kept) });
}

/** Keeps a read as the last of `remote`, with its time; what was taken from earlier reads stays. */
export function keepRemoteLists(store: Store, remote: string, lists: RemoteLists, readAt: Date = new Date()): void {
  keep(store, remote, { ...keptRemoteLists(store, remote), readAt: readAt.toISOString(), lists });
}

/** The least time between two reads of one remote's lists by the syncer. */
export const LISTS_EVERY_MS = 60 * 60_000;

/**
 * Whether the syncer should read the remote's lists: they were never asked for or not for a while,
 * and they are of use, as lists kept before or as what `required` in the repo is narrowed by.
 */
export function listsReadDue(store: Store, remote: string, repo: string | null, now: Date): boolean {
  const asked = rowOf(store, remote);
  if (asked !== null && now.getTime() - Date.parse(asked.readAt) < LISTS_EVERY_MS) return false;
  return keptRemoteLists(store, remote) !== null || Object.values(requiredOf(readSettings(store), repo)).some((value) => value !== false);
}

/** A read that failed changes nothing, and counts as the last one, so the next waits its turn. */
export function listsReadFailed(store: Store, remote: string, now: Date): void {
  keep(store, remote, { ...rowOf(store, remote), readAt: now.toISOString() });
}

function namesOf(name: ListName, list: TakenLists[ListName] | null): string[] {
  if (list === null || list === undefined) return [];
  if (name !== "labels") return Object.keys(list);
  const { groups, other = {}, mapping = {} } = list as LabelList;
  return [...Object.values(groups).flatMap((group) => Object.keys(group.labels)), ...Object.keys(other), ...Object.keys(mapping)];
}

/**
 * Keeps a new read of the remote and puts what `repo` took in step with it; with nothing taken,
 * the lists are kept and no setting is touched. A list still as taken is written to
 * what the remote now holds, by `actor`; one the Human edited is left, and the names new on the
 * remote are kept for the planner. A list that was not read is left. The settings are read inside
 * the transaction that writes them, so an edit of the config file made before it is never undone.
 */
export function followRemoteLists(store: Store, actor: Actor, remote: string, repo: string | null, lists: RemoteLists, readAt: Date): void {
  const converted = settingsFromRemoteLists(lists);
  store.transaction(() => {
    const kept = keptRemoteLists(store, remote);
    const key = repo ?? ".";
    const taken = kept?.taken?.[key];
    const settings = readSettings(store);
    const own = repo === null ? settings : settings.repos?.[repo];
    if (kept === null || taken === undefined || own === undefined) return keepRemoteLists(store, remote, lists, readAt);
    const told = kept.news?.[key]?.told ?? {};
    const waiting: NewNames = {};
    const writes: TakenLists = {};
    for (const name of LIST_NAMES) {
      const was = taken[name];
      const now = converted[name];
      if (was === undefined || now === null) continue;
      if (own[name] !== undefined && own[name] !== null && Bun.deepEquals(own[name], was, true)) {
        if (!Bun.deepEquals(now, was, true)) Object.assign(writes, { [name]: now });
        continue;
      }
      const known = new Set([...namesOf(name, was), ...namesOf(name, own[name] ?? settings[name]), ...(told[name] ?? [])]);
      const fresh = namesOf(name, now).filter((each) => !known.has(each));
      if (fresh.length > 0) waiting[name] = fresh;
    }
    const written = Object.keys(writes) as ListName[];
    if (repo === null) for (const name of written) writeSetting(store, actor, name, writes[name]);
    else if (written.length > 0) writeSetting(store, actor, "repos", { ...settings.repos, [repo]: { ...settings.repos![repo]!, ...writes } });
    // Read back, so what counts as taken is the list as the file holds it.
    const after = readSettings(store);
    const held = repo === null ? after : after.repos![repo]!;
    const next = { ...taken, ...Object.fromEntries(written.map((name) => [name, held[name]])) };
    keep(store, remote, { ...kept, lists, readAt: readAt.toISOString(), taken: { ...kept.taken, [key]: next }, news: { ...kept.news, [key]: { waiting, told } } });
  });
}

/** The new names the planner is still to be told, by repo; they count as told from here. */
export function takeNewRemoteNames(store: Store, projectDir: string): { repo: string | null; names: NewNames }[] {
  return store.transaction(() => {
    const settings = readSettings(store);
    return listRepos(settings).flatMap((repo) => {
      const { remote } = listsSource(projectDir, settings, repo);
      const kept = remote === null ? null : keptRemoteLists(store, remote);
      const key = repo ?? ".";
      const news = kept?.news?.[key];
      if (remote === null || kept === null || news === undefined || Object.keys(news.waiting).length === 0) return [];
      const told: NewNames = { ...news.told };
      for (const name of LIST_NAMES) if (news.waiting[name] !== undefined) told[name] = [...(told[name] ?? []), ...news.waiting[name]];
      keep(store, remote, { ...kept, news: { ...kept.news, [key]: { waiting: {}, told } } });
      return [{ repo, names: news.waiting }];
    });
  });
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

/**
 * Keeps, beside each repo's kept lists, every list it holds that equals what they convert to: what
 * it took from the remote, however it was written.
 */
export function markTaken(store: Store, actor: Actor, projectDir: string): void {
  const settings = readSettings(store);
  for (const repo of listRepos(settings)) {
    const { remote } = listsSource(projectDir, settings, repo);
    const kept = remote === null ? null : keptRemoteLists(store, remote);
    if (remote === null || kept === null) continue;
    const converted = settingsFromRemoteLists(kept.lists);
    const own = repo === null ? settings : settings.repos![repo]!;
    const taken: TakenLists = {};
    for (const name of ["labels", "types", "fields"] as const) {
      const held = own[name] ?? null;
      if (held !== null && Bun.deepEquals(held, converted[name], true)) Object.assign(taken, { [name]: held });
    }
    if (Object.keys(taken).length === 0) continue;
    const key = repo ?? ".";
    store.mirror.remoteOf(actor, remote, key);
    keep(store, remote, { ...kept, taken: { ...kept.taken, [key]: { ...kept.taken?.[key], ...taken } } });
  }
}
