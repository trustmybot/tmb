// Reads of the code graph at the base branch, each answered at once from the graph as last built. No
// read builds: one that finds its graph missing or behind the base branch asks the builds for one,
// but for the areas and the concepts, which ask for none. The build runs in a process of its own, and the page reads again when it ends. The page never sees a
// task's own changes. In a workspace, `repo` names whose graph; the page shows the repos' cards first,
// so it always names one when there are several.
import { existsSync } from "node:fs";
import path from "node:path";
import {
  BASE_LAYER,
  baseBranchOf,
  baseCommit,
  baseLayerState,
  graphDbPath,
  graphProblem,
  type LanguageCount,
  languageCounts,
  layerRow,
  openGraphDbReadOnly,
  oldGraphs,
  type Repo,
  resolveRepo,
  type Store,
  workingRepos,
  workspaceRepos,
} from "../../engine/index.ts";
import { CodeGraphView } from "./code-graph.ts";
import { type GraphBuild, GraphBuilds, repoKey } from "./graph-builds.ts";
import { GraphUpdates } from "./graph-updates.ts";
import { fail, failure, HttpError, type Json, json, param, type RouteRequest, type RequestGuard } from "../http/index.ts";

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

/**
 * Why a graph read of a repo has no graph to answer from, as its failed answer's `error` names it:
 * its graph is not built and its last build failed, its base branch has no commit, its graph file
 * cannot be read, or its build is queued or running, which the answer's `build` holds.
 */
export type GraphProblem = "not_indexed" | "no_commit" | "unreadable" | "building";

/** How long one status answer serves every Code tab that polls it, so they share one run of git and one open of the graph file. */
export const STATUS_CACHE_MS = 1500;

export class GraphReads {
  /** Each repo's last status read from git and the graph file, by `repoKey` the repo, with when it was read and the build it was read after. */
  private readonly statuses = new Map<string, { at: number; build: GraphBuild | undefined; status: Omit<GraphStatus, "rebuilding" | "since"> }>();

  constructor(
    private readonly projectDir: string,
    private readonly store: Store,
    private readonly guard: RequestGuard,
    readonly builds: GraphBuilds = new GraphBuilds(projectDir, store),
    /** The clock the status cache runs on; a test hands one it moves itself. */
    private readonly now: () => number = Date.now,
    readonly updates: GraphUpdates = new GraphUpdates(projectDir, store),
  ) {}

  /**
   * A route that answers with `handler`'s read of the graph as last built, with the commit and base
   * branch it was read at. A graph behind the base branch still answers, and its build is asked for,
   * unless `asksForBuild` is false: such a read starts none, also of a repo with no graph.
   */
  route(handler: (graph: CodeGraphView, req: RouteRequest) => unknown, { asksForBuild = true }: { asksForBuild?: boolean } = {}): (req: RouteRequest) => Response {
    return (req) => {
      try {
        this.guard.checkHost(req);
        const named = param(req, "repo") || undefined;
        const repo = resolveRepo(this.store, this.projectDir, named);
        const who = named ?? "this project";
        const baseBranch = baseBranchOf(repo);
        const target = baseCommit(repo.dir, baseBranch);
        if (target === null) throw problem("no_commit", `${who} has no commit on its base branch yet, so it has no code to build a graph from`);
        const db = this.openBuilt(repo, who);
        if (db === null) return this.unbuiltAnswer(repo, who, target, asksForBuild);
        try {
          if (asksForBuild && baseLayerState(this.projectDir, this.store, repo, target)?.current !== true) this.builds.forRead(repo, target, true);
          return db.transaction(() => {
            const body = handler(new CodeGraphView(db, BASE_LAYER), req);
            return body === null ? fail(404, "not_found", "no such path or function in the code graph") : json({ ...(body as Json), commit: layerRow(db, BASE_LAYER)!.commit_sha, baseBranch });
          }).deferred();
        } finally {
          db.close();
        }
      } catch (error) {
        return failure(error);
      }
    };
  }

  /**
   * The graph of `repo` open to read; null when it holds no built graph this tmb reads as it is, so a
   * build must make or upgrade it. A file no build can use is a problem.
   */
  private openBuilt(repo: Repo, who: string): ReturnType<typeof openGraphDbReadOnly> | null {
    if (!existsSync(graphDbPath(this.projectDir, repo.name))) return null;
    let db: ReturnType<typeof openGraphDbReadOnly> | undefined;
    try {
      db = openGraphDbReadOnly(this.projectDir, repo.name);
      if (layerRow(db, BASE_LAYER) !== null) return db;
    } catch {
      const unusable = graphProblem(this.projectDir, repo.name);
      if (unusable !== null) throw problem("unreadable", `the code graph of ${who} cannot be read: ${unusable.message}`);
    }
    db?.close();
    return null;
  }

