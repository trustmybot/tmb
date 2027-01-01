// Schema version 61: a run keeps what the host tmb started for it reported in `host_report`. The report fills only
// the columns the host's hooks and transcript left empty, and an older record opens with none on every run.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type HostProcess, type HostRunReading, SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { expectEveryRequestAsCost } from "../../../lib/model-requests.ts";
import { besidesUsage, dbPath, downgradeRunHostReportToV60, openTestStore, peek, PLANNER, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  if (store !== undefined) expectEveryRequestAsCost(store);
  store?.close();
  store = undefined;
});

const TMB = { kind: "tmb", source: "lifecycle" } as const;
const ENDED: HostProcess = { exitCode: 0, signal: null };
const TOKENS = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheWriteTokens: 2 };

function reading(over: Partial<HostRunReading> = {}, report: Partial<HostRunReading["report"]> = {}): HostRunReading {
  return {
    report: {
      hostSessionId: "s-1",
      vendorReportedCost: { amount: 0.5, currency: "USD" },
      isError: false,
      error: null,
      ...report,
    },
    answer: "done",
    model: "model-a",
    provider: null,
    usage: [{ model: "model-a", ...TOKENS }],
    tools: { toolCalls: 1, tools: { shell: { calls: 1, resultChars: 4 } } },
    nestedTools: null,
    ...over,
  };
}

const endedRun = (s: Store, end: Partial<Parameters<Store["endRun"]>[2]> = {}) => {
  const id = s.appendRun(PLANNER, { role: "worker" });
  s.endRun(PLANNER, id, { outcome: "stopped", ...end });
  return id;
};

describe("what a host reported of a run", () => {
  test("fills the columns its hooks left empty, and only the cost it names is kept, also of a report an older tmb wrote whole", () => {
    const s = (store = openTestStore());
    const id = endedRun(s);
    s.setHostReport(TMB, id, reading(), ENDED);
    expect(s.getRun(id)).toMatchObject({ model: "model-a", cost: [{ model: "model-a", ...TOKENS }], usageSource: "host_report", toolCalls: 1, tools: { shell: { calls: 1, resultChars: 4 } }, stopCause: null });
    expect(s.getRun(id)!.amount).not.toBeNull();
    const held = () => peek((db) => (db.query("SELECT host_report FROM runs WHERE id = ?").get(id) as { host_report: string | null }).host_report);
    expect(held()).toBe('{"vendorReportedCost":{"amount":0.5,"currency":"USD"}}');
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
    const whole = { ...reading().report, exitCode: 0, turns: 2 };
    s["log"].update(TMB, "run", id, { host_report: { ...whole, vendorReportedCost: null } });
    expect(held()).toBeNull();
    s["log"].update(TMB, "run", id, { host_report: whole });
    expect(held()).toBe('{"vendorReportedCost":{"amount":0.5,"currency":"USD"}}');
  });

  test("a report that says nothing new and names no cost writes nothing", () => {
    const s = (store = openTestStore());
    const id = endedRun(s, { outcome: "finished" });
    const events = () => peek((db) => db.query("SELECT count(*) AS n FROM events").get());
    const before = events();
    s.setHostReport(TMB, id, reading({ model: null, usage: null, tools: null }, { vendorReportedCost: null }), ENDED);
    expect(events()).toEqual(before);
  });

  test("leaves what the transcript gave, and adds only the calls made inside another tool's call", () => {
    const s = (store = openTestStore());
    const cost = [{ model: "model-b", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }];
    const id = endedRun(s, { cost, model: "model-b", usage: { usageSource: "transcript", toolCalls: 1, tools: { exec: { calls: 1, resultChars: 9 } } } });
    s.setHostReport(TMB, id, reading({ nestedTools: { toolCalls: 2, tools: { exec: { calls: 1, resultChars: 1 }, shell: { calls: 1, resultChars: 4 } } } }), ENDED);
    expect(s.getRun(id)).toMatchObject({ model: "model-b", cost, usageSource: "transcript", toolCalls: 3, tools: { exec: { calls: 2, resultChars: 10 }, shell: { calls: 1, resultChars: 4 } } });
  });

  test("tokens of a host that names no model go to the model the run ran on, and to none while that is not known", () => {
    const s = (store = openTestStore());
    const unnamed = reading({ model: null, usage: [{ model: null, ...TOKENS }] });
    const known = endedRun(s, { model: "model-c" });
    s.setHostReport(TMB, known, unnamed, ENDED);
    expect(s.getRun(known)).toMatchObject({ model: "model-c", cost: [{ model: "model-c", ...TOKENS }], usageSource: "host_report" });
    const unknown = endedRun(s);
    s.setHostReport(TMB, unknown, unnamed, ENDED);
    expect(s.getRun(unknown)).toMatchObject({ model: null, cost: null });
  });

  test("a run on a local model holds one entry, whichever models its host's report or transcript named", () => {
    const s = (store = openTestStore());
    const named = [{ model: "model-a", ...TOKENS }, { model: "model-b", ...TOKENS }];
    const summed = [{ model: "local-m", inputTokens: 20, outputTokens: 10, cacheReadTokens: 6, cacheWriteTokens: 4, lastUsedAt: expect.any(String) }];
    const reported = endedRun(s);
    s.runs.setHostReport(TMB, reported, reading({ usage: named }), ENDED, false, "local-m");
    expect(s.getRun(reported)!.cost).toEqual(summed);
    const transcribed = endedRun(s, { cost: named });
    s.runs.setHostReport(TMB, transcribed, reading(), ENDED, false, "local-m");
    expect(s.getRun(transcribed)!.cost).toEqual(summed);
  });

  test("a stopped run whose host failed says so; a finished one is left as it ended", () => {
    const s = (store = openTestStore());
    const stopped = endedRun(s);
    s.setHostReport(TMB, stopped, reading({}, { isError: true, error: "overloaded" }), { ...ENDED, exitCode: 3 });
    expect(s.getRun(stopped)).toMatchObject({ stopCause: "failed", stopDetail: "the host exited with code 3: overloaded" });
    const finished = endedRun(s, { outcome: "finished" });
    s.setHostReport(TMB, finished, reading(), { ...ENDED, exitCode: 143, signal: "SIGTERM" });
    expect(s.getRun(finished)).toMatchObject({ outcome: "finished", stopCause: null });
  });
});

