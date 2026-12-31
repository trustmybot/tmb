// The Cost section's statistics and the cards that draw them: which runs an amount rests on, what is
// left out and counted, and that no card has two value axes or draws a run with no price.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { InsightCost } from "../../../src/dashboard/answers/index.ts";
import type { HeldAmount } from "../../../src/dashboard/record/amounts.ts";
import { type CostRun, pullRequestCostsOf, reworkCostsOf, taskCostsOf } from "../../../src/dashboard/record/cost.ts";
import { pricedAt, unpriced } from "./usage-amounts.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
// The web's .tsx is imported at run time, as the other dashboard tests do: the root typecheck has no JSX or DOM.
const cost = await import(path.join(WEB, "views", "insights", "cost.ts"));
const { InsightCard } = await import(path.join(WEB, "views", "insights", "InsightCard.tsx"));
const { NO_FILTERS } = await import(path.join(WEB, "views", "insights", "filters.ts"));
const { ColumnPanels } = await import(path.join(WEB, "ui", "index.ts"));

const NONE: HeldAmount = { totals: [], partial: false, source: null };
const usd = (low: number, partial = false, currency = "USD"): HeldAmount => ({ totals: [{ currency, low, high: low }], partial, source: "computed" });
const run = (of: Partial<CostRun> = {}): CostRun => {
  return { startedAt: "2026-12-10T00:00:00.000Z", model: "opus", taskId: "t1", tokens: 1_000_000, amount: NONE, ...of };
};
const byTask = (runs: readonly CostRun[]) => Map.groupBy(runs, (of) => of.taskId!);
const issue = (id: string, type: string | null, labels: string[]) => [id, { id, type, labels }] as const;

const TASKS = ["t1", "t2", "t3"].map((id, i) => ({ id, issueId: `i${i + 1}` }));
const ISSUES = new Map([issue("i1", "Bug", ["area/a", "area/b", "theme/x"]), issue("i2", null, []), issue("i3", "Bug", ["area/a"])]);
const TASK_RUNS = [run({ amount: usd(1) }), run({ amount: usd(2), model: "sonnet" }), run({ taskId: "t2", amount: usd(5) }), run({ taskId: "t3", amount: usd(7) }), run({ taskId: "t3" })];

describe("amount per task", () => {
  const costs = taskCostsOf(TASKS, byTask(TASK_RUNS), ISSUES);

  test("a task counts only when each of its own runs is priced; the others are counted, and the coverage is of every run", () => {
    expect(costs.groups.type.map(({ name, tokens }) => [name, tokens.median, tokens.count, tokens.notMeasured])).toEqual([["Bug", 2_000_000, 1, 1], [null, 1_000_000, 1, 0]]);
    expect(costs).toMatchObject({ priced: 2, notPriced: 1, amount: { runs: 5, priced: 4 } });
  });

  test("by type, by each area label and by the model of its runs, a nameless group last", () => {
    const medians = (by: "type" | "area" | "model") => costs.groups[by].map(({ name, amount }) => [name, amount.median, amount.count, amount.notMeasured]);
    expect(medians("type")).toEqual([["Bug", 3, 1, 1], [null, 5, 1, 0]]);
    expect(medians("area")).toEqual([["area/a", 3, 1, 1], ["area/b", 3, 1, 0], [null, 5, 1, 0]]);
    expect(medians("model")).toEqual([["opus", 1, 2, 1], ["sonnet", 2, 1, 0]]);
    expect(costs.several).toEqual({ type: 0, area: 1, model: 1 });
  });
});

test("a pull request adds up the runs of its tasks, is left out with one not priced, and one with no run is only counted", () => {
  const pull = (id: string, taskIds: string[]) => ({ id, url: `u/${id}`, name: id, mergedAt: "2026-12-11T10:00:00.000Z", mergedOn: "2026-12-11", taskIds });
  const costs = pullRequestCostsOf([pull("whole", ["t1", "t2"]), pull("partly", ["t3"]), pull("none", ["t9"])], byTask(TASK_RUNS), 2);
  expect(costs).toMatchObject({ amount: { count: 1, notMeasured: 1, median: 8, tally: { runs: 5, priced: 4 } }, withoutRuns: 1, notInPullRequest: 2 });
  expect(costs.pullRequests).toEqual([{ id: "whole", url: "u/whole", name: "whole", mergedOn: "2026-12-11", tasks: 2, amount: pricedAt(8, 3) }]);
});

