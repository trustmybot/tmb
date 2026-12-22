// The Labels page's read and write: the project's label list in force, and the Human's edit of it,
// written through the engine's own setting write, which checks it and keeps its history.
import { type Actor, FROM_REMOTE, labelsInForce as listInForce, readSettings, SettingError, type Store, workingRepos, workspaceRepos, writeSetting } from "../../engine/index.ts";
import { HttpError, type Json } from "../http/index.ts";
import type { RecordQueries } from "../record/index.ts";
import { areaLabel, graphAreas } from "./issue-options.ts";

type GraphAreaLabel = { name: string; description: string; repos: string[] };

/**
 * The list the page shows: the project's, or the chosen `repo`'s own where it has one (`of_repo`,
 * read only there), one it names or one its remote gives it under a default that follows.
 */
export function labelsInForce(store: Store, projectDir: string, queries: RecordQueries, repo?: string) {
  return {
    ...inEnginesWords(() => {
      const settings = readSettings(store);
      if (repo !== undefined && (settings.repos?.[repo]?.labels !== undefined || settings.labels === FROM_REMOTE)) return { ...listInForce(store, settings, repo), of_repo: repo };
      const own_repos = workingRepos(settings.repos ?? {}).filter((name) => settings.repos![name]!.labels !== undefined);
      return { ...listInForce(store, settings), own_repos };
    }),
    graph_areas: graphAreaLabels(store, projectDir),
    open_issues: queries.openIssuesByLabel(),
  };
}

/** Writes `body.list` whole as the project's list, unless the list in force is no longer `body.read`, the one the page read. */
export function saveLabels(store: Store, actor: Actor, body: Json): { changed: boolean } {
  if (body.list === undefined || body.read === undefined) throw new HttpError(400, "invalid_input", "send the whole label list as list, and the list the page read as read");
  return inEnginesWords(() =>
    store.transaction(() => {
      const settings = readSettings(store);
      if (settings.labels === FROM_REMOTE) throw new HttpError(409, "stale", "the label list follows the remote, so this page does not change it");
      if (!Bun.deepEquals(listInForce(store, settings).list, body.read)) {
        throw new HttpError(409, "stale", "the label list changed since this page read it; discard the draft to see the change");
      }
      return { changed: writeSetting(store, actor, "labels", body.list) };
    }),
  );
}

/** Runs `use`, answering a setting the engine refuses in its own words rather than as an internal error. */
function inEnginesWords<T>(use: () => T): T {
  try {
    return use();
  } catch (error) {
    if (error instanceof SettingError) throw new HttpError(400, "invalid_input", error.message);
    throw error;
  }
}

/** Every repo's code graph areas as labels, an area several repos have once, naming each. */
function graphAreaLabels(store: Store, projectDir: string): GraphAreaLabel[] {
  const repos = workspaceRepos(store);
  const labels = new Map<string, GraphAreaLabel>();
  for (const repo of repos === null ? [null] : workingRepos(repos)) {
    for (const area of graphAreas(projectDir, repo)) {
      const name = areaLabel(area.name);
      const label = labels.get(name) ?? { name, description: area.purpose, repos: [] };
      if (repo !== null) label.repos.push(repo);
      labels.set(name, label);
    }
  }
  return [...labels.values()].sort((a, b) => a.name.localeCompare(b.name));
}
