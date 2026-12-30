// Explore's mappings: the pivot an address names, the choices the menu offers against those the read allows, and a
// read's answer as named series, bars and words.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { parsePivot, PIVOT_AGGREGATES, PIVOT_DIMENSIONS, PIVOT_MEASURES } from "../../../src/dashboard/record/index.ts";
import type { InsightChangeImpact, InsightExplore, Pivot, PivotCell } from "../../../src/dashboard/web/api/index.ts";
import { unpriced } from "./usage-amounts.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const INSIGHTS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "insights");
const explore = await import(path.join(INSIGHTS, "explore.ts"));
const { seriesLook } = await import(path.join(INSIGHTS, "..", "..", "ui", "charts", "series.ts"));

const PERIOD = { from: "2026-12-01", to: "2026-12-16" };
const BY_MODEL: Pivot = { measure: "outputTokens", aggregate: "median", group: "model_id", split: null };
const cell = (given: Partial<PivotCell>): PivotCell => ({ period: 0, group: "opus", split: null, value: 1500, measured: 12, runs: 12, ...given });
const read = (given: Partial<InsightExplore>): InsightExplore => {
  const cells = given.cells ?? [cell({})];
  return { pivot: BY_MODEL, minSample: 10, periods: [PERIOD], amount: unpriced(12), severalAreas: 0, intents: [], pullRequests: [], groups: [...new Set(cells.map((c) => c.group))], splits: [], cells, bars: cells.map((c) => ({ ...c, other: false })), ...given };
};

describe("the pivot in the address", () => {
  test("the menu offers exactly what the read allows", () => {
    expect(Object.keys(explore.PIVOT_MEASURE_WORDS).sort()).toEqual([...PIVOT_MEASURES].sort());
    expect(Object.keys(explore.PIVOT_AGGREGATE_WORDS).sort()).toEqual([...PIVOT_AGGREGATES].sort());
    expect(Object.keys(explore.PIVOT_DIMENSION_WORDS).sort()).toEqual([...PIVOT_DIMENSIONS].sort());
  });

  test("a pivot goes through the address and the read's parameters whole, and none is the read's default", () => {
    const pivot: Pivot = { measure: "durationMs", aggregate: "p90", group: "week", split: "host" };
    const params = new URLSearchParams(explore.pivotParams(pivot));
    expect(explore.pivotOfAddress(params)).toEqual(pivot);
    expect(parsePivot(params)).toEqual(pivot);
    expect(explore.pivotOfAddress(new URLSearchParams())).toEqual(parsePivot(new URLSearchParams()));
  });

  test("a name it does not know takes the default, and a second dimension equal to the first is dropped", () => {
    expect(explore.pivotOfAddress(new URLSearchParams("pivot_measure=constructor&pivot_group=role&pivot_split=role"))).toEqual({ ...BY_MODEL, group: "role" });
    expect(explore.groupChange("role", { ...BY_MODEL, split: "role" })).toEqual({ pivot_group: "role", pivot_split: null });
  });
});

