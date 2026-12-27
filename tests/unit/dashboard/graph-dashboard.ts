// The dashboard's graph routes over a test's record, with builds the test ends by hand: no child
// process runs and no code is indexed.
import { type BuildRunner, childIndexer, GraphBuilds, GraphReads, GraphUpdates, type UpdateRunner } from "../../../src/dashboard/graph/index.ts";
import { HOST, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/routes.ts";
import type { TestRecord } from "../../lib/record.ts";

const PORT = 4323;
export const SELF = ["/bin/tmb"];

type Ended = { exitCode: number; stdout?: string; stderr?: string };

/** A build runner the test ends by hand: each call is recorded with its command and folder, and waits for `end`. */
export function heldRunner() {
  const calls: { command: readonly string[]; cwd: string; end: (result: Ended) => void }[] = [];
  let started = () => {};
  const runner: BuildRunner = (command, cwd) =>
    new Promise((resolve) => {
      calls.push({ command, cwd, end: ({ exitCode, stdout = "", stderr = "" }) => resolve({ exitCode, stdout, stderr }) });
      started();
    });
  const nextStart = () => new Promise<void>((resolve) => (started = resolve));
  /** The repo each build so far was of, in the order they ran. */
  const repos = () => calls.map(({ command }) => command[command.indexOf("--repo") + 1]);
  return { runner, calls, nextStart, repos };
}

/** The exit and answer of a run that built `repo`. */
export const built = (repo: string) => ({ exitCode: 0, stdout: JSON.stringify([{ repo, files: 1 }]) });

export type BuildNow = { repo: string; state: string; since?: string; endedAt?: string; reason?: string; target?: string | null };

export function graphDashboard({ dir, store }: TestRecord, runner: BuildRunner, now?: () => number, updateRunner: UpdateRunner = () => { throw new Error("this test starts no update"); }) {
  const guard = new RequestGuard();
  guard.listenOn(PORT);
  const updates = new GraphUpdates(dir, store, updateRunner, () => SELF, now);
  const reads = new GraphReads(dir, store, guard, new GraphBuilds(dir, store, childIndexer(dir, runner, () => SELF), now), now, updates);
  const routes = new DashboardRoutes(store, { kind: "human" }, {} as never, guard, reads, {} as never, {} as never).table(null);
  const request = (route: string, init: RequestInit = {}) =>
    Object.assign(new Request(`http://${HOST}:${PORT}${route}`, { ...init, headers: { host: `${HOST}:${PORT}`, ...(init.headers as Record<string, string>) } }), { params: {} });
  const get = async (route: string) => {
    const [pathname] = route.split("?") as [keyof typeof routes];
    return (routes[pathname] as (req: Request) => Response | Promise<Response>)(request(route));
  };
  const postTo = (route: "/api/graph/build" | "/api/graph/update" | "/api/graph/update/stop", body: unknown, token: string = guard.token) =>
    routes[route].POST(request(route, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-tmb-token": token } }));
  const post = (body: unknown, token?: string) => postTo("/api/graph/build", body, token);
  const buildsNow = async () => ((await (await get("/api/graph/builds")).json()) as { builds: BuildNow[] }).builds;
  const buildOf = async (repo: string) => (await buildsNow()).find((b) => b.repo === repo)!;
  return { get, post, postTo, buildsNow, buildOf, updates };
}