test("rework is what started after a task went back to work or failed a review; a run of no task is in neither", () => {
  const on = (day: number, amount = usd(1), taskId: string | null = "t1") => run({ startedAt: `2026-12-${day}T00:00:00.000Z`, amount, taskId });
  const turns = new Map([["t1", { reopenedAt: "2026-12-11T00:00:00.000Z", failedAt: null }], ["t2", { reopenedAt: null, failedAt: "2026-12-12T00:00:00.000Z" }]]);
  const costs = reworkCostsOf([on(10), on(12), on(11, usd(1), "t2"), on(13, usd(1), "t2"), on(14, NONE, "t2"), on(20, usd(9), null)], turns);
  expect(costs).toMatchObject({ amount: { runs: 5, priced: 4 }, firstAttempt: { share: 0.5, amount: { runs: 2 } }, rework: { share: 0.5, amount: { runs: 3, priced: 2 } }, withoutTask: 1 });
});

const readOf = (runs: readonly CostRun[]): InsightCost => ({
  minSample: 10,
  tasks: taskCostsOf(TASKS, byTask(runs), ISSUES),
  pullRequests: pullRequestCostsOf([{ id: "p", url: "u", name: "feat/x", mergedAt: "2026-12-11T10:00:00.000Z", mergedOn: "2026-12-11", taskIds: ["t1"] }], byTask(runs), 0),
  rework: reworkCostsOf(runs, new Map([["t3", { reopenedAt: "2026-12-01", failedAt: null }]])),
});
const cards = (read: InsightCost) => [...["type", "area", "model"].map((by) => cost.amountPerTask(read, by)), cost.amountPerPullRequest(read), cost.reworkAmount(read)];

describe("the cards", () => {
  test("a table of full model IDs heads them Model ID, and the other groupings of the amount per task keep their names", () => {
    expect(["type", "area", "model"].map((by) => cost.amountPerTask(readOf(TASK_RUNS), by).table.columns[0])).toEqual(["Type", "Area", "Model ID"]);
  });

  test("a group with too few priced tasks is named under the amount per task and kept in its table; with none on enough, all are drawn", () => {
    const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, issueId: i < 10 ? "bug" : "docs" }));
    const runs = tasks.map(({ id }, i) => run({ taskId: id, amount: usd(i + 1) }));
    const costs = taskCostsOf(tasks, byTask(runs), new Map([issue("bug", "Bug", []), issue("docs", "Docs", [])]));
    const model = cost.amountPerTask({ ...readOf(runs), tasks: costs }, "type");
    expect(model.rows.map(({ label }: { label: string }) => label)).toEqual(["Bug"]);
    expect(model.tooFew).toEqual({ things: "tasks", rows: [{ key: "Docs", name: "Docs", restsOn: "2 tasks" }] });
    expect(model.table.rows.map(([name, count]: [string, number]) => [name, count])).toEqual([["Bug", 10], ["Docs", 2]]);
    const none = cost.amountPerTask(readOf(TASK_RUNS), "type");
    expect(none.rows).toHaveLength(2);
    expect(none.tooFew).toBeUndefined();
  });

  test("each says how many runs it covers", () => {
    const coverage = cards(readOf(TASK_RUNS)).map((card) => card.coverage);
    expect(coverage).toEqual([...Array(3).fill("4 of 5 runs priced, too few to compare"), "2 of 2 runs priced, too few to compare", "4 of 5 runs priced, too few to compare"]);
  });

  test("with nothing priced each says so in words, with what it covers, and has nothing to draw", () => {
    for (const card of cards(readOf([run()]))) expect(card).toMatchObject({ empty: true, emptyText: "No amount to show: nothing here has a price", coverage: "0 of 1 run priced" });
  });

  test("a part with no priced run is a row of words, not an amount of zero", () => {
    const runs = [run({ amount: usd(1) }), run({ taskId: "t3" })];
    expect(cost.reworkAmount(readOf(runs)).items).toMatchObject([{ label: "First attempt", basis: "100% of the priced amount, 1 of 1 run priced, too few to compare" }, { label: "Rework", verdict: "no amount", basis: "0 of 1 run priced" }]);
  });

  test("the grouping is kept in the address, the default left out", () => {
    expect(cost.costByOf(new URLSearchParams("cost_by=area"))).toBe("area");
    expect(cost.costByOf(new URLSearchParams("cost_by=x"))).toBe("type");
    expect([cost.costByChange("model"), cost.costByChange("type")]).toEqual([{ cost_by: "model" }, { cost_by: null }]);
  });
});

