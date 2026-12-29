// What the code graph's status, builds and updates answer, and a repo's card.
import type { LanguageCount } from "./graph.ts";

/** GET /api/graph/repos: the workspace's working repos, none in a project of one repo. */
export type RepoList = { repos: string[] };

/**
 * What GET /api/graph/status answers: the base branch commit the graph is at (null before its first
 * build), whether a build of it runs now and since when (null when none runs), the commit the next or
 * running build is headed to, and whether the next read asks for a build: the base branch moved,
 * or the graph was built by another reader, resolution strategy, checker or packages.
 */
export type GraphStatus = { commit: string | null; rebuilding: boolean; since: string | null; target: string | null; due: boolean };

/**
 * One working repo of a workspace as its graph was last indexed, for its card on the Code Graph's
 * first screen: `indexed` with the base layer's commit, build time, counts and files per language;
 * `not_indexed` before its graph's first build; `old_place` when it has none but an earlier tmb's graph
 * is at `file`, in the project's own folder, which no read answers from; `no_commit` when its base branch has no commit yet,
 * so there is nothing to build; `unreadable` with the reason when its graph file cannot be read.
 */
export type RepoGraphCard =
  | { repo: string; state: "indexed"; commit: string; indexedAt: string; files: number; symbols: number; languages: LanguageCount[] }
  | { repo: string; state: "not_indexed" }
  | { repo: string; state: "old_place"; file: string }
  | { repo: string; state: "no_commit" }
  | { repo: string; state: "unreadable"; reason: string };

/** GET /api/graph/repo-cards. */
export type RepoGraphCards = { repos: RepoGraphCard[] };

/**
 * Why a graph read of a repo has no graph to answer from, as its failed answer's `error` names it:
 * its graph is not built and its last build failed, its base branch has no commit, its graph file
 * cannot be read, or its build is queued or running, which the answer's `build` holds.
 */
export type GraphProblem = "not_indexed" | "no_commit" | "unreadable" | "building";

/**
 * One repo's build as GET /api/graph/builds answers it: `idle` when the dashboard started none,
 * `queued` behind another, `running` since when and to which commit (null when it cannot be read), `succeeded` or `failed` when it ended, a failure
 * with the build's last output lines as its reason. `repo` is null in a project of one repo.
 */
export type GraphBuild =
  | { repo: string | null; state: "idle" }
  | { repo: string | null; state: "queued"; since: string; rebuild: boolean }
  | { repo: string | null; state: "running"; since: string; rebuild: boolean; target: string | null }
  | { repo: string | null; state: "succeeded"; endedAt: string }
  | { repo: string | null; state: "failed"; endedAt: string; reason: string };

/** A build queued or running, which a second request for its repo joins. */
export type ActiveBuild = Extract<GraphBuild, { state: "queued" | "running" }>;

/** GET /api/graph/builds. */
export type GraphBuildList = { builds: GraphBuild[] };

/** One repo of what POST /api/graph/build answers: the build it started, or why it started none. */
export type BuildAnswer = { repo: string | null; started: boolean; state: GraphBuild["state"]; message: string };

export type BuildAnswers = { builds: BuildAnswer[] };

/** An area or a concept that commits made outdated: why, and the changed files that caused it. */
export type OutdatedEntry = { name: string; reason: string; files: readonly string[] };

/** How an update ended, as `tmb index` tells it. An update compares no commits, so `outdatedBefore` counts every entry the graph marks; `reason` says why it failed. */
export type UpdateOutcome = {
  state: "done" | "failed" | "stopped";
  compared: { from: string | null; to: string } | null;
  areas: readonly OutdatedEntry[];
  concepts: readonly OutdatedEntry[];
  inOtherAreas: number;
  outdatedBefore: number;
  newFiles: readonly string[];
  newFilesInOtherAreas: number;
  reason: string | null;
};

/**
 * One repo's update as GET /api/graph/updates answers it: `idle` when this dashboard started none, `running`
 * with whether it was told to stop, or `ended` with the command's outcome.
 * `repo` is null in a project of one repo.
 */
export type GraphUpdate =
  | { repo: string | null; state: "idle" }
  | { repo: string | null; state: "running"; since: string; stopping: boolean }
  | { repo: string | null; state: "ended"; endedAt: string; outcome: UpdateOutcome };

/** GET /api/graph/updates. */
export type GraphUpdateList = { updates: GraphUpdate[] };

/** POST /api/graph/update: the update it started, or joined when one of the repo ran. */
export type UpdateAnswer = { repo: string | null; started: boolean; state: "running"; message: string };

/** POST /api/graph/update/stop. */
export type StopAnswer = { repo: string | null; stopping: true; message: string };
