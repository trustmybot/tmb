// Reads of the code graph at the base branch, brought forward first as every graph read is. The page
// never sees a task's own changes. In a workspace, `repo` names whose graph; the page shows the repos'
// cards first, read from each graph as last indexed without bringing it forward, so it always names
// one when there are several.
import { existsSync } from "node:fs";
import {
  BASE_LAYER,
  HandlerError,
  baseBranchOf,
  baseCommit,
  baseLayerState,
  graphDbPath,
  type LanguageCount,
  languageCounts,
  layerRow,
  openGraphDbReadOnly,
  openView,
  type Repo,
  resolveRepo,
  type Store,
  workingRepos,
  workspaceRepos,
} from "../../engine/index.ts";
import { CodeGraphView } from "./code-graph.ts";
import { GraphBuilds, repoKey } from "./graph-builds.ts";
import { fail, failure, HttpError, type Json, json, param, type RouteRequest, type RequestGuard } from "../http/index.ts";

/**
 * What GET /api/graph/status answers: the base branch commit the graph is at (null before its first
 * build), whether a read is rebuilding it now and since when (null when none runs), the commit the
 * next or running build is headed to, and whether the next read rebuilds it: the base branch moved,
 * or the graph was built by another reader, resolution strategy, checker or packages.
 */
export type GraphStatus = { commit: string | null; rebuilding: boolean; since: string | null; target: string | null; due: boolean };

/**
 * One working repo of a workspace as its graph was last indexed, for its card on the Code Graph's
 * first screen: `indexed` with the base layer's commit, build time, counts and files per language;
 * `not_indexed` before its graph's first build; `no_commit` when its base branch has no commit yet,
 * so there is nothing to build; `unreadable` with the reason when its graph file cannot be read.
 */
export type RepoGraphCard =
  | { repo: string; state: "indexed"; commit: string; indexedAt: string; files: number; symbols: number; languages: LanguageCount[] }
  | { repo: string; state: "not_indexed" }
  | { repo: string; state: "no_commit" }
  | { repo: string; state: "unreadable"; reason: string };

/**
 * Why a graph read of a repo has no graph to answer from, as its failed answer's `error` names it:
 * its graph is not built, its base branch has no commit, its graph file cannot be read, or the
 * dashboard is building it now.
 */
export type GraphProblem = "not_indexed" | "no_commit" | "unreadable" | "building";

/** How long one status answer serves every Code tab that polls it, so they share one run of git and one open of the graph file. */
export const STATUS_CACHE_MS = 1500;

export class GraphReads {
  private queue: Promise<void> = Promise.resolve();
  /** The commit each repo's graph is being brought to by a read or a build running now, and when it began, by `repoKey` the repo; null when a build's target cannot be read. */
  private readonly rebuilds = new Map<string, { target: string | null; since: string }>();
  /** Each repo's last status read from git and the graph file, by `repoKey` the repo, with when it was read. */
  private readonly statuses = new Map<string, { at: number; status: Omit<GraphStatus, "rebuilding" | "since"> }>();

  constructor(
    private readonly projectDir: string,
    private readonly store: Store,
    private readonly guard: RequestGuard,
    /** How a read opens the graph; a test hands one that holds the rebuild open. */
    private readonly open: typeof openView = openView,
    /** The clock the status cache runs on; a test hands one it moves itself. */
    private readonly now: () => number = Date.now,
    /** The builds the Human starts from the page; a read of a repo being built is refused, never a second build. */
    readonly builds: GraphBuilds = new GraphBuilds(projectDir, store),
  ) {
    builds.attach({
      turn: (start) => this.inTurn(async () => start()),
      started: (repo, since) => this.rebuilds.set(repoKey(repo), { target: this.targetOf(repo), since }),
      ended: (repo) => {
        this.rebuilds.delete(repoKey(repo));
        // The build moved the graph: the next status reads it again.
        this.statuses.delete(repoKey(repo));
      },
    });
  }

