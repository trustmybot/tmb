// A run never ends before the last usage it holds: usage a host stamps after the time its end was read at moves the end.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { HostRunReading, ModelUsage, Store } from "../../../../src/engine/record/index.ts";
import { PLANNER, openTestStore, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const WORKER = { kind: "agent", role: "worker", host: "host-a" } as const;
const TMB = { kind: "tmb", source: "lifecycle" } as const;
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
    const id = s.appendRun(PLANNER, { role: "worker" });
    s.endRun(WORKER, id, { endedAt: ENDED_AT, outcome: "finished", cost: usedAt(USED_LATER) });
    expect(endedAt(s, id)).toBe(USED_LATER);
  });

  test("usage that arrives after the end moves it, and earlier usage leaves it", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker" });
    s.endRun(PLANNER, id, { endedAt: ENDED_AT, outcome: "finished" });
    s.setRunCost(WORKER, id, usedAt(USED_EARLIER));
    expect(endedAt(s, id)).toBe(ENDED_AT);
    s.setRunCost(WORKER, id, usedAt(USED_LATER));
    expect(endedAt(s, id)).toBe(USED_LATER);
    expect(s.getRun(id)).toMatchObject({ outcome: "finished" });
  });

  test("usage on a run that has not ended ends nothing", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker" });
    s.setRunCost(WORKER, id, usedAt(USED_LATER));
    expect(s.getRun(id)!.endedAt).toBeNull();
  });

  test("usage a host reported after the end moves it", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker" });
    s.endRun(PLANNER, id, { endedAt: ENDED_AT, outcome: "stopped" });
    s.setHostReport(TMB, id, reading(usedAt(USED_LATER)), { exitCode: 0, signal: null, wallMs: 1200 });
    expect(endedAt(s, id)).toBe(USED_LATER);
  });

  test("a moved end is still the stop of the subagent that ended the run, and of no other", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker", host: "host-a" });
    s.endRun(WORKER, id, { endedAt: ENDED_AT, outcome: "stopped", hostAgentId: "agent-1" });
    s.setRunCost(WORKER, id, usedAt(USED_LATER));
    expect(endedAt(s, id)).toBe(USED_LATER);
    expect(s.agentStoppedRun("worker", "host-a", "agent-1")?.id).toBe(id);

    const other = s.appendRun(PLANNER, { role: "worker", host: "host-a" });
    s.endRun(PLANNER, other, { endedAt: ENDED_AT, outcome: "stopped" });
    s.setRunCost(WORKER, other, usedAt(USED_LATER), undefined, undefined, "agent-2");
    expect(endedAt(s, other)).toBe(USED_LATER);
    expect(s.agentStoppedRun("worker", "host-a", "agent-2")).toBeNull();
  });
});
