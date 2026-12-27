// The project's layout a new session is told, from the code graph as it was last indexed:
// the base branch's directories, or in a workspace its repos, and the areas and concepts the index flagged.
import { existsSync } from "node:fs";
import { hasNoCommit, runningName } from "../platform/index.ts";
import { type AreaFlags, BASE_LAYER, graphDbPath, layerRow, openGraphDb } from "../graph/index.ts";
import { readSettings, repoDirOf, repoOfRow, type RepoPolicies, type Settings, workspaceRepos } from "../workspace/index.ts";
import type { Store } from "../record/index.ts";
import { type NotCompared, notCompared } from "./compared-commits.ts";
import { firstLines } from "./first-lines.ts";
import { knowledgeFlags } from "./knowledge-renewal.ts";
import { oneLineText } from "./one-line-text.ts";

export { oneLineText };

export const PROJECT_MAP_HEADING = "## The project, from the code graph";
export const PROJECT_MAP_MAX_DIRS = 40;
export const BROKEN_CONCEPTS_MAX = 10;
const PROJECT_MAP_DEPTH = 2;
const MAP_SUMMARY_MAX = 120;
/** A repo with no commit has no graph and takes no work until the user makes its first commit (trustmybot/tmb#464). */
const NO_COMMIT_TEXT = "no commit yet; work starts after its first commit, which the user makes, and `tmb init` run again then builds its code graph";

const shorten = (text: string): string => (text.length <= MAP_SUMMARY_MAX ? text : `${text.slice(0, MAP_SUMMARY_MAX - 1)}…`);

/**
 * The base branch's directories as the graph last indexed them, without bringing it forward:
 * session start must stay fast, and code_graph_map answers from the newest commit. Empty when the
 * project has no graph yet or it cannot be read.
 */
export function projectMapSection(projectDir: string, store: Store, maxDirs: number): string {
  return projectMapAt(projectDir, store).section(maxDirs);
}

/** The section at any number of directories, and what is left to compare in each repo that has something left. */
export type ProjectMap = { readonly section: (maxDirs: number) => string; readonly notCompared: readonly NotCompared[] };

/** projectMapSection at any number of directories, with the graph and each repo's git read once for all of them. */
export function projectMapAt(projectDir: string, store: Store): ProjectMap {
  const repos = workspaceRepos(store);
  const settings = readSettings(store);
  if (repos !== null) return workspaceMap(projectDir, store, repos, settings);
  if (hasNoCommit(projectDir)) return whole(`\n\n${PROJECT_MAP_HEADING}\n\nThe project's repo has ${NO_COMMIT_TEXT}.`);
  if (!existsSync(graphDbPath(projectDir))) return whole("");
  try {
    const db = openGraphDb(projectDir);
    try {
      const layer = layerRow(db, BASE_LAYER);
      if (layer === null) return whole("");
      const dirs = db
        .query("SELECT path, summary, file_count FROM dirs WHERE layer = ? AND depth <= ? ORDER BY depth, path")
        .all(BASE_LAYER, PROJECT_MAP_DEPTH) as { path: string; summary: string; file_count: number }[];
      const total = (db.query("SELECT count(*) AS n FROM dirs WHERE layer = ?").get(BASE_LAYER) as { n: number }).n;
      const first = firstLines(dirs, (dir) => {
        const summary = dir.summary ? `: ${shorten(oneLineText(dir.summary))}` : "";
        return `- ${dir.path === "." ? "./" : `${oneLineText(dir.path)}/`} (${dir.file_count} files)${summary}`;
      });
      const areas = graphFlagLine(db);
      const left = notCompared(db, store, repoOfRow(store, projectDir, { repo: null }));
      const knowledge = [areas, left?.line ?? null].filter((line) => line !== null).map((line) => `\n\n${line}`);
      const section = (maxDirs: number) => {
        const lines = first(maxDirs);
        if (total > lines.length) lines.push(`- …and ${total - lines.length} more directories; code_graph_map shows them.`);
        return (
          `\n\n${PROJECT_MAP_HEADING}\n\nAs indexed at ${layer.commit_sha.slice(0, 12)}: ${layer.files} files, ${layer.symbols} symbols. ` +
          `code_graph_map, code_graph_find, code_graph_symbol and code_graph_scope bring the graph to the newest commit first.\n\n${lines.join("\n")}${knowledge.join("")}`
        );
      };
      return { section, notCompared: left === null ? [] : [left] };
    } finally {
      db.close();
    }
  } catch {
    return whole("");
  }
}

/** A section that is the same at every size, with nothing left to compare. */
const whole = (section: string): ProjectMap => ({ section: () => section, notCompared: [] });

