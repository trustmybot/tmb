// The Issues list's API read, called without a server: its `sync` parameter narrows the issues to
// the local ones or the synced ones, by whether the record holds the issue's address on the remote.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import type { GraphReads } from "../../../src/dashboard/graph/index.ts";
import { type RouteRequest, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { type PullRequestRefresher, RecordQueries } from "../../../src/dashboard/record/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/index.ts";
import type { Actor } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HOST = "127.0.0.1:7477";
const REMOTE = "github.com/acme/shop";
type Route = (req: RouteRequest) => Promise<Response>;

let record: TestRecord;
let db: Database;
let issues: Route;
let local: string;
let synced: string;

beforeEach(() => {
  record = openRecord();
  const { store } = record;
  local = store.createIssue(HUMAN, { title: "Only in the record", body: "" });
  synced = store.mirror.createMirrored(SYNCER, "issue", { title: "On the remote", body: "", repo_id: store.registerRepo(HUMAN, null), state: "open", remote: REMOTE, remote_id: "I5", remote_url: `https://${REMOTE}/issues/5` });
  db = new Database(record.path, { readonly: true });
  const guard = new RequestGuard();
  guard.listenOn(7477);
  const none = { refresh: () => undefined, route: () => () => new Response(null) };
  const routes = new DashboardRoutes(store, HUMAN, new RecordQueries(db), guard, none as unknown as GraphReads, none as unknown as PullRequestRefresher, { projectDir: record.dir });
  issues = (routes.table(null) as unknown as Record<string, Route>)["/api/issues"]!;
});

afterEach(() => {
  db.close();
  record.close();
});

async function read(query: string): Promise<{ status: number; body: unknown }> {
  const res = await issues(Object.assign(new Request(`http://${HOST}/api/issues${query}`, { headers: { host: HOST } }), { params: {} }));
  return { status: res.status, body: await res.json() };
}

const ids = async (query: string) => ((await read(query)).body as Array<{ id: string }>).map((issue) => issue.id).sort();

test("the read answers every issue when it names no sync status", async () => {
  expect(await ids("")).toEqual([local, synced].sort());
  expect(await ids("?sync=")).toEqual([local, synced].sort());
});

test("sync=local answers only the issues with no address on the remote, and sync=synced only those with one", async () => {
  expect(await ids("?sync=local")).toEqual([local]);
  expect(await ids("?sync=synced")).toEqual([synced]);
});

test("a sync status that is none of them is refused, naming the ones there are", async () => {
  const refused = await read("?sync=pending");
  expect(refused.status).toBe(400);
  expect(JSON.stringify(refused.body)).toContain('sync must be one of local, synced, got \\"pending\\"');
});

test("the status comes from the issue's address on the remote: the record's issues have no column for it", () => {
  const columns = (db.query("PRAGMA table_info(issues)").all() as Array<{ name: string }>).map((column) => column.name);
  expect(columns).toContain("remote_url");
  expect(columns.filter((name) => /sync/i.test(name))).toEqual([]);
});
