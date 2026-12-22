// The last lists read of each remote, and what each repo took from them, on a sync_state row of
// its own, kept in `resume`: not a polled list, so it has no claim, full pass, synced time or error.
import { issueRepoOf } from "../platform/index.ts";
import { type Actor, emptySyncRow, type Store } from "../record/index.ts";
import { settingsFromRemoteLists, type RemoteLists } from "./remote-lists.ts";
import { repoDirOf, workingRepos } from "./repos.ts";
import type { IssueFields, IssueTypes, LabelList, Settings } from "./setting-types.ts";
import { issueRemoteOf, readSettings } from "./settings.ts";

export const REMOTE_LISTS_ROW = "remote_lists";

/** The lists a repo took from its remote, each as it was written; one not taken is left out. */
export type TakenLists = { labels?: LabelList; types?: IssueTypes; fields?: IssueFields };

/** `taken` is by repo: its workspace name, or `.` for the project folder of a single-repo project. */
export type KeptLists = { readAt: string; lists: RemoteLists; taken?: Record<string, TakenLists> };

/** The last lists read of `remote`, a `host/owner/name`, or null when none is kept or the row cannot be read. */
export function keptRemoteLists(store: Store, remote: string): KeptLists | null {
  const row = store.mirror.syncRows(remote).find((each) => each.list === REMOTE_LISTS_ROW);
  try {
    const kept = JSON.parse(row?.resume ?? "null") as KeptLists | null;
    return kept !== null && typeof kept.readAt === "string" && Array.isArray(kept.lists?.labels) ? kept : null;
  } catch {
    return null;
  }
}

function keep(store: Store, remote: string, kept: KeptLists): void {
  store.mirror.putSyncRow({ ...emptySyncRow(remote, REMOTE_LISTS_ROW), resume: JSON.stringify(kept) });
}

/** Keeps a read as the last of `remote`, with its time; what was taken from earlier reads stays. */
export function keepRemoteLists(store: Store, remote: string, lists: RemoteLists, readAt: Date = new Date()): void {
  const taken = keptRemoteLists(store, remote)?.taken;
  keep(store, remote, { readAt: readAt.toISOString(), lists, ...(taken === undefined ? {} : { taken }) });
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
      const held = own[name] ?? settings[name];
      if (held !== null && Bun.deepEquals(held, converted[name], true)) Object.assign(taken, { [name]: held });
    }
    if (Object.keys(taken).length === 0) continue;
    const key = repo ?? ".";
    store.mirror.remoteOf(actor, remote, key);
    keep(store, remote, { ...kept, taken: { ...kept.taken, [key]: { ...kept.taken?.[key], ...taken } } });
  }
}
