// A run's usage times never precede its start, and a run never ends before the last usage it holds.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { HostRunReading, ModelUsage, Store } from "../../../../src/engine/record/index.ts";
import { expectEveryRequestAsCost } from "../../../lib/model-requests.ts";
import { PLANNER, openTestStore, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  if (store !== undefined) expectEveryRequestAsCost(store);
  store?.close();
  store = undefined;
});

const WORKER = { kind: "agent", role: "worker", host: "host-a" } as const;
const TMB = { kind: "tmb", source: "lifecycle" } as const;
const STARTED_AT = "2026-12-23T05:10:00.000Z";
const ENDED_AT = "2026-12-23T05:11:59.121Z";
const USED_LATER = "2026-12-23T05:12:00.823Z";
const USED_EARLIER = "2026-12-23T05:11:00.000Z";
const usedAt = (lastUsedAt: string): ModelUsage[] => [
  { model: "model-a", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: USED_EARLIER, lastUsedAt: USED_EARLIER },
  { model: "model-b", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: USED_EARLIER, lastUsedAt },
];
const reading = (usage: ModelUsage[]): HostRunReading => ({
  report: { hostSessionId: "s-1", models: ["model-a"], tokens: [], vendorReportedCost: null, turns: 1, durationMs: 1, timeToFirstTokenMs: 1, stopReason: "end_turn", status: "success", isError: false, error: null, serviceTier: null, events: {} },
  answer: "done",
  model: "model-a",
  provider: null,
  usage,
  tools: null,
  nestedTools: null,
});

function endedAt(s: Store, id: string): string {
  const run = s.getRun(id)!;
  for (const usage of run.cost ?? []) expect(Date.parse(run.endedAt!)).toBeGreaterThanOrEqual(Date.parse(usage.lastUsedAt!));
  return run.endedAt!;
}

describe("a run's end and the last usage it holds", () => {
  test("an end stamped before its own usage is the latest usage time", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker", startedAt: STARTED_AT });
    s.endRun(WORKER, id, { endedAt: ENDED_AT, outcome: "finished", cost: usedAt(USED_LATER) });
    expect(endedAt(s, id)).toBe(USED_LATER);
  });

  test("usage that arrives after the end moves it, and earlier usage leaves it", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker", startedAt: STARTED_AT });
    s.endRun(PLANNER, id, { endedAt: ENDED_AT, outcome: "finished" });
    s.setRunCost(WORKER, id, usedAt(USED_EARLIER));
    expect(endedAt(s, id)).toBe(ENDED_AT);
    s.setRunCost(WORKER, id, usedAt(USED_LATER));
    expect(endedAt(s, id)).toBe(USED_LATER);
    expect(s.getRun(id)).toMatchObject({ outcome: "finished" });
  });

  test("usage on a run that has not ended ends nothing", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker", startedAt: STARTED_AT });
    s.setRunCost(WORKER, id, usedAt(USED_LATER));
    expect(s.getRun(id)!.endedAt).toBeNull();
  });

  test("usage a host reported after the end moves it", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker", startedAt: STARTED_AT });
    s.endRun(PLANNER, id, { endedAt: ENDED_AT, outcome: "stopped" });
    s.setHostReport(TMB, id, reading(usedAt(USED_LATER)), { exitCode: 0, signal: null, wallMs: 1200 });
    expect(endedAt(s, id)).toBe(USED_LATER);
  });

  test("a moved end is still the stop of the subagent that ended the run, and of no other", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker", host: "host-a", startedAt: STARTED_AT });
    s.endRun(WORKER, id, { endedAt: ENDED_AT, outcome: "stopped", hostAgentId: "agent-1" });
    s.setRunCost(WORKER, id, usedAt(USED_LATER));
    expect(endedAt(s, id)).toBe(USED_LATER);
    expect(s.agentStoppedRun("worker", "host-a", "agent-1")?.id).toBe(id);

    const other = s.appendRun(PLANNER, { role: "worker", host: "host-a", startedAt: STARTED_AT });
    s.endRun(PLANNER, other, { endedAt: ENDED_AT, outcome: "stopped" });
    s.setRunCost(WORKER, other, usedAt(USED_LATER), undefined, undefined, "agent-2");
    expect(endedAt(s, other)).toBe(USED_LATER);
    expect(s.agentStoppedRun("worker", "host-a", "agent-2")).toBeNull();
  });
});

