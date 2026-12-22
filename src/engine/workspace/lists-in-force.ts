// The one place that resolves the lists in force for a repo: each as the config file writes it, or,
// where it says `remote`, as last read from the repo's issue remote. What it gives is for reading
// only, and never goes into a settings write.
import path from "node:path";
import type { Store } from "../record/index.ts";
import { keptListsOf, type ListName, listRepos } from "./kept-lists.ts";
import { type LabelListInForce, labelListInForce } from "./label-list.ts";
import { type RemoteSettings, settingsFromRemoteLists } from "./remote-lists.ts";
import { FROM_REMOTE, type IssueFields, type IssueTypes, type Settings } from "./setting-types.ts";
import { SettingError } from "./setting-validation.ts";
import { fieldsOf, typesOf } from "./settings.ts";

/** `unread` names the lists that follow the remote and have nothing read to follow. */
export type ListsInForce = { labels: LabelListInForce; types: IssueTypes | null; fields: IssueFields | null; unread: ListName[] };

/** The last read of the repo's remote as settings; null when none is kept or the rules refuse it. */
function followedOf(store: Store, settings: Settings, repo: string | null): RemoteSettings | null {
  const kept = keptListsOf(store, path.dirname(store.folder), settings, repo);
  if (kept === null) return null;
  try {
    return settingsFromRemoteLists(kept.lists);
  } catch (error) {
    if (error instanceof SettingError) return null;
    throw error;
  }
}

export function listsInForce(store: Store, settings: Settings, repo: string | null = null): ListsInForce {
  const set = { labels: (repo === null ? undefined : settings.repos?.[repo]?.labels) ?? settings.labels, types: typesOf(settings, repo), fields: fieldsOf(settings, repo) };
  // Finding the repo's remote asks git, so only a list that follows it is looked up.
  const followed = Object.values(set).includes(FROM_REMOTE) ? followedOf(store, settings, repo) : null;
  const unread: ListName[] = [];
  const resolve = <T>(name: "types" | "fields", value: T | typeof FROM_REMOTE, read: T | null): T | null => {
    if (value !== FROM_REMOTE) return value;
    if (read === null) unread.push(name);
    return read;
  };
  const labels = labelListInForce(settings, repo, followed?.labels ?? null);
  if (labels.remote === "unread") unread.push("labels");
  return { labels, types: resolve("types", set.types, followed?.types ?? null), fields: resolve("fields", set.fields, followed?.fields ?? null), unread };
}

export const labelsInForce = (store: Store, settings: Settings, repo: string | null = null): LabelListInForce => listsInForce(store, settings, repo).labels;

/** The repos with a list that follows the remote and nothing read to follow, each with those lists' names. */
export function unreadLists(store: Store, settings: Settings): { repo: string | null; unread: ListName[] }[] {
  return listRepos(settings).flatMap((repo) => {
    const { unread } = listsInForce(store, settings, repo);
    return unread.length === 0 ? [] : [{ repo, unread }];
  });
}
