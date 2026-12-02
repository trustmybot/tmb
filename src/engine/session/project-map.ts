// The project's layout a new session is told, from the code graph as it was last indexed:
// the base branch's directories, or in a workspace its repos, and the areas the index flagged.
import { existsSync } from "node:fs";
import { runningName } from "../platform/index.ts";
import { type AreaFlags, areaFlags, BASE_LAYER, graphDbPath, hasNoCommit, layerRow, openGraphDb } from "../graph/index.ts";
import { type BranchingStrategy, readSettings, repoDirOf, type RepoPolicies, type RepoPolicy, workspaceRepos } from "../workspace/index.ts";
import type { Store } from "../record/index.ts";

export const PROJECT_MAP_HEADING = "## The project, from the code graph";
export const PROJECT_MAP_MAX_DIRS = 40;
const PROJECT_MAP_DEPTH = 2;
const MAP_SUMMARY_MAX = 120;
/** A repo with no commit has no graph and takes no work until the Human makes its first commit (trustmybot/tmb#464). */
const NO_COMMIT_TEXT = "no commit yet; work starts after its first commit, which the Human makes, and its code graph is built then";

/** Text from the project's files on one line, so a path or summary cannot forge a heading of this context. */
export const oneLineText = (text: string): string => text.replace(/[\s\p{Cc}]+/gu, " ").trim();
const shorten = (text: string): string => (text.length <= MAP_SUMMARY_MAX ? text : `${text.slice(0, MAP_SUMMARY_MAX - 1)}…`);

/**
 * The base branch's directories as the graph last indexed them, without bringing it forward:
 * session start must stay fast, and code_graph_map answers from the newest commit. Empty when the
 * project has no graph yet or it cannot be read.
 */
export function projectMapSection(projectDir: string, store: Store, maxDirs: number): string {
  const repos = workspaceRepos(store);
  if (repos !== null) return workspaceSection(projectDir, repos, readSettings(store).branching_strategy);
  if (hasNoCommit(projectDir)) return `\n\n${PROJECT_MAP_HEADING}\n\nThe project's repo has ${NO_COMMIT_TEXT}.`;
  if (!existsSync(graphDbPath(projectDir))) return "";
  try {
    const db = openGraphDb(projectDir);
    try {
      const layer = layerRow(db, BASE_LAYER);
      if (layer === null) return "";
      const dirs = db
        .query("SELECT path, summary, file_count FROM dirs WHERE layer = ? AND depth <= ? ORDER BY depth, path LIMIT ?")
        .all(BASE_LAYER, PROJECT_MAP_DEPTH, maxDirs) as { path: string; summary: string; file_count: number }[];
      const total = (db.query("SELECT count(*) AS n FROM dirs WHERE layer = ?").get(BASE_LAYER) as { n: number }).n;
      const lines = dirs.map((dir) => {
        const summary = dir.summary ? `: ${shorten(oneLineText(dir.summary))}` : "";
        return `- ${dir.path === "." ? "./" : `${oneLineText(dir.path)}/`} (${dir.file_count} files)${summary}`;
      });
      if (total > dirs.length) lines.push(`- …and ${total - dirs.length} more directories; code_graph_map shows them.`);
      const areas = areaLine(areaFlags(db, BASE_LAYER));
      return (
        `\n\n${PROJECT_MAP_HEADING}\n\nAs indexed at ${layer.commit_sha.slice(0, 12)}: ${layer.files} files, ${layer.symbols} symbols. ` +
        `code_graph_map, code_graph_find, code_graph_symbol and code_graph_scope bring the graph to the newest commit first.\n\n${lines.join("\n")}${areas === null ? "" : `\n\n${areas}`}`
      );
    } finally {
      db.close();
    }
  } catch {
    return "";
  }
}

/**
 * The one line on the areas the last index flagged: files in no area, and areas marked broken or
 * for review; null when every file is placed and no area is marked. The planner redraws them
 * itself (trustmybot/tmb#465).
 */
export function areaLine(flags: AreaFlags): string | null {
  const parts: string[] = [];
  if (flags.unplaced > 0) parts.push(`${flags.unplaced} file${flags.unplaced === 1 ? " is" : "s are"} in no area`);
  if (flags.broken.length > 0) parts.push(`broken, matching no file: ${flags.broken.map(oneLineText).join(", ")}`);
  if (flags.review.length > 0) parts.push(`for review, their size moved by more than a quarter: ${flags.review.map(oneLineText).join(", ")}`);
  if (parts.length === 0) return null;
  return `Areas: ${parts.join("; ")}. Redraw them with code_graph_area_set or code_graph_area_remove; code_graph_areas lists them.`;
}

/** A repo's graph as last indexed, in a few words, without bringing it forward. */
function indexedLine(projectDir: string, repo: string): string {
  if (hasNoCommit(repoDirOf(projectDir, repo))) return NO_COMMIT_TEXT;
  if (!existsSync(graphDbPath(projectDir, repo))) return "not indexed yet";
  try {
    const db = openGraphDb(projectDir, repo);
    try {
      const layer = layerRow(db, BASE_LAYER);
      if (layer === null) return "not indexed yet";
      const areas = areaLine(areaFlags(db, BASE_LAYER));
      return `indexed at ${layer.commit_sha.slice(0, 12)}: ${layer.files} files, ${layer.symbols} symbols${areas === null ? "" : `. ${areas}`}`;
    } finally {
      db.close();
    }
  } catch {
    return "its graph cannot be read";
  }
}

/** A repo's review mode in a few words: its own, else the workspace's (trustmybot/tmb#216). */
function repoModeText(policy: RepoPolicy, workspaceMode: BranchingStrategy | null): string {
  if (policy.branching_strategy !== undefined) return `${policy.branching_strategy} mode (its own)`;
  return workspaceMode === null ? "no review mode chosen" : `${workspaceMode} mode (the workspace's)`;
}

/** In a workspace: its repos, each with its base branch, review mode and graph, and that work names its repo. */
function workspaceSection(projectDir: string, repos: RepoPolicies, workspaceMode: BranchingStrategy | null): string {
  const names = Object.keys(repos);
  const lines = names.map((name) => {
    const policy = repos[name]!;
    if (policy.git === false) return `- ${oneLineText(name)}: not a repo, tmb does no work in it`;
    if (policy.exempt === true) return `- ${oneLineText(name)}: exempt, tmb does no work in it`;
    return `- ${oneLineText(name)} on \`${oneLineText(policy.base_branch ?? "")}\`, ${repoModeText(policy, workspaceMode)}: ${indexedLine(projectDir, name)}`;
  });
  return (
    `\n\n${PROJECT_MAP_HEADING}\n\nThis project is a workspace of ${names.length} repo${names.length === 1 ? "" : "s"} sharing one record. ` +
    "feature_start, task_start and the graph tools take repo, the repo's name below; with several repos they refuse a call that names none. " +
    "Each repo follows its own review mode, below: a truest repo has no feature branches. " +
    `A task works in its feature branch's repo.\n\n${lines.length === 0 ? `- none found; \`${runningName()} init\` finds them` : lines.join("\n")}`
  );
}
