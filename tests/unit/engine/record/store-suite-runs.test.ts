// The runs of a review's suites, kept as events of the feature branch alone: a start and an end each, with no table.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { Store } from "../../../../src/engine/record/index.ts";
import { eventCount, expectRebuildEqual, HUMAN, openTestStore, PLANNER, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const [TIP, BASE] = ["a".repeat(40), "b".repeat(40)];
const at = (minute: number) => new Date(Date.parse("2026-12-26T10:00:00.000Z") + minute * 60_000).toISOString();

test("a run is its start and its end as two events, one that died its start alone, and neither changes the branch's row", () => {
  store = openTestStore();
  const s = store;
  const id = s.createFeature(HUMAN, { name: "feat/goal", baseBranch: "main", baseCommit: BASE });
  const [row, before] = [s.getFeature(id), eventCount()];
  const start = (minute: number, commit: string, side: "tip" | "base") => s.backdated(at(minute), () => s.startSuiteRun(PLANNER, id, { strategy: "deep", commit, at: side }));
  const good = start(0, TIP, "tip");
  const bad = start(1, BASE, "base");
  s.backdated(at(2), () => s.endSuiteRun(PLANNER, id, bad, "it wrote no report"));
  s.backdated(at(3), () => s.endSuiteRun(PLANNER, id, good, null));
  const dead = start(4, TIP, "tip");
  const expected = [
    { id: good, strategy: "deep", commit: TIP, at: "tip", startedAt: at(0), endedAt: at(3), problem: null },
    { id: bad, strategy: "deep", commit: BASE, at: "base", startedAt: at(1), endedAt: at(2), problem: "it wrote no report" },
    { id: dead, strategy: "deep", commit: TIP, at: "tip", startedAt: at(4), endedAt: null, problem: null },
  ];
  expect(s.listSuiteRuns(id)).toEqual(expected as never);
  expect(eventCount()).toBe(before + 5);
  expect(s.getFeature(id)).toEqual(row);
  expectRebuildEqual(s);
  expect(s.listSuiteRuns(id)).toEqual(expected as never);
});
