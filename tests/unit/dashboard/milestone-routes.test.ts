// The Milestones pages' routes, called without a server: make, edit, close and reopen a local
// milestone as the Human, with the page's token, refused when it moved on since the page read it.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import type { GraphReads } from "../../../src/dashboard/graph/index.ts";
import { type RouteRequest, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { type PullRequestRefresher, RecordQueries } from "../../../src/dashboard/record/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const HOST = "127.0.0.1:7477";
type MilestoneRow = ReturnType<RecordQueries["milestones"]>[number];
type MilestoneDetail = NonNullable<ReturnType<RecordQueries["milestoneDetail"]>>;
type Route = (req: RouteRequest) => Promise<Response>;

let record: TestRecord;
let store: Store;
let db: Database;
let guard: RequestGuard;
let table: Record<string, Route | { POST: Route }>;

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  db = new Database(record.path, { readonly: true });
  guard = new RequestGuard();
  guard.listenOn(7477);
  const none = { refresh: () => undefined, route: () => () => new Response(null) };
  const routes = new DashboardRoutes(store, HUMAN, new RecordQueries(db), guard, none as unknown as GraphReads, none as unknown as PullRequestRefresher, { projectDir: record.dir });
  table = routes.table(null) as unknown as typeof table;
});

afterEach(() => {
  db.close();
  record.close();
});

async function post(route: string, id: string, body: Record<string, unknown>, token = guard.token): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers = { host: HOST, "content-type": "application/json", "x-tmb-token": token };
  const req = Object.assign(new Request(`http://${HOST}${route}`, { method: "POST", headers, body: JSON.stringify(body) }), { params: { id } });
  const res = await (table[route] as { POST: Route }).POST(req);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function read<T>(route: string, id = ""): Promise<T> {
  const req = Object.assign(new Request(`http://${HOST}${route}`, { headers: { host: HOST } }), { params: { id } });
  return (await (await (table[route] as Route)(req)).json()) as T;
}

const list = () => read<MilestoneRow[]>("/api/milestones");
const detail = async (id: string) => (await read<MilestoneDetail>("/api/milestones/:id", id)).milestone;
const mirror = (title: string) => {
  const syncer: Actor = { kind: "tmb", source: "syncer" };
  return store.mirror.createMirrored(syncer, "milestone", { title, state: "open", repo_id: store.registerRepo(syncer, null), remote: "github.com/acme/shop", remote_id: `M_${title}` });
};

test("the Human makes, edits, closes and reopens a milestone, each from the updated_at the page read", async () => {
  expect((await post("/api/milestones/new", "", { title: "v1", description: "First" })).status).toBe(200);
  const [made] = await list();
  expect(made).toMatchObject({ title: "v1", description: "First", state: "open", mirrored: false, updated_at: expect.any(String) });
  const id = made!.id;
  const steps = [
    ["edit", { title: "v2", description: "" }, { title: "v2", description: "" }],
    ["close", {}, { state: "closed" }],
    ["reopen", {}, { state: "open" }],
  ] as const;
  for (const [step, body, after] of steps) {
    const { updated_at } = await detail(id);
    expect((await post(`/api/milestones/:id/${step}`, id, { ...body, updated_at })).status).toBe(200);
    expect(await detail(id)).toMatchObject(after);
  }
  expect(store.history(id).map((event) => event.actor.kind)).toEqual(["human", "human", "human", "human"]);
});

test("a due date is given by the reads, and set, changed and cleared by the routes", async () => {
  expect((await post("/api/milestones/new", "", { title: "v1", due_on: "2027-01-18" })).status).toBe(200);
  const [made] = await list();
  expect(made!.due_on).toBe("2027-01-18");
  const { id } = made!;
  const edit = async (due_on: string) => post("/api/milestones/:id/edit", id, { due_on, updated_at: (await detail(id)).updated_at });
  expect((await edit("2027-02-01")).status).toBe(200);
  expect((await detail(id)).due_on).toBe("2027-02-01");
  expect(await edit("2027-02-30")).toMatchObject({ status: 400, body: { message: expect.stringContaining("YYYY-MM-DD") } });
  expect((await detail(id)).due_on).toBe("2027-02-01");
  expect((await edit("")).status).toBe(200);
  expect((await detail(id)).due_on).toBeNull();
});

test("a change without the page's token, without updated_at or with an old one writes nothing", async () => {
  await post("/api/milestones/new", "", { title: "v1" });
  const { id, updated_at } = (await list())[0]!;
  const newest = store.newestEventId();
  expect((await post("/api/milestones/new", "", { title: "v2" }, "wrong")).status).toBe(403);
  for (const step of ["edit", "close", "reopen"]) {
    const route = `/api/milestones/:id/${step}`;
    expect((await post(route, id, { title: "v2", updated_at }, "wrong")).status).toBe(403);
    expect((await post(route, id, { title: "v2" })).status).toBe(400);
    expect(await post(route, id, { title: "v2", updated_at: "2020-01-01T00:00:00.000Z" })).toMatchObject({ status: 409, body: { error: "stale" } });
    expect((await post(route, "01KA0000000000000000000000", { title: "v2", updated_at })).status).toBe(404);
  }
  expect(store.newestEventId()).toBe(newest);
});

test("the reads say which milestone is mirrored, and its change is refused as one to make on the remote", async () => {
  const id = mirror("v1");
  expect((await list())[0]!.mirrored).toBe(true);
  const { updated_at, mirrored } = await detail(id);
  expect(mirrored).toBe(true);
  const refused = await post("/api/milestones/:id/close", id, { updated_at });
  expect(refused).toMatchObject({ status: 409, body: { error: "refused" } });
  expect(refused.body.message).toContain("change it there");
  expect((await detail(id)).state).toBe("open");
});

test("an issue's change still needs the updated_at of the issue", async () => {
  const id = store.createIssue(HUMAN, { title: "Goal" });
  expect(await post("/api/issues/:id/close", id, {})).toMatchObject({ status: 400, body: { message: "send the issue's updated_at as the page read it" } });
  expect(await post("/api/issues/:id/close", id, { updated_at: "2020-01-01T00:00:00.000Z" })).toMatchObject({ status: 409, body: { error: "stale" } });
  expect((await post("/api/issues/:id/close", id, { updated_at: store.getIssue(id)!.updatedAt })).status).toBe(200);
});
