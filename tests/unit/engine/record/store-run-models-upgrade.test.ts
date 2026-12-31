// Schema version 48: an ended run whose `model` holds the short name its start asked for gets the exact model
// its cost shows did most of its work, or none, and keeps the short name in `requested_model`; every other run stays.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { EventLog } from "../../../../src/engine/record/event-log.ts";
import { type Store, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, SCHEMA_VERSION, runStep } from "../../../../src/engine/record/schema.ts";
import { besidesUsage, dbPath, peek, PLANNER, snapshot, useStoreFixture, WORKER, storeUsageOfEvents } from "../../../lib/store-fixtures.ts";
import { openedStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const START = "2026-12-01T00:00:00.000Z";
const END = "2026-12-01T00:20:00.000Z";
const usage = (model: string, outputTokens: number) => ({ model, inputTokens: 900, outputTokens, cacheReadTokens: 5, cacheWriteTokens: 5 });

type OldRun = { model: string | null; requested?: string; cost?: unknown; open?: boolean; effort?: Record<string, string> };

/** A record as the steps up to `version` make it, holding `runs`, each opened with its model as an older tmb wrote it, then ended unless open; gives their ids. */
function recordAt(version: number, runs: OldRun[]): string[] {
  const db = new Database(dbPath, { create: true });
  try {
    for (const step of SCHEMA_STEPS.slice(0, version)) runStep(db, step);
    db.run(`PRAGMA user_version = ${version}`);
    const log = new EventLog(db);
    const ids = runs.map(({ model, requested, cost, open, effort }) => {
      const id = log.create(PLANNER, "run", { role: "worker", started_at: START, model, ...effort, ...(requested === undefined ? {} : { requested_model: requested }) });
      const measured = cost === undefined ? {} : { cost, amount: { lines: [], missing: [] }, usage_source: "transcript", tool_calls: 3 };
      if (open !== true) log.update(WORKER, "run", id, { ended_at: END, outcome: "finished", ...measured });
      else if (cost !== undefined) log.update(WORKER, "run", id, measured);
      return id;
    });
    storeUsageOfEvents(db);
    return ids;
  } finally {
    db.close();
  }
}

function open(): Store {
  return (store = openedStore(openStore(dbPath, { create: false })));
}

type EventRow = { id: string; record_id: string; type: string; data: string; actor_kind: string; actor_source: string | null; at: string };
const readEvents = () => peek((db) => db.query("SELECT * FROM events ORDER BY id").all() as EventRow[]);
const readRuns = () => peek((db) => db.query("SELECT * FROM runs ORDER BY id").all() as Record<string, unknown>[]);

/** Upgrades a record holding this one run, and gives its model and requested model. */
function upgraded(run: OldRun): { model: string | null; requestedModel: string | null } {
  const [id] = recordAt(47, [run]);
  const { model, requestedModel } = open().getRun(id!)!;
  return { model, requestedModel };
}

describe("an ended run with a short name", () => {
  test("gets the model with the most output tokens, never <synthetic>, and keeps the short name as requested", () => {
    const cost = [usage("<synthetic>", 9000), usage("claude-haiku-4-5", 10), usage("claude-opus-5-5", 400)];
    expect(upgraded({ model: "opus", cost })).toEqual({ model: "claude-opus-5-5", requestedModel: "opus" });
  });

  test("gets the first model by name on a tie of output tokens", () => {
    expect(upgraded({ model: "opus", cost: [usage("claude-b", 7), usage("claude-a", 7)] })).toEqual({ model: "claude-a", requestedModel: "opus" });
  });

  test("gets the model a flat cost names", () => {
    expect(upgraded({ model: "sonnet", cost: { tokens_in: 4, tokens_out: 2, model: "claude-sonnet-5" } })).toEqual({ model: "claude-sonnet-5", requestedModel: "sonnet" });
  });

  test("keeps the requested model it already holds", () => {
    expect(upgraded({ model: "opus", requested: "best", cost: [usage("claude-opus-5-5", 4)] })).toEqual({ model: "claude-opus-5-5", requestedModel: "best" });
  });

  test.each([
    ["no cost", undefined],
    ["an empty cost", []],
    ["only a synthetic entry", [usage("<synthetic>", 0)]],
    ["a flat cost that names no model", { tokens_in: 4, tokens_out: 2 }],
    ["a cost that names its main model by a short name", [usage("haiku", 50), usage("claude-sonnet-5", 1)]],
  ])("gets no model with %s, and keeps the short name as requested", (_, cost) => {
    expect(upgraded({ model: "haiku", ...(cost === undefined ? {} : { cost }) })).toEqual({ model: null, requestedModel: "haiku" });
  });
});

test("only the ended runs with a short name change, only in their two model columns, by one event each, and a rebuild agrees", () => {
  const cost = [usage("claude-opus-5-5", 400)];
  const changed = recordAt(47, [
    ...["opus", "sonnet", "haiku", "fable"].map((model) => ({ model, cost })),
    { model: "claude-sonnet-5-5", cost },
    { model: "gpt-6.2-sol", requested: "opus", cost },
    { model: null, requested: "opus", cost },
    { model: "opus", cost, open: true },
  ]).slice(0, 4);
  const before = { runs: readRuns(), events: readEvents() };
  const s = open();

  expect(readRuns()).toEqual(before.runs.map((run) => (changed.includes(run.id as string) ? { ...besidesUsage(run), model: "claude-opus-5-5", requested_model: run.model, host_report: null, missing_requests: null, billing: null, provider: null } : { ...besidesUsage(run), host_report: null, missing_requests: null, billing: null, provider: null })));
  const events = readEvents();
  expect(events.slice(0, before.events.length)).toEqual(before.events);
  expect(events.slice(before.events.length).map((event) => [event.record_id, event.type, event.actor_kind, event.actor_source, event.at, JSON.parse(event.data)])).toEqual(
    changed.map((id, i) => [id, "updated", "tmb", "upgrade", END, { model: "claude-opus-5-5", requested_model: before.runs[i]!.model }]),
  );

  const rows = peek(snapshot);
  s.rebuildProjections();
  expect(peek(snapshot)).toEqual(rows);
});

test("a rebuild keeps an emptied model empty, and opening the upgraded record again writes nothing", () => {
  recordAt(47, [{ model: "opus" }, { model: "sonnet", cost: [usage("claude-sonnet-5", 4)] }]);
  open().rebuildProjections();
  expect(readRuns().map((run) => [run.model, run.requested_model])).toEqual([[null, "opus"], ["claude-sonnet-5", "sonnet"]]);
  store!.close();

  expect(peek((db) => db.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  const read = () => ({ rows: peek(snapshot), events: readEvents() });
  const before = read();
  open();
  expect(read()).toEqual(before);
});

// Version 46 was published in a dev build before failed_checks and the run models had their steps, so records hold it.
test.each([
  [45, { effort: "high" }],
  [46, { effort: "high", effort_source: "asked" }],
])("a v%i record opens at the current version with an empty failed_checks table, the exact run model, and its effort kept with a source, and a rebuild agrees", (version, effort) => {
  const [id] = recordAt(version, [{ model: "opus", cost: [usage("claude-opus-5-5", 400)], effort }]);
  const columns = (table: string) => peek((db) => (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name));
  expect(columns("failed_checks")).toEqual([]);
  expect(columns("runs").includes("effort_source")).toBe(version === 46);

  const s = open();
  expect(peek((db) => db.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expect(columns("failed_checks")).toContain("failures");
  expect(peek((db) => db.query("SELECT * FROM failed_checks").all())).toEqual([]);
  // The step to 46 runs once: it marks a v45 record's effort, and never touches the source a v46 record holds.
  expect(s.getRun(id!)).toMatchObject({ model: "claude-opus-5-5", requestedModel: "opus", effort: "high", effortSource: version === 46 ? "asked" : "transcript" });
  const rows = peek(snapshot);
  s.rebuildProjections();
  expect(peek(snapshot)).toEqual(rows);
});