describe("a stopped run whose work is still open", () => {
  test("says it is stuck, in the agent's last words, cut to a bounded length", () => {
    const s = (store = openTestStore());
    const stopOf = (answer: string | null) => {
      const id = endedRun(s);
      s.setHostReport(TMB, id, reading({ answer }), ENDED, true);
      return s.getRun(id)!;
    };
    expect(stopOf(" I could not load the skill.\n")).toMatchObject({ outcome: "stopped", stopCause: "stuck", stopDetail: "I could not load the skill." });
    expect(stopOf("a".repeat(1_000)).stopDetail).toBe("a".repeat(1_000));
    expect(stopOf("a".repeat(5_000)).stopDetail).toBe(`${"a".repeat(999)}…`);
    for (const nothing of [null, " \n"]) expect(stopOf(nothing).stopDetail).toContain("no final answer");
  });

  test("keeps the host's failure, or a cause it already has, and loses its cause once the run goes on", () => {
    const s = (store = openTestStore());
    const failed = endedRun(s);
    s.setHostReport(TMB, failed, reading(), { ...ENDED, exitCode: 3 }, true);
    expect(s.getRun(failed)).toMatchObject({ stopCause: "failed" });
    const escalated = endedRun(s, { stopCause: "escalated", stopDetail: "the spec is wrong" });
    s.setHostReport(TMB, escalated, reading(), ENDED, true);
    expect(s.getRun(escalated)).toMatchObject({ stopCause: "escalated", stopDetail: "the spec is wrong" });
    s.reopenRun(PLANNER, failed, "s-1");
    expect(s.getRun(failed)).toMatchObject({ outcome: null, stopCause: null, stopDetail: null });
  });
});

test("a start's id leads to the run it was claimed for, and to none before", () => {
  const s = (store = openTestStore());
  const id = s.appendRun(PLANNER, { role: "worker" });
  expect(s.runOfStart("start-1")).toBeNull();
  s.bindRunAgent(PLANNER, id, "s-1", "start-1");
  expect(s.runOfStart("start-1")?.id).toBe(id);
  expect(s.runOfStart("start-2")).toBeNull();
});

test("a v60 record keeps its runs and events, with no host report, and takes one", () => {
  const current = openTestStore();
  const id = endedRun(current);
  current.close();
  const db = new Database(dbPath);
  try {
    downgradeRunHostReportToV60(db);
    db.run("PRAGMA user_version = 60");
  } finally {
    db.close();
  }
  const events = (each: Database) => each.query("SELECT * FROM events ORDER BY id").all();
  const before = peek((old) => ({ run: old.query("SELECT * FROM runs").get() as object, events: events(old) }));
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  peek((now) => {
    expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(now.query("SELECT * FROM runs").get()).toEqual({ ...besidesUsage(before.run), host_report: null, missing_requests: null, billing: null, provider: null });
    expect(events(now)).toEqual(before.events);
  });
  store.setHostReport(TMB, id, reading(), ENDED);
  expect(store.getRun(id)!.vendorReportedCost).toMatchObject({ amount: 0.5 });
});
