// The dashboard's reads of a page's data tell the syncer first and wait for its poll only briefly:
// a slow or failing poll never holds up or fails the page. The open page's own check for new data
// starts a poll that is due and never waits; what never comes from the remote tells no one.
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import type { GraphReads } from "../../../src/dashboard/graph/index.ts";
import { type RouteRequest, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { type PullRequestRefresher, RecordQueries } from "../../../src/dashboard/record/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/index.ts";
import type { Actor, RecordReadListener, Store } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PORT = 7477;
/** How long a read of a page's data waits for the poll, as the page shows it: the engine's RECORD_READ_WAIT_MS. */
const RECORD_READ_WAIT_MS = 1_500;
let record: TestRecord;
let store: Store;
let db: Database;

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  db = new Database(record.path, { readonly: true });
});

afterEach(() => {
  db.close();
  record.close();
});

/** The dashboard's routes over the record, with `onRecordRead` as the command line would hand it; `get` reads one. */
function routesWith(onRecordRead?: RecordReadListener) {
  const guard = new RequestGuard();
  guard.listenOn(PORT);
  const none = { refresh: () => undefined, route: () => () => new Response(null) };
  const routes = new DashboardRoutes(store, HUMAN, new RecordQueries(db), guard, none as unknown as GraphReads, none as unknown as PullRequestRefresher, { projectDir: record.dir }, onRecordRead);
  const table = routes.table(null) as unknown as Record<string, (req: RouteRequest) => Response | Promise<Response>>;
  const origin = `http://127.0.0.1:${PORT}`;
  const headers = { host: `127.0.0.1:${PORT}` };
  const get = async (route: string) => await table[route]!(Object.assign(new Request(`${origin}${route}`, { headers }), { params: {} }));
  const post = async (route: string, body: Record<string, unknown>, params: Record<string, string> = {}) => {
    const request = new Request(`${origin}${route}`, { method: "POST", headers: { ...headers, origin, "content-type": "application/json", "x-tmb-token": guard.token }, body: JSON.stringify(body) });
    return await (table[route] as unknown as { POST: (req: RouteRequest) => Promise<Response> }).POST(Object.assign(request, { params }));
  };
  return Object.assign(get, { post });
}

test("the user's issue and note that are queued for GitHub each start a poll and wait for none; with nothing queued, none starts", async () => {
  let told = 0;
  const { post } = routesWith(() => {
    told += 1;
    return new Promise<void>(() => {});
  });
  expect((await post("/api/issues/new", { title: "Local" })).status).toBe(200);
  expect(told).toBe(0);
  spawnSync("git", ["init", "-q", record.dir]);
  spawnSync("git", ["-C", record.dir, "remote", "add", "origin", "https://github.com/o/r.git"]);
  record.set("sync", { issues: { direction: "bidirectional", push: ["issues", "notes"] } });
  const started = Date.now();
  const made = (await (await post("/api/issues/new", { title: "Posted" })).json()) as { id: string };
  expect(told).toBe(1);
  expect((await post("/api/issues/:id/comment", { body: "A thought" }, { id: made.id })).status).toBe(200);
  expect(told).toBe(2);
  expect(Date.now() - started).toBeLessThan(RECORD_READ_WAIT_MS);
});

test("the user's edit of an issue that is queued for GitHub starts a poll, also one merged over an older read, and so does a reopen", async () => {
  let told = 0;
  const { post } = routesWith(() => {
    told += 1;
    return new Promise<void>(() => {});
  });
  const older = (await (await post("/api/issues/new", { title: "Local", body: "First" })).json()) as { id: string; updatedAt: string };
  spawnSync("git", ["init", "-q", record.dir]);
  spawnSync("git", ["-C", record.dir, "remote", "add", "origin", "https://github.com/o/r.git"]);
  record.set("sync", { issues: { direction: "bidirectional", push: ["issues"] } });
  const params = { id: older.id };
  const now = () => store.getIssue(older.id)!.updatedAt;
  expect(told).toBe(0);

  expect((await post("/api/issues/:id/edit", { title: "Renamed", updated_at: now() }, params)).status).toBe(200);
  expect(told).toBe(1);
  expect(now()).not.toBe(older.updatedAt);
  expect((await post("/api/issues/:id/edit", { body: "Second", base: { body: "First" }, updated_at: older.updatedAt }, params)).status).toBe(200);
  expect(told).toBe(2);
  expect((await post("/api/issues/:id/close", { updated_at: now() }, params)).status).toBe(200);
  expect(told).toBe(2);
  expect((await post("/api/issues/:id/reopen", { updated_at: now() }, params)).status).toBe(200);
  expect(told).toBe(3);
});

test("a read of a page's data tells the syncer first, and reads what its poll brought in", async () => {
  const told: string[] = [];
  const get = routesWith(async (projectDir) => {
    told.push(projectDir);
    store.createIssue({ kind: "agent", role: "planner", host: "host-a" }, { title: "From the remote" });
  });
  const issues = (await (await get("/api/issues")).json()) as { title: string }[];
  expect(told).toEqual([record.dir]);
  expect(issues.map((issue) => issue.title)).toEqual(["From the remote"]);
  for (const route of ["/api/summary", "/api/tasks", "/api/pull-requests", "/api/runs"]) expect((await get(route)).status).toBe(200);
  expect(told).toHaveLength(5);
});

test("a slow poll holds a page's data up only briefly, and the page's check for new data not at all", async () => {
  let told = 0;
  let finish: () => void = () => {};
  const get = routesWith(() => {
    told += 1;
    return new Promise<void>((resolve) => {
      finish = resolve;
    });
  });
  try {
    const started = Date.now();
    expect((await get("/api/issues")).status).toBe(200);
    const waited = Date.now() - started;
    expect(waited).toBeGreaterThanOrEqual(RECORD_READ_WAIT_MS - 100);
    expect(waited).toBeLessThan(RECORD_READ_WAIT_MS + 1_000);
    const checked = Date.now();
    expect((await get("/api/version")).status).toBe(200);
    expect(Date.now() - checked).toBeLessThan(RECORD_READ_WAIT_MS / 2);
    expect(told).toBe(2);
  } finally {
    finish();
  }
});

test("a poll that fails, or a listener that throws, never fails the page", async () => {
  const rejected = routesWith(() => Promise.reject(new Error("offline")));
  expect((await rejected("/api/issues")).status).toBe(200);
  expect((await rejected("/api/version")).status).toBe(200);
  const thrown = routesWith(() => {
    throw new Error("no syncer");
  });
  expect((await thrown("/api/issues")).status).toBe(200);
  expect((await thrown("/api/version")).status).toBe(200);
});

test("the page's token tells no one, and with no listener every read answers from the record", async () => {
  let told = 0;
  const get = routesWith(() => void (told += 1));
  expect((await get("/api/token")).status).toBe(200);
  expect(told).toBe(0);
  const alone = routesWith();
  expect((await alone("/api/issues")).status).toBe(200);
  expect((await alone("/api/version")).status).toBe(200);
});