  /** A read of a repo with no graph to answer from: the build it waits for, or why the last one left none. */
  private unbuiltAnswer(repo: Repo, who: string, target: string, asksForBuild: boolean): Response {
    const known = this.builds.of(repoKey(repo));
    const underWay = known?.state === "queued" || known?.state === "running" ? known : null;
    const build = asksForBuild ? this.builds.forRead(repo, target, false) : underWay;
    if (build !== null) return fail(409, "building" satisfies GraphProblem, `the code graph of ${who} is being built; the page shows it when the build ends`, { build });
    const last = this.builds.of(repoKey(repo));
    return fail(409, "not_indexed" satisfies GraphProblem, `the code graph of ${who} is not built yet${last?.state === "failed" ? `: ${last.reason}` : ""}`);
  }

  /** GET /api/graph/status: the graph's commit and whether a build of it runs. */
  status(req: RouteRequest): Response {
    try {
      this.guard.checkHost(req);
      return json(this.statusOf(param(req, "repo") || undefined));
    } catch (error) {
      return failure(error);
    }
  }

  private statusOf(named: string | undefined): GraphStatus {
    const repo = resolveRepo(this.store, this.projectDir, named);
    const key = repoKey(repo);
    const build = this.builds.of(key);
    const running = build?.state === "running" ? build : null;
    const at = this.now();
    let kept = this.statuses.get(key);
    // A build that started or ended since moved the graph, or is about to.
    if (kept === undefined || kept.build !== build || at - kept.at >= STATUS_CACHE_MS) {
      const target = baseCommit(repo.dir, baseBranchOf(repo));
      const held = baseLayerState(this.projectDir, this.store, repo, target);
      kept = { at, build, status: { commit: held?.commit ?? null, target, due: target !== null && held?.current !== true } };
      this.statuses.set(key, kept);
    }
    return { ...kept.status, rebuilding: running !== null, since: running?.since ?? null, target: running?.target ?? kept.status.target };
  }

  /** GET /api/graph/builds: each repo's last build here, whoever asked for it, `idle` when none was. */
  buildList(req: RouteRequest): Response {
    return this.listed(req, () => ({ builds: this.builds.list() }));
  }

  /** GET /api/graph/updates: each repo's last update of its areas and concepts here, `idle` when none was. */
  updateList(req: RouteRequest): Response {
    return this.listed(req, () => ({ updates: this.updates.list() }));
  }

  private listed(req: RouteRequest, list: () => Json): Response {
    try {
      this.guard.checkHost(req);
      return json(list());
    } catch (error) {
      return failure(error);
    }
  }

  /**
   * GET /api/graph/repo-cards: every working repo of the workspace with its graph as last indexed,
   * none in a project of one repo. It opens each graph file read-only and asks for no build, so
   * drawing the cards starts none; a graph that cannot be read gives its card no numbers.
   */
  repoCards(req: RouteRequest): Response {
    try {
      this.guard.checkHost(req);
      const repos = workspaceRepos(this.store);
      const names = repos === null ? [] : workingRepos(repos);
      const cards = names.map((name) => this.repoCard(name));
      return json({ repos: cards.some((card) => card.state === "not_indexed") ? this.withOldPlaces(cards, names) : cards });
    } catch (error) {
      return failure(error);
    }
  }

  private repoCard(repo: string): RepoGraphCard {
    if (!existsSync(graphDbPath(this.projectDir, repo))) return this.unbuilt(repo);
    try {
      const db = openGraphDbReadOnly(this.projectDir, repo);
      try {
        return db.transaction((): RepoGraphCard => {
          const layer = layerRow(db, BASE_LAYER);
          if (layer === null) return this.unbuilt(repo);
          return { repo, state: "indexed", commit: layer.commit_sha, indexedAt: layer.built_at, files: layer.files, symbols: layer.symbols, languages: languageCounts(db, BASE_LAYER) };
        }).deferred();
      } finally {
        db.close();
      }
    } catch (error) {
      if (graphProblem(this.projectDir, repo) === null) return this.unbuilt(repo);
      return { repo, state: "unreadable", reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /** A repo with no graph this tmb reads as it is: `no_commit` when its base branch has nothing to build from, else `not_indexed`. */
  private unbuilt(repo: string): RepoGraphCard {
    return this.hasNoBaseCommit(repo) ? { repo, state: "no_commit" } : { repo, state: "not_indexed" };
  }

  /** The cards with each repo not indexed told apart when an earlier tmb's graph of it is still at the old place, which is only looked for. */
  private withOldPlaces(cards: readonly RepoGraphCard[], names: readonly string[]): RepoGraphCard[] {
    const files = new Map(oldGraphs(this.projectDir, names).map((old) => [old.repo, path.relative(this.projectDir, old.file)]));
    return cards.map((card) => {
      const file = files.get(card.repo);
      return card.state === "not_indexed" && file !== undefined ? { repo: card.repo, state: "old_place", file } : card;
    });
  }

  /** Whether the repo `named` has a base branch with no commit on it; false when it cannot say, which a read of it then reports. */
  private hasNoBaseCommit(named: string): boolean {
    try {
      const repo = resolveRepo(this.store, this.projectDir, named);
      return baseCommit(repo.dir, baseBranchOf(repo)) === null;
    } catch {
      return false;
    }
  }
}

const problem = (code: GraphProblem, message: string) => new HttpError(409, code, message);
