// A repo with no code graph. Its first build takes minutes, so no lookup makes it: each says whether a
// build runs or how one is started, as the session start and `tmb doctor` do.
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { baseCommit, HandlerError, runningName } from "../platform/index.ts";
import { BASE_LAYER, graphDbPath, layerRow, openGraphDbReadOnly } from "../graph/index.ts";
import { detectBaseBranch } from "./base-branch.ts";
import { graphProblem, graphUnusable, openUsableGraph } from "./graph-unusable.ts";
import { firstBuildFailureOf, isBuilding, minute } from "./graph-tools-state.ts";
import type { Repo } from "./repos.ts";

/**
 * Whether the repo has no graph, or one with no base layer, looked at without changing the file. False
 * for one that only an ordinary open can read or refuse, such as one of an older schema.
 */
export function lacksBaseGraph(projectDir: string, repo: string | null): boolean {
  if (!existsSync(graphDbPath(projectDir, repo))) return true;
  try {
    const db = openGraphDbReadOnly(projectDir, repo);
    try {
      return layerRow(db, BASE_LAYER) === null;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/** Opens the repo's graph as `openUsableGraph` does, upgraded when it is of an older schema; null, and no file made, when it holds no base layer. */
export function openBuiltGraph(projectDir: string, repo: string | null): Database | null {
  if (!existsSync(graphDbPath(projectDir, repo))) {
    const problem = graphProblem(projectDir, repo);
    if (problem !== null) throw problem;
    return null;
  }
  const db = openUsableGraph(projectDir, repo);
  try {
    if (layerRow(db, BASE_LAYER) !== null) return db;
  } catch (error) {
    db.close();
    throw graphUnusable(projectDir, repo, error);
  }
  db.close();
  return null;
}

/** Whether the repo's base branch has a commit, without which no graph can be built. */
export function baseBranchHasCommit(repo: Repo): boolean {
  const branch = repo.baseBranch ?? (repo.name === null ? detectBaseBranch(repo.dir) : null);
  return branch !== null && baseCommit(repo.dir, branch) !== null;
}

/** Why the last first build of the repo's graph failed and when, as a sentence; "" when none did. */
export function firstBuildFailed(projectDir: string, repo: string | null): string {
  const failed = firstBuildFailureOf(projectDir, repo);
  return failed === null ? "" : `Its last build failed on ${minute(Date.parse(failed.at))}: ${failed.reason.replace(/\s+/g, " ").trim().replace(/\.+$/, "")}.`;
}

/** The command that starts the build. */
export const startsFirstBuild = (projectDir: string): string => `\`${runningName()} init\`, run again in ${projectDir}, starts the build in the background`;

const joined = (...sentences: string[]): string => sentences.filter((sentence) => sentence !== "").join(" ");

/** The refusal of a lookup in a repo with no graph. */
export function noGraph(projectDir: string, repo: string | null): HandlerError {
  const which = repo === null ? "this project" : `the repo ${repo}`;
  return new HandlerError(
    "refused",
    isBuilding(projectDir, repo)
      ? `The code graph of ${which} is being built for the first time, which can take minutes. Read the files directly meanwhile, and look it up again later.`
      : joined(
          `${which[0]!.toUpperCase()}${which.slice(1)} has no code graph, and nothing is building it.`,
          firstBuildFailed(projectDir, repo),
          `The planner asks the user whether to build it now: ${startsFirstBuild(projectDir)}. Read the files directly meanwhile.`,
        ),
  );
}

/** What the planner's session start says of a repo with no graph, after the repo's name. */
export function missingGraphLine(projectDir: string, repo: string | null): string {
  return isBuilding(projectDir, repo)
    ? "its code graph is being built for the first time in the background, which can take minutes. Until it is there its lookups are refused, so read the files directly."
    : joined(
        "it has no code graph, and nothing is building it, so its lookups are refused.",
        firstBuildFailed(projectDir, repo),
        `Ask the user in that answer whether to build it now: ${startsFirstBuild(projectDir)}. Until it is there, read the files directly.`,
      );
}