describe("the pivot's card", () => {
  test("one series is bars with their names and what they rest on, those on too few runs after the others in the chart and its table", () => {
    const model = explore.pivotModel(read({ cells: [cell({ measured: 3, runs: 5 }), cell({ group: null, value: 9000 })] }));
    expect(model.items.map(({ label, basis }: { label: string; basis: string }) => [label, basis])).toEqual([["No model recorded", "on 12 measured runs"], ["opus", "on 3 measured runs, too few to compare, of 5 runs"]]);
    expect(model.table.rows).toEqual([["No model recorded", 9000, 12, 12], ["opus", 1500, 3, 5]]);
    expect(model.label).toBe("Median output tokens by model ID: highest for No model recorded, 9,000, on 12 measured runs.");
  });

  test("bars and rows go from the largest value down, then those on too few runs, then those not measured, and the finding names no small sample", () => {
    const cells = [cell({ group: "unmeasured", value: null, measured: 0 }), cell({ group: "few", value: 9000, measured: 9 }), cell({ group: "fewer", value: 9500, measured: 1 }), cell({ group: "small", value: 100, measured: 10 }), cell({ group: "large", value: 2000 })];
    const model = explore.pivotModel(read({ cells }));
    const order = ["large", "small", "fewer", "few", "unmeasured"];
    expect(model.items.map(({ label }: { label: string }) => label)).toEqual(order);
    expect(model.table.rows.map(([name]: string[]) => name)).toEqual(order);
    expect(model.label).toContain("highest for large, 2,000");
  });

  test("a count is on too few runs by the runs it counts among", () => {
    const pivot: Pivot = { ...BY_MODEL, aggregate: "count" };
    const cells = [cell({ group: "few", value: 9, measured: 9, runs: 9 }), cell({ group: "none", value: 0, measured: 0, runs: 40 }), cell({ group: "enough", value: 3, measured: 3, runs: 40 })];
    expect(explore.pivotModel(read({ pivot, cells })).items.map(({ label }: { label: string }) => label)).toEqual(["enough", "few", "none"]);
  });

  test("a second dimension's series are named in the legend, the rest as other", () => {
    const pivot: Pivot = { ...BY_MODEL, split: "role" };
    const bars = [{ ...cell({ split: "worker" }), other: false }, { ...cell({}), other: true }];
    const model = explore.pivotModel(read({ pivot, splits: ["worker"], cells: [cell({ split: "worker" }), cell({ split: "a" }), cell({ split: "b" })], bars }));
    expect(model.items).toBeNull();
    expect(model.legend.map(({ series }: { series: { label: string } }) => series.label)).toEqual(["worker", "other"]);
    expect(Object.values(model.categories[0].values)).toEqual([1500, 1500]);
    expect(model.remarks).toEqual(['The chart names the 1 value of role with the most runs and groups the other 2 into "other".']);
  });

  test("a second dimension's series differ by plain colour and name, with no pattern", () => {
    const splits = ["a", "b", "c", "d", "e", "f"];
    const bars = [...splits.map((split) => ({ ...cell({ split }), other: false })), { ...cell({}), other: true }];
    const { series } = explore.pivotModel(read({ pivot: { ...BY_MODEL, split: "role" }, splits, cells: splits.map((split) => cell({ split })), bars }));
    const looks: { pattern: string; colour: string }[] = series.map(seriesLook);
    expect(looks.map((look) => look.pattern)).toEqual(Array(7).fill("solid"));
    expect(new Set(looks.map((look) => look.colour)).size).toBe(7);
  });

  test("each period is a series in its own colour, named by its number and days", () => {
    const periods = [{ from: "2026-11-01", to: "2026-11-30" }, PERIOD];
    const { series } = explore.pivotModel(read({ periods, cells: [cell({}), cell({ period: 1 })] }));
    expect(series.map(({ label, colour }: { label: string; colour: string }) => [label.split(",")[0], colour])).toEqual([["Period 1 (baseline)", "var(--tmb-period-1)"], ["Period 2", "var(--tmb-period-2)"]]);
  });

  test("weeks stand in order, those the period cuts marked partial, and a percentile on too few runs says so", () => {
    const pivot: Pivot = { ...BY_MODEL, aggregate: "p90", group: "week" };
    const model = explore.pivotModel(read({ pivot, cells: [cell({ group: "2026-12-07", value: null }), cell({ group: "2026-11-30" })] }));
    expect(model.table.rows).toEqual([["Nov 30 to Dec 6 (partial)", 1500, 12, 12], ["Dec 7 to Dec 13", "too few to compare", 12, 12]]);
    expect(Object.values(model.categories.find(({ label }: { label: string }) => label === "Dec 7 to Dec 13").tips)).toEqual(["on 12 measured runs, too few to compare at the 90th percentile"]);
  });

  test("no run, no measured run and no priced run each leave the chart undrawn, in words", () => {
    expect(explore.pivotModel(read({ cells: [], amount: unpriced(0) })).empty).toBe(true);
    expect(explore.pivotModel(read({ cells: [cell({ value: null, measured: 0 })] }))).toMatchObject({ empty: true, emptyText: "No run in this period has a value for output tokens" });
    expect(explore.pivotModel(read({ pivot: { ...BY_MODEL, measure: "amount" }, cells: [cell({ value: null, measured: 0 })] }))).toMatchObject({ empty: true, emptyText: "No amount to show: nothing here has a price" });
  });
});

describe("the change impact card", () => {
  const impact = (given: Partial<InsightChangeImpact>): InsightChangeImpact => ({ measure: "outputTokens", minSample: 10, runs: 24, amount: unpriced(24), versions: [], ...given });
  const version = (before: number, after: number, ratio: number | null) => ({ version: "0.2.0", firstRunAt: "2026-12-10T12:00:00.000Z", before: { median: 1000, runs: before }, after: { median: 1500, runs: after }, ratio });

  test("a version's ratio is written with two decimals, and on fewer than ten runs on a side as too few to compare", () => {
    const held = [version(12, 12, 1.5), version(9, 12, null), version(12, 12, null)];
    const model = explore.impactModel(impact({ versions: held }));
    expect(model.empty).toBe(false);
    expect(held.map(model.ratioOf)).toEqual(["1.50×", "too few to compare", "no ratio from a median of 0"]);
  });

  test("a record without versions, and a run count, draw nothing and say why", () => {
    expect(explore.impactModel(impact({}))).toMatchObject({ empty: true, emptyText: "The record holds no tmb version for these runs" });
    expect(explore.impactModel(impact({ measure: "runs", versions: [version(12, 12, 1)] }))).toMatchObject({ empty: true, emptyText: "A run count has no median per run. Choose another measure." });
  });
});