describe("a run's start and the usage it holds", () => {
  const RUN_STARTED = "2026-12-24T07:15:07.205Z";
  const BEFORE_START = "2026-12-24T07:15:07.000Z";
  const AFTER_START = "2026-12-24T07:15:30.000Z";
  const RUN_ENDED = "2026-12-24T07:16:00.000Z";

  test("endRun stores a firstUsedAt earlier than started_at as started_at without moving started_at", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker", startedAt: RUN_STARTED });
    const parts = [{ firstUsedAt: BEFORE_START, tier: null, region: null, promptOver: null, promptUpTo: null, inputTokens: 100, outputTokens: 25, cacheReadTokens: 10, cacheWriteTokens: 5 }];
    s.endRun(WORKER, id, {
      endedAt: RUN_ENDED,
      outcome: "finished",
      cost: [{ model: "gemini-3-pro", inputTokens: 100, outputTokens: 25, cacheReadTokens: 10, cacheWriteTokens: 5, firstUsedAt: BEFORE_START, lastUsedAt: AFTER_START, parts }],
    });

    const run = s.getRun(id)!;
    expect(run.startedAt).toBe(RUN_STARTED);
    expect(run.cost).toEqual([
      { model: "gemini-3-pro", inputTokens: 100, outputTokens: 25, cacheReadTokens: 10, cacheWriteTokens: 5, firstUsedAt: RUN_STARTED, lastUsedAt: AFTER_START, parts },
    ]);
  });

  test("setRunCost after the end and a lastUsedAt earlier than started_at store started_at", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker", startedAt: RUN_STARTED });
    s.endRun(PLANNER, id, { endedAt: RUN_ENDED, outcome: "finished" });
    s.setRunCost(WORKER, id, [
      { model: "gemini-3-pro", inputTokens: 50, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: BEFORE_START, lastUsedAt: BEFORE_START },
    ]);

    const run = s.getRun(id)!;
    expect(run.startedAt).toBe(RUN_STARTED);
    expect(run.cost).toEqual([
      { model: "gemini-3-pro", inputTokens: 50, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: RUN_STARTED, lastUsedAt: RUN_STARTED },
    ]);

    const second = s.appendRun(PLANNER, { role: "worker", startedAt: RUN_STARTED });
    s.endRun(WORKER, second, {
      endedAt: RUN_ENDED,
      outcome: "finished",
      cost: [{ model: "gemini-3-pro", inputTokens: 8, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0, lastUsedAt: BEFORE_START }],
    });
    const ended = s.getRun(second)!;
    expect(ended.startedAt).toBe(RUN_STARTED);
    expect(ended.cost).toEqual([
      { model: "gemini-3-pro", inputTokens: 8, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0, lastUsedAt: RUN_STARTED },
    ]);
  });

  test("setHostReport also keeps usage times from preceding started_at", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker", startedAt: RUN_STARTED });
    s.endRun(PLANNER, id, { endedAt: RUN_ENDED, outcome: "stopped" });
    s.setHostReport(TMB, id, reading([
      { model: "model-a", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: BEFORE_START, lastUsedAt: BEFORE_START },
    ]), { exitCode: 0, signal: null, wallMs: 1000 });

    const run = s.getRun(id)!;
    expect(run.startedAt).toBe(RUN_STARTED);
    expect(run.cost).toEqual([
      { model: "model-a", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: RUN_STARTED, lastUsedAt: RUN_STARTED },
    ]);
  });

  test("times at or after started_at, an entry with no times and a non-array cost are stored as given", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker", startedAt: RUN_STARTED });
    const entries: ModelUsage[] = [
      { model: "at-start", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: RUN_STARTED, lastUsedAt: RUN_STARTED },
      { model: "after-start", inputTokens: 20, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: AFTER_START, lastUsedAt: RUN_ENDED },
      { model: "no-times", inputTokens: 30, outputTokens: 15, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ];
    s.endRun(WORKER, id, { endedAt: RUN_ENDED, outcome: "finished", cost: entries });

    const run = s.getRun(id)!;
    expect(run.startedAt).toBe(RUN_STARTED);
    expect(run.cost).toEqual(entries);
    expect("firstUsedAt" in run.cost![2]!).toBe(false);
    expect("lastUsedAt" in run.cost![2]!).toBe(false);

    const flat = { tokens_in: 12, tokens_out: 3, model: "legacy" };
    const endedFlat = s.appendRun(PLANNER, { role: "worker", startedAt: RUN_STARTED });
    s.endRun(WORKER, endedFlat, { endedAt: RUN_ENDED, outcome: "finished", cost: flat as unknown as ModelUsage[] });
    expect(s.history(endedFlat).at(-1)!.data.cost).toEqual(flat);

    const setFlat = s.appendRun(PLANNER, { role: "worker", startedAt: RUN_STARTED });
    s.endRun(PLANNER, setFlat, { endedAt: RUN_ENDED, outcome: "finished" });
    s.setRunCost(WORKER, setFlat, flat as unknown as ModelUsage[]);
    expect(s.history(setFlat).at(-1)!.data.cost).toEqual(flat);
  });

  test("appendRun stores firstUsedAt and lastUsedAt earlier than the run's start as the start without moving it", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, {
      role: "worker",
      startedAt: RUN_STARTED,
      cost: [
        { model: "gemini-3-pro", inputTokens: 100, outputTokens: 25, cacheReadTokens: 10, cacheWriteTokens: 5, firstUsedAt: BEFORE_START, lastUsedAt: AFTER_START },
        { model: "model-b", inputTokens: 8, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0, lastUsedAt: BEFORE_START },
      ],
    });

    const run = s.getRun(id)!;
    expect(run.startedAt).toBe(RUN_STARTED);
    expect(run.cost).toEqual([
      { model: "gemini-3-pro", inputTokens: 100, outputTokens: 25, cacheReadTokens: 10, cacheWriteTokens: 5, firstUsedAt: RUN_STARTED, lastUsedAt: AFTER_START },
      { model: "model-b", inputTokens: 8, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0, lastUsedAt: RUN_STARTED },
    ]);
    expect("firstUsedAt" in run.cost![1]!).toBe(false);

    const defaulted = s.appendRun(PLANNER, {
      role: "worker",
      cost: [
        { model: "gemini-3-pro", inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: "2020-01-01T00:00:00.000Z", lastUsedAt: "2020-01-01T00:00:01.000Z" },
      ],
    });
    const defaultedRun = s.getRun(defaulted)!;
    expect(defaultedRun.cost).toEqual([
      { model: "gemini-3-pro", inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: defaultedRun.startedAt, lastUsedAt: defaultedRun.startedAt },
    ]);
  });

  test("appendRun keeps usage times at or after its start, no cost, and non-array cost as given", () => {
    const s = (store = openTestStore());
    const entries: ModelUsage[] = [
      { model: "at-start", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: RUN_STARTED, lastUsedAt: RUN_STARTED },
      { model: "after-start", inputTokens: 20, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: AFTER_START, lastUsedAt: RUN_ENDED },
      { model: "no-times", inputTokens: 30, outputTokens: 15, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ];
    const withCost = s.appendRun(PLANNER, { role: "worker", startedAt: RUN_STARTED, cost: entries });
    const runWithCost = s.getRun(withCost)!;
    expect(runWithCost.startedAt).toBe(RUN_STARTED);
    expect(runWithCost.cost).toEqual(entries);
    expect("firstUsedAt" in runWithCost.cost![2]!).toBe(false);
    expect("lastUsedAt" in runWithCost.cost![2]!).toBe(false);

    const noCost = s.appendRun(PLANNER, { role: "worker", startedAt: RUN_STARTED });
    expect(s.getRun(noCost)).toMatchObject({ startedAt: RUN_STARTED, cost: null });

    const nullCost = s.appendRun(PLANNER, { role: "worker", startedAt: RUN_STARTED, cost: null });
    expect(s.getRun(nullCost)).toMatchObject({ startedAt: RUN_STARTED, cost: null });

    const flat = { tokens_in: 12, tokens_out: 3, model: "legacy" };
    const flatRun = s.appendRun(PLANNER, { role: "worker", startedAt: RUN_STARTED, cost: flat });
    expect(s.history(flatRun).at(-1)!.data.cost).toEqual(flat);
  });
});
