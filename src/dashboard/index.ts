// The dashboard entry point: a local web server over the project's record. The pages are read from a
// read-only connection; the user's changes to an issue go through the engine's own operations,
// acting as the user, so every rule holds here as it does for an agent or the command line.
// It listens on the loopback address only and answers the API only to its own host name.
import { Database } from "bun:sqlite";
import { get } from "node:http";
import page from "./web/index.html";
import { type ActivityProbe, type Actor, type BotobServiceProvider, openProjectStore, projectDbPath, type RecordReadListener, type RemoteIssueWriter, type SessionWakers, type Store, HUMAN, BUSY_TIMEOUT_MS } from "../engine/index.ts";
import { DEFAULT_PORT, HOST, MAX_BODY_BYTES, fail, failure, RequestGuard } from "./http/index.ts";
import type { ServingBuild } from "./answers/index.ts";
import { GraphReads } from "./graph/index.ts";
import { type ConnectionReader, PullRequestRefresher, RecordQueries, type SubscriptionVendors } from "./record/index.ts";
import { DashboardRoutes, themedPage } from "./routes/index.ts";

export { DEFAULT_PORT } from "./http/index.ts";


export type { OlderBuild, ServingBuild } from "./answers/index.ts";

export type Dashboard = {
  url: string;
  port: number;
  /** Whether a change is being served, or a code graph build or update it started runs. */
  isBusy(): boolean;
  stop(): Promise<void>;
};

export const dashboardUrl = (port: number) => `http://${HOST}:${port}/`;

/** Where the server answers the page as Bun bundled it, for its own use: Bun gives a bundled page's HTML only through a route. */
const BUNDLED_PAGE_PATH = "/bundled-page";

/** The page's HTML as Bun bundled it. It is read through node:http, because Bun's fetch would send the request to a proxy the environment names. */
function bundledPage(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    get({ host: HOST, port, path: BUNDLED_PAGE_PATH, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if (res.statusCode === 200) resolve(body);
        else reject(new Error(`the dashboard's page did not build: HTTP ${res.statusCode} ${body}`));
      });
    }).on("error", reject);
  });
}

/**
 * Serves the dashboard for the project at `projectDir` until stop() is called. Refuses a
 * project with no record, or one this build cannot read, the same way the other entry points do.
 * `remoteIssues` writes the user's change to a mirrored issue on its remote; without it, such a change is refused.
 * `activity` says when a host's agent last did something, for the Live page's stale rule; without it no host can tell.
 * `connections` reads the sessions whose tool server runs on this machine for the project, for the Live page; without it a session is live by its record alone.
 * `sessionWakers` gives a host's command that wakes an idle session, for the user's notice; without it only a session whose host watches a wake file is woken.
 * `subscriptionVendors` names the vendor each host's subscription signs in with, which served a subscription run whose provider is not recorded.
 * `onRecordRead` is told before a page's data is read, so a poll of the remote may refresh the record first.
 * `serving` names the build that serves it, and why it stays on one older than the installed; without it, this build.
 */
export function startDashboard(options: {
  projectDir: string;
  subscriptionVendors: SubscriptionVendors;
  port?: number;
  remoteIssues?: RemoteIssueWriter;
  activity?: ActivityProbe;
  connections?: ConnectionReader;
  sessionWakers?: SessionWakers;
  botobService?: BotobServiceProvider;
  onRecordRead?: RecordReadListener;
  serving?: () => ServingBuild;
}): Dashboard {
  const opened = openProjectStore(options.projectDir, { create: false });
  if (!opened.ok) throw opened.error;
  const store: Store = opened.store;
  const db = new Database(projectDbPath(options.projectDir), { readonly: true });
  db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  const guard = new RequestGuard();
  const graph = new GraphReads(options.projectDir, store, guard);
  const routes = new DashboardRoutes(
    store,
    HUMAN,
    new RecordQueries(db, undefined, undefined, options.subscriptionVendors),
    guard,
    graph,
    new PullRequestRefresher(store, HUMAN, options.projectDir),
    { projectDir: options.projectDir, remoteIssues: options.remoteIssues, activity: options.activity, sessionWakers: options.sessionWakers, botobService: options.botobService },
    options.onRecordRead,
    options.connections,
    options.serving,
  );

  const servePage = async () => {
    try {
      return new Response(themedPage(store, await bundledPage(server.port!)), { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-store" } });
    } catch (error) {
      return failure(error);
    }
  };
  const server: Bun.Server<undefined> = Bun.serve({
    hostname: HOST,
    port: options.port ?? DEFAULT_PORT,
    development: false,
    maxRequestBodySize: MAX_BODY_BYTES,
    routes: { ...routes.table(servePage), [BUNDLED_PAGE_PATH]: page },
    fetch(req) {
      const path = new URL(req.url).pathname;
      return path.startsWith("/api/") ? fail(404, "not_found", `no API at ${path}`) : new Response("Not found", { status: 404 });
    },
  });
  guard.listenOn(server.port!);

  return {
    url: dashboardUrl(server.port!),
    port: server.port!,
    isBusy: () => routes.isChanging || graph.builds.isBuilding || graph.updates.isUpdating,
    async stop() {
      await server.stop(true);
      await graph.updates.close();
      db.close();
      store.close();
    },
  };
}
