// The project's layout a new session is told, from the code graph as it was last indexed:
// the base branch's directories, or in a workspace its repos, and the areas and concepts the index flagged.
import { existsSync } from "node:fs";
import { hasNoCommit, runningName } from "../platform/index.ts";
import { type AreaFlags, areaFlags, BASE_LAYER, codeGraphUnavailable, graphDbPath, layerRow, listConcepts, openGraphDb } from "../graph/index.ts";
import { BRANCHING_STRATEGIES, presetLabel, readSettings, repoDirOf, type RepoPolicies, type Settings, WORKFLOW_PRESETS, workspaceRepos } from "../workspace/index.ts";
import type { Store } from "../record/index.ts";

export const PROJECT_MAP_HEADING = "## The project, from the code graph";
export const PROJECT_MAP_MAX_DIRS = 40;
const PROJECT_MAP_DEPTH = 2;
const MAP_SUMMARY_MAX = 120;
/** A repo with no commit has no graph and takes no work until the Human makes its first commit (trustmybot/tmb#464). */
const NO_COMMIT_TEXT = "no commit yet; work starts after its first commit, which the Human makes, and its code graph is built then";

/** Why the session start shows no graph, with the loader's reason and fix; tmb's own work goes on without it. */
const unavailableText = (reason: string): string => `The code graph is unavailable, so this start shows no layout and the code_graph_ tools answer with the reason; tmb's own tools work. ${oneLineText(reason)}.`;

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
  const settings = readSettings(store);
  if (repos !== null) return workspaceSection(projectDir, repos, settings);
  if (hasNoCommit(projectDir)) return `\n\n${PROJECT_MAP_HEADING}\n\nThe project's repo has ${NO_COMMIT_TEXT}.`;
  if (codeGraphUnavailable !== null) return `\n\n${PROJECT_MAP_HEADING}\n\n${unavailableText(codeGraphUnavailable)}`;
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
      const areas = graphFlagLine(db);
      return (
        `\n\n${PROJECT_MAP_HEADING}\n\n${projectStrategyText(settings)} As indexed at ${layer.commit_sha.slice(0, 12)}: ${layer.files} files, ${layer.symbols} symbols. ` +
        `code_graph_map, code_graph_find, code_graph_symbol and code_graph_scope bring the graph to the newest commit first.\n\n${lines.join("\n")}${areas === null ? "" : `\n\n${areas}`}`
      );
    } finally {
      db.close();
    }
  } catch {
    return "";
  }
}

/** The one line on what the base layer's last index flagged, areas and concepts; null when nothing is. */
function graphFlagLine(db: ReturnType<typeof openGraphDb>): string | null {
  const brokenConcepts = listConcepts(db)
    .filter((concept) => concept.status === "broken")
    .map((concept) => concept.name);
  return areaLine(areaFlags(db, BASE_LAYER), brokenConcepts);
}

/**
 * The one line on the areas the last index flagged: files in no area, and areas marked broken or
 * for review, then the concepts the re-check marked broken; null when every file is placed and
 * nothing is marked. The planner redraws areas itself (trustmybot/tmb#465) and rewrites a broken
 * concept's anchors (trustmybot/tmb#310).
 */
export function areaLine(flags: AreaFlags, brokenConcepts: string[]): string | null {
  const parts: string[] = [];
  if (flags.unplaced > 0) parts.push(`${flags.unplaced} file${flags.unplaced === 1 ? " is" : "s are"} in no area`);
  if (flags.broken.length > 0) parts.push(`broken, matching no file: ${flags.broken.map(oneLineText).join(", ")}`);
  if (flags.review.length > 0) parts.push(`for review, their size moved by more than a quarter: ${flags.review.map(oneLineText).join(", ")}`);
  const sentences: string[] = [];
  if (parts.length > 0) sentences.push(`Areas: ${parts.join("; ")}. Redraw them with code_graph_area_set or code_graph_area_remove; code_graph_area_list lists them.`);
  if (brokenConcepts.length > 0) {
    sentences.push(
      `Concepts broken for review: ${brokenConcepts.map(oneLineText).join(", ")}. Rewrite their anchors with code_graph_concept_set; code_graph_concept_list shows why each broke.`,
    );
  }
  return sentences.length === 0 ? null : sentences.join(" ");
}

