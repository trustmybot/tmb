// Reads of the code graph at the base branch, brought forward first as every graph read is. The page
// never sees a task's own changes. In a workspace, `repo` names whose graph; the page shows the list
// of repos first, so it always names one when there are several.
import { baseBranchOf, baseCommit, baseLayerState, openView, type Repo, resolveRepo, type Store } from "../../engine/index.ts";
import { CodeGraphView } from "./code-graph.ts";
import { fail, failure, type Json, json, param, type RouteRequest, type RequestGuard } from "../http/index.ts";

/**
 * What GET /api/graph/status answers: the base branch commit the graph is at (null before its first
 * build), whether a read is rebuilding it now, the commit the next or running build is headed to, and
 * whether the next read rebuilds it: the base branch moved, or the graph was built by another reader,
 * resolution strategy, checker or packages.
 */
export type GraphStatus = { commit: string | null; rebuilding: boolean; target: string | null; due: boolean };

/** How long one status answer serves every Code tab that polls it, so they share one run of git and one open of the graph file. */
export const STATUS_CACHE_MS = 1500;

/** The key a repo's running rebuild is kept under: its name, or "." for the project folder. */
const keyOf = (repo: Repo) => repo.name ?? ".";

export class GraphReads {
  private queue: Promise<void> = Promise.resolve();
  /** The commit each repo's graph is being rebuilt to by a read running now, by `keyOf` the repo. */
  private readonly rebuilds = new Map<string, string>();
  /** Each repo's last status read from git and the graph file, by `keyOf` the repo, with when it was read. */
  private readonly statuses = new Map<string, { at: number; status: Omit<GraphStatus, "rebuilding"> }>();

  constructor(
    private readonly projectDir: string,
    private readonly store: Store,
    private readonly guard: RequestGuard,
    /** How a read opens the graph; a test hands one that holds the rebuild open. */
    private readonly open: typeof openView = openView,
    /** The clock the status cache runs on; a test hands one it moves itself. */
    private readonly now: () => number = Date.now,
  ) {}

  /** A route that answers with `handler`'s read of the graph, with the commit and base branch it was read at. */
  route(handler: (graph: CodeGraphView, req: RouteRequest) => unknown): (req: RouteRequest) => Promise<Response> {
    return async (req) => {
      // One graph read at a time: two that both find the base moved on would both rebuild it.
      const turn = this.queue;
      let done = () => {};
      this.queue = new Promise<void>((resolve) => (done = resolve));
      await turn;
      let rebuilding: { key: string; target: string } | null = null;
      let named: string | undefined;
      try {
        this.guard.checkHost(req);
        const repo = param(req, "repo") || undefined;
        named = repo;
        rebuilding = this.rebuildOf(repo);
        if (rebuilding !== null) this.rebuilds.set(rebuilding.key, rebuilding.target);
        const view = await this.open(this.projectDir, this.store, { repo });
        try {
          const body = view.db.transaction(() => handler(new CodeGraphView(view.db, view.layer), req)).deferred();
          return body === null ? fail(404, "not_found", "no such path or function in the code graph") : json({ ...(body as Json), commit: view.freshness.commit, baseBranch: view.freshness.baseBranch });
        } finally {
          view.db.close();
        }
      } catch (error) {
        return failure(error);
      } finally {
        if (rebuilding !== null) this.rebuilds.delete(rebuilding.key);
        // A read may have built the graph: the next status reads it again.
        this.forgetStatus(named);
        done();
      }
    };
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
    const key = keyOf(repo);
    const running = this.rebuilds.get(key);
    const at = this.now();
    let kept = this.statuses.get(key);
    if (kept === undefined || at - kept.at >= STATUS_CACHE_MS) {
      const target = baseCommit(repo.dir, baseBranchOf(repo));
      const held = baseLayerState(this.projectDir, this.store, repo, target);
      kept = { at, status: { commit: held?.commit ?? null, target, due: target !== null && held?.current !== true } };
      this.statuses.set(key, kept);
    }
    return { ...kept.status, rebuilding: running !== undefined, target: running ?? kept.status.target };
  }

  /** Drops the cached status of the repo `named`, or of the only one; a repo that cannot be read has none. */
  private forgetStatus(named: string | undefined): void {
    try {
      this.statuses.delete(keyOf(resolveRepo(this.store, this.projectDir, named)));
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
      return baseLayerState(this.projectDir, this.store, repo, target)?.current === true ? null : { key: keyOf(repo), target };
    } catch {
      return null;
    }
  }
}
