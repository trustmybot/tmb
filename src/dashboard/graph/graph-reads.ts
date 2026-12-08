// Reads of the code graph at the base branch, brought forward first as every graph read is. The page
// never sees a task's own changes. In a workspace, `repo` names whose graph; the page shows the list
// of repos first, so it always names one when there are several.
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { BASE_LAYER, baseBranchOf, baseCommit, EXTRACTOR_VERSION, graphDbPath, openView, type Repo, resolveRepo, type Store } from "../../engine/index.ts";
import { CodeGraphView } from "./code-graph.ts";
import { fail, failure, type Json, json, param, type RouteRequest, type RequestGuard } from "../http/index.ts";

/**
 * What GET /api/graph/status answers: the base branch commit the graph is at (null before its first
 * build), whether a read is rebuilding it now, and the commit the next or running build is headed to.
 */
export type GraphStatus = { commit: string | null; rebuilding: boolean; target: string | null };

/** The key a repo's running rebuild is kept under: its name, or "." for the project folder. */
const keyOf = (repo: Repo) => repo.name ?? ".";

/** The base layer the graph file holds now, or null when it holds none; read only, so it never waits on a build. */
function heldLayer(projectDir: string, repo: Repo): { commit: string; extractor: number } | null {
  const file = graphDbPath(projectDir, repo.name);
  if (!existsSync(file)) return null;
  const db = new Database(file, { readonly: true });
  try {
    return (db.query("SELECT commit_sha AS 'commit', extractor FROM layers WHERE layer = ?").get(BASE_LAYER) as { commit: string; extractor: number } | null) ?? null;
  } catch {
    // A graph file made but never built has no layers table yet.
    return null;
  } finally {
    db.close();
  }
}

export class GraphReads {
  private queue: Promise<void> = Promise.resolve();
  /** The commit each repo's graph is being rebuilt to by a read running now, by `keyOf` the repo. */
  private readonly rebuilds = new Map<string, string>();

  constructor(
    private readonly projectDir: string,
    private readonly store: Store,
    private readonly guard: RequestGuard,
    /** How a read opens the graph; a test hands one that holds the rebuild open. */
    private readonly open: typeof openView = openView,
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
      try {
        this.guard.checkHost(req);
        const repo = param(req, "repo") || undefined;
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
    const running = this.rebuilds.get(keyOf(repo));
    const held = heldLayer(this.projectDir, repo);
    return { commit: held?.commit ?? null, rebuilding: running !== undefined, target: running ?? baseCommit(repo.dir, baseBranchOf(repo)) };
  }

  /**
   * The rebuild a read is about to run: the repo's base layer is at another commit than the base
   * branch, or was built by another reader. Null when the graph is current, or when the repo cannot
   * be read, which the read itself then reports.
   */
  private rebuildOf(named: string | undefined): { key: string; target: string } | null {
    try {
      const repo = resolveRepo(this.store, this.projectDir, named);
      const held = heldLayer(this.projectDir, repo);
      const target = baseCommit(repo.dir, baseBranchOf(repo));
      if (target === null) return null;
      return held === null || held.commit !== target || held.extractor !== EXTRACTOR_VERSION ? { key: keyOf(repo), target } : null;
    } catch {
      return null;
    }
  }
}