describe("tokens and amount over time", () => {
  const kinds = (output: number) => ({ input: 0, output, cacheRead: 90, cacheWrite: 0 });
  const bucket = (day: string, amount: object) => ({ from: day, to: day, partial: false, runs: 1, notMeasured: 0, conversations: 0, conversationsNotMeasured: 0, amount, models: [{ model: "opus", ...kinds(10), runs: 1, amount }], mainModels: [] });
  const read = { granularity: "day", minSample: 10, undatedSessions: 0, conversationsLeftOut: [], runs: 2, notMeasured: 0, conversations: 0, conversationsNotMeasured: 0, amount: pricedAt(1234, 1, 2), buckets: [bucket("2026-12-10", unpriced(1)), bucket("2026-12-11", pricedAt(1234, 1))] };
  const model = cost.usageOverTime(read, { preset: "7" });

  test("two charts of one measure each over the same dates, no amount drawn where nothing is priced", () => {
    expect(model.panels.map((panel: { series: unknown[]; categories: { key: string }[] }) => [panel.series.length, panel.categories.map(({ key }) => key)])).toEqual([[1, ["2026-12-10", "2026-12-11"]], [1, ["2026-12-10", "2026-12-11"]]]);
    expect(model.panels[0].categories[0].values).toEqual({ tokens: 100 });
    expect(model.panels[1].categories.map((c: { notMeasured: boolean }) => c.notMeasured)).toEqual([true, false]);
  });

  test("a read that left conversations out says why", () => {
    expect(model.leftOut).toBeUndefined();
    expect(cost.usageOverTime({ ...read, conversationsLeftOut: ["effort"] }, { preset: "7" }).leftOut).toContain("Conversations are left out while the effort filter is set");
  });

  test("sessions with one total for several columns are named with the column it stands on, and not when there are none", () => {
    const undated = (undatedSessions: number, granularity: string) => cost.usageOverTime({ ...read, undatedSessions, granularity }, { preset: "7" }).undated;
    expect(undated(3, "day")).toBe("3 older sessions recorded one total for several days; it stands on their first day.");
    expect(undated(1, "day")).toBe("1 older session recorded one total for several days; it stands on its first day.");
    expect(undated(2, "week")).toBe("2 older sessions recorded one total for several weeks; it stands in their first week.");
    expect(undated(1, "hour")).toBe("1 older session recorded one total for several hours; it stands in its first hour.");
    expect(model.undated).toBeUndefined();
  });

  test("the card shows those sessions among its notes, and no such note when there are none", () => {
    const noteOf = (undatedSessions: number) => {
      const card = createElement(InsightCard, { title: "", subtitle: "", q: { data: { ...read, undatedSessions }, error: null, refetch: () => {} }, scope: { period: { preset: "7" }, filters: NO_FILTERS, today: "2026-12-21" }, model: (data: unknown) => cost.usageOverTime(data, { preset: "7" }), children: () => null });
      return /<span data-undated-sessions="">([^<]*)</.exec(renderToStaticMarkup(card))?.[1];
    };
    expect([noteOf(3), noteOf(0)]).toEqual(["3 older sessions recorded one total for several days; it stands on their first day.", undefined]);
  });

  test("with nothing priced the tokens are drawn alone and the card says why, and with neither it is empty", () => {
    const unpricedRead = { ...read, amount: unpriced(2), buckets: [bucket("2026-12-10", unpriced(1)), bucket("2026-12-11", unpriced(1))] };
    const tokensOnly = cost.usageOverTime(unpricedRead, { preset: "7" });
    expect(tokensOnly).toMatchObject({ empty: false, panels: [{ key: "tokens" }], coverage: "0 of 2 runs priced" });
    expect(tokensOnly.remarks.at(-1)).toBe("No amount to show: nothing here has a price.");
    expect(cost.usageOverTime({ ...unpricedRead, buckets: [] }, { preset: "7" })).toMatchObject({ empty: true });
  });

  test("the amount's axis may count in parts of one, the tokens' may not", () => {
    expect(model.panels.map((panel: { fractionalTicks?: boolean }) => panel.fractionalTicks ?? false)).toEqual([false, true]);
  });

  test("their columns start at the same place, though the axis labels differ in width", () => {
    const markup = renderToStaticMarkup(createElement(ColumnPanels, { panels: model.panels }));
    const starts = markup.split("data-column-panel=").slice(1).map((panel) => /<line x1="([\d.]+)"/.exec(panel)?.[1]);
    expect(starts).toHaveLength(2);
    expect(starts[0]).toBeDefined();
    expect(starts[0]).toBe(starts[1]);
  });
});