/** The one line on what the base layer's last index flagged, areas and concepts; null when nothing is. */
function graphFlagLine(db: ReturnType<typeof openGraphDb>): string | null {
  const { areas, brokenConcepts } = knowledgeFlags(db);
  return areaLine(areas, brokenConcepts);
}

/**
 * The one line on the areas the last index flagged: files in no area, and areas marked broken or
 * for review, then the concepts the re-check marked broken; null when every file is placed and
 * nothing is marked. The planner places files (trustmybot/tmb#465) and updates marked entries itself.
 */
export function areaLine(flags: AreaFlags, brokenConcepts: string[]): string | null {
  const parts: string[] = [];
  if (flags.unplaced > 0) parts.push(`${flags.unplaced} file${flags.unplaced === 1 ? " is" : "s are"} in no area`);
  if (flags.broken.length > 0) parts.push(`broken, matching no file: ${flags.broken.map(oneLineText).join(", ")}`);
  if (flags.review.length > 0) parts.push(`for review, their size moved by more than a quarter: ${flags.review.map(oneLineText).join(", ")}`);
  const sentences: string[] = [];
  if (parts.length > 0) sentences.push(`Areas: ${parts.join("; ")}.`);
  if (flags.unplaced > 0) sentences.push("Place the files yourself with code_graph_area_set; code_graph_area_list lists them.");
  if (brokenConcepts.length > 0) {
    const named = brokenConcepts.slice(0, BROKEN_CONCEPTS_MAX).map(oneLineText).join(", ");
    const unnamed = brokenConcepts.length - BROKEN_CONCEPTS_MAX;
    const more = unnamed > 0 ? `, and ${unnamed} more, which code_graph_concept_list has` : "";
    sentences.push(`Concepts broken for review: ${named}${more}.`);
  }
  if (flags.broken.length + flags.review.length + brokenConcepts.length > 0) {
    sentences.push("Update the marked ones of your own area yourself, with the tmb-code-graph-knowledge skill; you may do so without asking the user.");
  }
  return sentences.length === 0 ? null : sentences.join(" ");
}

/** A repo's graph as last indexed, in a few words, without bringing it forward, and what is left to compare with it. */
function indexedLine(projectDir: string, store: Store, repo: string): { indexed: string; left: NotCompared | null } {
  const only = (indexed: string) => ({ indexed, left: null });
  if (hasNoCommit(repoDirOf(projectDir, repo))) return only(NO_COMMIT_TEXT);
  if (!existsSync(graphDbPath(projectDir, repo))) return only("not indexed yet");
  try {
    const db = openGraphDb(projectDir, repo);
    try {
      const layer = layerRow(db, BASE_LAYER);
      if (layer === null) return only("not indexed yet");
      const areas = graphFlagLine(db);
      const indexed = `indexed at ${layer.commit_sha.slice(0, 12)}: ${layer.files} files, ${layer.symbols} symbols${areas === null ? "" : `. ${areas}`}`;
      return { indexed, left: notCompared(db, store, repoOfRow(store, projectDir, { repo })) };
    } finally {
      db.close();
    }
  } catch {
    return only("its graph cannot be read");
  }
}

/** In a workspace: its repos, each with its base branch and graph, and that work names its repo. */
function workspaceMap(projectDir: string, store: Store, repos: RepoPolicies, settings: Settings): ProjectMap {
  const names = Object.keys(repos);
  const allLeft: NotCompared[] = [];
  const lines = names.map((name) => {
    const policy = repos[name]!;
    if (policy.git === false) return `- ${oneLineText(name)}: not a repo, tmb does no work in it`;
    if (policy.exempt === true) return `- ${oneLineText(name)}: exempt, tmb does no work in it`;
    const { indexed, left } = indexedLine(projectDir, store, name);
    if (left !== null) allLeft.push(left);
    const ending = left === null ? "" : `${indexed.endsWith(".") ? "" : "."} ${left.line}`;
    return `- ${oneLineText(name)} on \`${oneLineText(policy.base_branch ?? "")}\`: ${indexed}${ending}`;
  });
  const section =
    `\n\n${PROJECT_MAP_HEADING}\n\nThis project is a workspace of ${names.length} repo${names.length === 1 ? "" : "s"} sharing one record. ` +
    "feature_start, task_start and the graph tools take repo, the repo's name below; with several repos they refuse a call that names none. " +
    `A task works in its feature branch's repo.\n\n${lines.length === 0 ? `- none found; \`${runningName()} init\` finds them` : lines.join("\n")}`;
  return { section: () => section, notCompared: allLeft };
}