/** A repo's graph as last indexed, in a few words, without bringing it forward. */
function indexedLine(projectDir: string, repo: string): string {
  if (hasNoCommit(repoDirOf(projectDir, repo))) return NO_COMMIT_TEXT;
  if (codeGraphUnavailable !== null) return "no code graph, as code-graph is unavailable";
  if (!existsSync(graphDbPath(projectDir, repo))) return "not indexed yet";
  try {
    const db = openGraphDb(projectDir, repo);
    try {
      const layer = layerRow(db, BASE_LAYER);
      if (layer === null) return "not indexed yet";
      const areas = graphFlagLine(db);
      return `indexed at ${layer.commit_sha.slice(0, 12)}: ${layer.files} files, ${layer.symbols} symbols${areas === null ? "" : `. ${areas}`}`;
    } finally {
      db.close();
    }
  } catch {
    return "its graph cannot be read";
  }
}

/**
 * A repo's branching strategy in a few words: its preset's label and id, and whether it is the repo's
 * own or the workspace's (trustmybot/tmb#216; 3_WORKFLOW.md, "Where the branching strategy is set").
 */
export function repoStrategyText(settings: Settings, repo: string): string {
  const own = settings.repos?.[repo]?.branching_strategy;
  if (own !== undefined) return `branching strategy ${presetLabel(own)}, its own`;
  const workspace = settings.branching_strategy;
  return workspace === null ? "no branching strategy set" : `branching strategy ${presetLabel(workspace)}, the workspace's`;
}

/** A single-repo project's branching strategy in one sentence: its preset's label and id. */
function projectStrategyText(settings: Settings): string {
  const id = settings.branching_strategy;
  return id === null ? "No branching strategy is set yet." : `The project follows the branching strategy ${presetLabel(id)}.`;
}

/** The labels of the built presets whose branch holds one task, so they have no feature branches. */
const TASK_BRANCH_PRESETS = BRANCHING_STRATEGIES.filter((id) => WORKFLOW_PRESETS[id].branchHolds === "task").map((id) => WORKFLOW_PRESETS[id].name);

/** In a workspace: its repos, each with its base branch, branching strategy and graph, and that work names its repo. */
function workspaceSection(projectDir: string, repos: RepoPolicies, settings: Settings): string {
  const names = Object.keys(repos);
  const lines = names.map((name) => {
    const policy = repos[name]!;
    if (policy.git === false) return `- ${oneLineText(name)}: not a repo, tmb does no work in it`;
    if (policy.exempt === true) return `- ${oneLineText(name)}: exempt, tmb does no work in it`;
    return `- ${oneLineText(name)} on \`${oneLineText(policy.base_branch ?? "")}\`, ${repoStrategyText(settings, name)}: ${indexedLine(projectDir, name)}`;
  });
  return (
    `\n\n${PROJECT_MAP_HEADING}\n\nThis project is a workspace of ${names.length} repo${names.length === 1 ? "" : "s"} sharing one record. ` +
    "feature_start, task_start and the graph tools take repo, the repo's name below; with several repos they refuse a call that names none. " +
    `Each repo follows its own branching strategy, below: a repo on ${TASK_BRANCH_PRESETS.join(" or ")} has no feature branches. ` +
    `A task works in its feature branch's repo.\n\n${lines.length === 0 ? `- none found; \`${runningName()} init\` finds them` : lines.join("\n")}` +
    (codeGraphUnavailable === null ? "" : `\n\n${unavailableText(codeGraphUnavailable)}`)
  );
}