  /** Runs `work` in the next turn of the graph reads' queue: one at a time, so two never update one graph. */
  private async inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.queue;
    let done = () => {};
    this.queue = new Promise<void>((resolve) => (done = resolve));
    await turn;
    try {
      return await work();
    } finally {
      done();
    }
  }

  /** The commit a build of `repo` brings its graph to: its base branch's, or null when that cannot be read. */
  private targetOf(repo: Repo): string | null {
    try {
      return baseCommit(repo.dir, baseBranchOf(repo));
    } catch {
      return null;
    }
  }

  /** A route that answers with `handler`'s read of the graph, with the commit and base branch it was read at. */
  route(handler: (graph: CodeGraphView, req: RouteRequest) => unknown): (req: RouteRequest) => Promise<Response> {
    // One graph read at a time, and none while a build takes its graph: two that both find the base moved on would both rebuild it.
    return (req) => this.inTurn(async () => {
      let rebuilding: { key: string; target: string } | null = null;
      let named: string | undefined;
      try {
        this.guard.checkHost(req);
        const repo = param(req, "repo") || undefined;
        named = repo;
        this.refuseWhileBuilding(repo);
        rebuilding = this.rebuildOf(repo);
        if (rebuilding !== null) this.rebuilds.set(rebuilding.key, { target: rebuilding.target, since: new Date(this.now()).toISOString() });
        const view = await this.open(this.projectDir, this.store, { repo });
        try {
          const body = view.db.transaction(() => handler(new CodeGraphView(view.db, view.layer), req)).deferred();
          return body === null ? fail(404, "not_found", "no such path or function in the code graph") : json({ ...(body as Json), commit: view.freshness.commit, baseBranch: view.freshness.baseBranch });
        } finally {
          view.db.close();
        }
      } catch (error) {
        return this.problemAnswer(named, error) ?? failure(error);
      } finally {
        if (rebuilding !== null) this.rebuilds.delete(rebuilding.key);
        // A read may have built the graph: the next status reads it again.
        this.forgetStatus(named);
      }
    });
  }

  /** GET /api/graph/status: answers at once, never queued behind a read that is rebuilding the graph. */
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
    const running = this.rebuilds.get(key);
    const since = running?.since ?? null;
    const at = this.now();
    let kept = this.statuses.get(key);
    if (kept === undefined || at - kept.at >= STATUS_CACHE_MS) {
      const target = baseCommit(repo.dir, baseBranchOf(repo));
      const held = baseLayerState(this.projectDir, this.store, repo, target);
      kept = { at, status: { commit: held?.commit ?? null, target, due: target !== null && held?.current !== true } };
      this.statuses.set(key, kept);
    }
    return { ...kept.status, rebuilding: since !== null, since, target: running?.target ?? kept.status.target };
  }

  /** GET /api/graph/builds: each repo's build started from the page, `idle` when none was; never queued behind a read. */
  buildList(req: RouteRequest): Response {
    try {
      this.guard.checkHost(req);
      return json({ builds: this.builds.list() });
    } catch (error) {
      return failure(error);
    }
  }

  /**
   * GET /api/graph/repo-cards: every working repo of the workspace with its graph as last indexed,
   * none in a project of one repo. It opens each graph file read-only and never brings one forward,
   * so drawing the cards starts no rebuild; a graph that cannot be read gives its card no numbers.
   */
  repoCards(req: RouteRequest): Response {
    try {
      this.guard.checkHost(req);
      const repos = workspaceRepos(this.store);
      return json({ repos: repos === null ? [] : workingRepos(repos).map((name) => this.repoCard(name)) });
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
      return { repo, state: "unreadable", reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /** A repo with no graph yet: `no_commit` when its base branch has nothing to build from, else `not_indexed`. */
  private unbuilt(repo: string): RepoGraphCard {
    return this.hasNoBaseCommit(repo) ? { repo, state: "no_commit" } : { repo, state: "not_indexed" };
  }

  /** Whether the repo `named` has a base branch with no commit on it; false when it cannot say, which the read itself then reports. */
  private hasNoBaseCommit(named: string | undefined): boolean {
    try {
      const repo = resolveRepo(this.store, this.projectDir, named);
      return baseCommit(repo.dir, baseBranchOf(repo)) === null;
    } catch {
      return false;
    }
  }

  /** A read of a repo the dashboard is building now is refused with `building`, so a read never builds it at the same time. */
  private refuseWhileBuilding(named: string | undefined): void {
    let key: string;
    try {
      key = repoKey(resolveRepo(this.store, this.projectDir, named));
    } catch {
      return;
    }
    if (this.builds.busy(key)) throw new HttpError(409, "building", `the code graph of ${named ?? "this project"} is being built; the page shows it when the build ends`);
  }

  /**
   * A failed read's answer when the repo has no graph to read from, as a `GraphProblem` with a
   * sentence that says so; null when the failure is another, which answers as it is.
   */
  private problemAnswer(named: string | undefined, error: unknown): Response | null {
    if (error instanceof HttpError) return null;
    if (error instanceof HandlerError && error.code !== "refused") return null;
    const who = named ?? "this project";
    if (this.hasNoBaseCommit(named)) return fail(409, "no_commit", `${who} has no commit on its base branch yet, so it has no code to build a graph from`);
    let repo: Repo;
    try {
      repo = resolveRepo(this.store, this.projectDir, named);
    } catch {
      return null;
    }
    if (!existsSync(graphDbPath(this.projectDir, repo.name))) return fail(409, "not_indexed", `the code graph of ${who} is not built yet: ${error instanceof Error ? error.message : String(error)}`);
    try {
      const db = openGraphDbReadOnly(this.projectDir, repo.name);
      try {
        if (layerRow(db, BASE_LAYER) === null) return fail(409, "not_indexed", `the code graph of ${who} is not built yet: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        db.close();
      }
    } catch (unreadable) {
      return fail(409, "unreadable", `the code graph of ${who} cannot be read: ${unreadable instanceof Error ? unreadable.message : String(unreadable)}`);
    }
    return null;
  }

  /** Drops the cached status of the repo `named`, or of the only one; a repo that cannot be read has none. */
  private forgetStatus(named: string | undefined): void {
    try {
      this.statuses.delete(repoKey(resolveRepo(this.store, this.projectDir, named)));
    } catch {
      // No such repo: nothing was cached for it.
    }
  }

  /**
   * The rebuild a read is about to run: the repo's base layer is at another commit than the base
   * branch, or was built by another reader, resolution strategy, checker or packages, by the test the
   * read itself makes. Null when the graph is current, or when the repo cannot be read, which the read
   * itself then reports.
   */
  private rebuildOf(named: string | undefined): { key: string; target: string } | null {
    try {
      const repo = resolveRepo(this.store, this.projectDir, named);
      const target = baseCommit(repo.dir, baseBranchOf(repo));
      if (target === null) return null;
      return baseLayerState(this.projectDir, this.store, repo, target)?.current === true ? null : { key: repoKey(repo), target };
    } catch {
      return null;
    }
  }
}
