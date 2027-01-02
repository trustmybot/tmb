// Schema version 86: what a provider itself reports of each request it served is one row, joined with the request by its id. Writing one
// makes no event, and a rebuild leaves the rows alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type NewModelRequest, type NewRequestReport, openStore, type RequestConditions, type Store } from "../../../../src/engine/record/index.ts";
import { SCHEMA_VERSION } from "../../../../src/engine/record/schema.ts";
import { openedStore } from "../../../lib/record.ts";
import { allStoredEvents, dbPath, downgradeRequestReportsToV85, HUMAN, openTestStore, peek, PLANNER, raw, useStoreFixture, WORKER } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const MODEL = "qwen/qwen4-35b-a3b-20261203";
const THROUGH: RequestConditions = { host: "claude-code", provider: "openrouter", billing: "api" };

function run(s: Store): string {
  const taskId = s.appendTask(PLANNER, { issueId: s.createIssue(HUMAN, { title: "Goal" }), title: "Work" });
  return s.appendRun(WORKER, { taskId, role: "worker" });
}
const request = (id: string): NewModelRequest => ({
  id, model: "qwen/qwen4-35b-a3b", last: "2026-12-31T10:00:05.000Z",
  request: { firstUsedAt: "2026-12-31T10:00:00.000Z", tier: null, region: null, promptOver: null, promptUpTo: null, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
});
const full = (runId: string, requestId = "gen-1"): Required<NewRequestReport> => ({
  runId, provider: "openrouter", requestId, providerRequestId: `at-provider-${requestId}`, servedBy: "Morph", model: MODEL, upstreamId: "up-1", tier: "flex", region: "global", costUsd: 0.5,
  inputTokens: 1_000, outputTokens: 200, reasoningTokens: 50, cacheReadTokens: 0, firstTokenMs: 310, generationMs: 2_000, finishReason: "stop", nativeFinishReason: "end",
  quantization: "fp8", attempts: 1, madeAt: "2026-12-31T10:00:00.123Z", details: { api_type: "completions", is_byok: false },
});
const rows = () => peek((db) => db.query("SELECT * FROM request_reports ORDER BY request_id").all());

describe("a report", () => {
  test("is read as it was written, and what it does not say is null", () => {
    const s = (store = openTestStore());
    const id = run(s);
    s.requestReports.record(full(id));
    s.requestReports.record({ runId: id, provider: "openrouter", requestId: "msg_0", providerRequestId: "gen-0" });
    const [bare, whole] = s.requestReports.reportsOf(id);
    expect(whole).toEqual(full(id));
    const { runId, provider, requestId, providerRequestId, ...fields } = bare!;
    expect([runId, provider, requestId, providerRequestId]).toEqual([id, "openrouter", "msg_0", "gen-0"]);
    expect(new Set(Object.values(fields))).toEqual(new Set([null]));
    expect(s.requestReports.reportsOf(run(s))).toEqual([]);
  });

  test("written again replaces what it says and keeps the rest, a zero being said", () => {
    const s = (store = openTestStore());
    const id = run(s);
    s.requestReports.record(full(id));
    s.requestReports.record({ runId: id, provider: "openrouter", requestId: "gen-1", providerRequestId: "gen-1-again", costUsd: 0, servedBy: null, quantization: "unknown", details: { is_byok: true, api_type: null, router: "x" } });
    expect(s.requestReports.reportsOf(id)).toEqual([{ ...full(id), providerRequestId: "gen-1-again", costUsd: 0, quantization: "unknown", details: { api_type: "completions", is_byok: true, router: "x" } }]);
    s.requestReports.record({ runId: id, provider: "openrouter", requestId: "gen-1", providerRequestId: "gen-1" });
    expect(s.requestReports.reportsOf(id)[0]).toMatchObject({ costUsd: 0, details: { router: "x" } });
  });

  test("keeps nothing that names an account, an app, a workspace or a user, at any depth", () => {
    const s = (store = openTestStore());
    const id = run(s);
    const secret = "names-someone";
    const named = { app_id: secret, external_user: secret, workspace_id: secret, creator_user_id: secret, creatorId: secret, origin: secret, http_referer: secret, account: { id: secret } };
    s.requestReports.record({ ...full(id), details: { ...named, session_id: "s", api_type: "completions", provider_responses: [{ ...named, endpoint_id: "e", status: 200 }] } });
    expect(JSON.stringify(rows())).not.toContain(secret);
    expect(s.requestReports.reportsOf(id)[0]!.details).toEqual({ session_id: "s", api_type: "completions", provider_responses: [{ endpoint_id: "e", status: 200 }] });
  });

  test("of no run, with a blank id or with no time is refused, and nothing is written", () => {
    const s = (store = openTestStore());
    const id = run(s);
    expect(() => s.requestReports.record(full("nobody"))).toThrow("no run nobody");
    expect(() => s.requestReports.record(full(id, " "))).toThrow("requestId must not be blank");
    expect(() => s.requestReports.record({ ...full(id), providerRequestId: " " })).toThrow("providerRequestId must not be blank");
    expect(() => s.requestReports.record({ ...full(id), madeAt: "soon" })).toThrow("must be a time");
    expect(rows()).toEqual([]);
  });
});

test("a run's real cost counts the requests that have one", () => {
  const s = (store = openTestStore());
  const [id, other] = [run(s), run(s)];
  expect(s.requestReports.realCostOf(id)).toEqual({ costUsd: null, requests: 0 });
  s.requestReports.record({ ...full(id, "gen-1"), costUsd: 0.5 });
  s.requestReports.record({ ...full(id, "gen-2"), costUsd: 0.25 });
  s.requestReports.record({ ...full(id, "gen-3"), costUsd: 0 });
  s.requestReports.record({ ...full(id, "gen-4"), costUsd: null });
  s.requestReports.record({ ...full(other, "gen-5"), costUsd: 9 });
  expect(s.requestReports.realCostOf(id)).toEqual({ costUsd: 0.75, requests: 3 });
});

test("the ids with no report yet are named once each, in their order", () => {
  const s = (store = openTestStore());
  const packed = `msg_${"0".repeat(23)}1`;
  s.requestReports.record(full(run(s), "gen-2"));
  s.requestReports.record(full(run(s), packed));
  expect(s.requestReports.withoutReport("openrouter", ["gen-3", "gen-2", packed, "gen-1", "gen-3"])).toEqual(["gen-3", "gen-1"]);
  expect(s.requestReports.withoutReport("another", ["gen-2"])).toEqual(["gen-2"]);
  expect(s.requestReports.withoutReport("openrouter", [])).toEqual([]);
});

test("a report joins the request held by its request id, whatever its provider calls it, kept as text or as bytes, whichever run holds it", () => {
  const s = (store = openTestStore());
  const [id, inner] = [run(s), run(s)];
  const packed = `msg_${"0".repeat(23)}1`;
  s.modelRequests.record({ of: "run", id }, THROUGH, [request("gen-1"), request(packed), request("gen-9")]);
  s.modelRequests.record({ of: "run", id: inner }, THROUGH, [request("gen-2")]);
  for (const [i, requestId] of ["gen-1", packed, "gen-2", "gen-3"].entries()) s.requestReports.record({ ...full(id, requestId), madeAt: `2026-12-31T10:00:0${i}.000Z` });
  const joined = s.requestReports.joinedReportsOf(id);
  expect(joined.map(({ report }) => report.providerRequestId)).toEqual(["gen-1", packed, "gen-2", "gen-3"].map((requestId) => full(id, requestId).providerRequestId));
  expect(joined.map(({ report, held }) => [report.requestId, held?.owner.id ?? null, held?.request.id ?? null])).toEqual([["gen-1", id, "gen-1"], [packed, id, packed], ["gen-2", inner, "gen-2"], ["gen-3", null, null]]);
  expect(joined[0]!.held!.request).toEqual(s.modelRequests.requestsOf({ of: "run", id }).find((held) => held.id === "gen-1")!);
  const inSql = peek((db) => db.query("SELECT count(*) AS n FROM request_reports p CROSS JOIN request_sources s JOIN model_requests r ON r.source_id = s.id AND r.request_id = p.request_id").get());
  expect(inSql).toEqual({ n: 3 });
});

test("writing one makes no event, and a rebuild leaves the rows and finds the dated model again", () => {
  const s = (store = openTestStore());
  const id = run(s);
  const before = peek((db) => allStoredEvents(db));
  s.requestReports.record(full(id));
  expect(peek((db) => allStoredEvents(db))).toEqual(before);
  const held = rows();
  expect(s.models.get(MODEL)).not.toBeNull();
  raw("DELETE FROM models");
  s.rebuildProjections();
  expect(rows()).toEqual(held);
  expect(s.models.get(MODEL)).not.toBeNull();
  expect(peek((db) => db.query("PRAGMA foreign_key_check").all())).toEqual([]);
});

test("a version 85 record upgrades with every row kept, and takes reports", () => {
  const s = (store = openTestStore());
  const id = run(s);
  s.modelRequests.record({ of: "run", id }, THROUGH, [request("gen-1")]);
  s.close();
  const db = new Database(dbPath);
  downgradeRequestReportsToV85(db);
  db.run("PRAGMA user_version = 85");
  const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'meta' ORDER BY name").all() as { name: string }[]).map(({ name }) => name);
  const everyRow = (from: Database) => Object.fromEntries(tables.map((name) => [name, from.query(`SELECT * FROM ${name}`).all()]));
  const before = everyRow(db);
  db.close();
  const after = (store = openedStore(openStore(dbPath, { create: false })));
  expect(peek((opened) => opened.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expect(peek(everyRow)).toEqual(before);
  expect(rows()).toEqual([]);
  after.requestReports.record(full(id));
  expect(after.requestReports.joinedReportsOf(id)[0]!.held!.owner).toEqual({ of: "run", id });
});
