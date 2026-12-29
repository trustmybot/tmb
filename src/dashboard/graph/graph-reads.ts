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
import type { GraphBuild, GraphBuildList, GraphProblem, GraphReadAt, GraphStatus, GraphUpdateList, RepoGraphCard, RepoGraphCards } from "../answers/index.ts";
import { CodeGraphView } from "./code-graph.ts";
import { GraphBuilds, repoKey } from "./graph-builds.ts";
import { GraphUpdates } from "./graph-updates.ts";
import { fail, failure, HttpError, json, param, type RouteRequest, type RequestGuard } from "../http/index.ts";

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
  route(handler: (graph: CodeGraphView, req: RouteRequest) => object | null, { asksForBuild = true }: { asksForBuild?: boolean } = {}): (req: RouteRequest) => Response {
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
            if (body === null) return fail(404, "not_found", "no such path or function in the code graph");
            const readAt: GraphReadAt = { commit: layerRow(db, BASE_LAYER)!.commit_sha, baseBranch };
            return json({ ...body, ...readAt });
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

  /** GET /api/graph/updates: each repo's last update of its graph here, `idle` when none was. */
  updateList(req: RouteRequest): Response {
    return this.listed(req, () => ({ updates: this.updates.list() }));
  }

  private listed(req: RouteRequest, list: () => GraphBuildList | GraphUpdateList): Response {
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
      const answer: RepoGraphCards = { repos: cards.some((card) => card.state === "not_indexed") ? this.withOldPlaces(cards, names) : cards };
      return json(answer);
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
