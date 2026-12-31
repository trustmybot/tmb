// The Types page's read and write: the project's issue types in force, and the user's edit of them,
// written through the engine's own setting write, which checks them and keeps their history.
import { type Actor, FROM_REMOTE, listsInForce, readSettings, type Store, typesOf, unsetSetting, workingRepos, writeSetting } from "../../engine/index.ts";
import type { ProjectTypes } from "../answers/index.ts";
import { HttpError, type Json } from "../http/index.ts";
import { isSameType, type RecordQueries } from "../record/index.ts";
import { inEnginesWords } from "./setting-refusal.ts";

/**
 * The types the page shows: the project's, or the chosen `repo`'s own where it has some (`of_repo`,
 * read only there), written for it or followed from its remote. `unset` when there is no list at all.
 */
export function typesInForce(store: Store, queries: RecordQueries, repo?: string): ProjectTypes {
  const inForce = inEnginesWords(() => {
    const settings = readSettings(store);
    if (repo !== undefined && (settings.repos?.[repo]?.types !== undefined || settings.types === FROM_REMOTE)) return { ...listOf(store, repo), of_repo: repo };
    const own_repos = workingRepos(settings.repos ?? {}).filter((name) => settings.repos![name]!.types !== undefined);
    return { ...listOf(store, null), own_repos };
  });
  return {
    ...inForce,
    open_issues: spelledAsListed(queries.openIssuesByType(), inForce.list),
    issues: spelledAsListed(queries.issuesByType(repo), inForce.list),
    in_use: queries.issueChoices().types,
  };
}

/** The counts by type under the list's own spelling, which the page looks them up by; a type not in the list keeps its name. */
function spelledAsListed<T>(counts: Record<string, T>, list: ProjectTypes["list"]): Record<string, T> {
  const listed = Object.keys(list);
  return Object.fromEntries(
    Object.entries(counts).flatMap(([type, count]) => {
      const names = listed.filter((name) => isSameType(name, type));
      return (names.length === 0 ? [type] : names).map((name) => [name, count]);
    }),
  );
}

function listOf(store: Store, repo: string | null): Pick<ProjectTypes, "list" | "unset" | "remote"> {
  const settings = readSettings(store);
  const { types, unread } = listsInForce(store, settings, repo);
  const list = { list: types ?? {}, unset: types === null };
  if (typesOf(settings, repo) !== FROM_REMOTE) return list;
  // The engine names a list it could not read as unread, and leaves one out where each repo follows its own.
  return { ...list, remote: types !== null ? "read" : unread.includes("types") ? "unread" : "each" };
}

/** Writes `body.list` whole as the project's types, or removes them when it is null, unless the types in force are no longer `body.read`, the ones the page read. */
export function saveTypes(store: Store, actor: Actor, body: Json): { changed: boolean } {
  if (body.list === undefined || body.read === undefined) throw new HttpError(400, "invalid_input", "send the whole list of types as list, and the list the page read as read");
  return inEnginesWords(() =>
    store.transaction(() => {
      const { types } = readSettings(store);
      if (types === FROM_REMOTE) throw new HttpError(409, "stale", "the list of types follows the remote, so this page does not change it");
      if (!Bun.deepEquals(types ?? {}, body.read)) {
        throw new HttpError(409, "stale", "the list of types changed since this page read it; discard the draft to see the change");
      }
      return { changed: body.list === null ? unsetSetting(store, actor, "types") : writeSetting(store, actor, "types", body.list) };
    }),
  );
}
