// The Cost section's statistics and the cards that draw them: which runs an amount rests on, what is
// left out and counted, and that no card has two value axes or draws a run with no price.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { InsightCost } from "../../../src/dashboard/answers/index.ts";
import type { HeldAmount } from "../../../src/dashboard/record/amounts.ts";
import { type CostRun, modelCostsOf, pullRequestCostsOf, reworkCostsOf, roleCostsOf, taskCostsOf } from "../../../src/dashboard/record/cost.ts";
import { usageAmountOf, useOfRun } from "../../../src/dashboard/record/insights.ts";
import { pricedAt, unpriced } from "./usage-amounts.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
// The web's .tsx is imported at run time, as the other dashboard tests do: the root typecheck has no JSX or DOM.
const cost = await import(path.join(WEB, "views", "insights", "cost.ts"));
const { ColumnPanels } = await import(path.join(WEB, "ui", "index.ts"));

const NONE: HeldAmount = { totals: [], partial: false, source: null };
const usd = (low: number, partial = false, currency = "USD"): HeldAmount => ({ totals: [{ currency, low, high: low }], partial, source: "computed" });
const run = (of: Partial<CostRun> & { tokens?: number } = {}): CostRun => {
  const { tokens = 1_000_000, model = "opus", amount = NONE, ...rest } = of;
  return { startedAt: "2026-12-10T00:00:00.000Z", role: "worker", model, taskId: "t1", usage: [{ model: model!, tokens, amount }], amount, ...rest };
};
const byTask = (runs: readonly CostRun[]) => Map.groupBy(runs, (of) => of.taskId!);
const issue = (id: string, type: string | null, labels: string[]) => [id, { id, title: id, type, labels }] as const;

describe("cost per million tokens", () => {
  test("divides the amount by the tokens of the priced runs alone, by name, and a model with none has no figure", () => {
    const costs = modelCostsOf([run({ model: "sonnet", amount: usd(3) }), run({ amount: usd(4) }), run({ amount: usd(2), tokens: 2_000_000 }), run({ tokens: 9_000_000 }), run({ model: "gpt" })]);
    expect(costs.map(({ model, perMillion }) => [model, perMillion])).toEqual([["gpt", null], ["opus", 2], ["sonnet", 3]]);
    expect(costs[1]).toMatchObject({ pricedTokens: 3_000_000, amount: pricedAt(6, 2, 3) });
  });

  test("a run priced in part would understate the cost, so it is left out and counted", () => {
    const [opus] = modelCostsOf([run({ amount: usd(4) }), run({ amount: usd(1, true) })]);
    expect(opus).toMatchObject({ perMillion: 4, partly: 1 });
  });

  test("two currencies give no figure", () => expect(modelCostsOf([run({ amount: usd(4) }), run({ amount: usd(4, false, "CNY") })])[0]!.perMillion).toBeNull());

  test("a run with no measured tokens counts under its own model as not priced", () => {
    expect(modelCostsOf([run({ usage: null })])).toEqual([{ model: "opus", perMillion: null, pricedTokens: 0, amount: unpriced(1), partly: 0 }]);
  });
});

const TASKS = ["t1", "t2", "t3"].map((id, i) => ({ id, title: `Task ${id}`, issueId: `i${i + 1}` }));
const ISSUES = new Map([issue("i1", "Bug", ["area/a", "area/b", "theme/x"]), issue("i2", null, []), issue("i3", "Bug", ["area/a"])]);
const TASK_RUNS = [run({ amount: usd(1) }), run({ amount: usd(2), role: "reviewer", model: "sonnet" }), run({ taskId: "t2", amount: usd(5) }), run({ taskId: "t3", amount: usd(7) }), run({ taskId: "t3" })];

describe("amount per task", () => {
  const costs = taskCostsOf(TASKS, byTask(TASK_RUNS), ISSUES);

  test("a task counts only when each of its own runs is priced; the others are counted, and the coverage is of every run", () => {
    expect(costs.tasks.map(({ id, runs, totalTokens, amount }) => [id, runs, totalTokens, amount.totals[0]!.low])).toEqual([["t1", 2, 2_000_000, 3], ["t2", 1, 1_000_000, 5]]);
    expect(costs).toMatchObject({ notPriced: 1, amount: { runs: 5, priced: 4 } });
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

const ROLES = roleCostsOf([
  { ...useOfRun(usd(6)), role: "worker", outputTokens: 10 },
  { ...useOfRun(usd(1)), role: "planner", outputTokens: 1 },
  { session: 0, amount: usd(3), role: "main", outputTokens: 5 },
  { session: 1, amount: NONE, role: "planner", outputTokens: 5 },
]);

test("main sessions count as the planner's and are named apart", () => {
  expect(ROLES.roles.map(({ role, share }) => [role, share])).toEqual([["planner", 0.4], ["worker", 0.6]]);
  expect(ROLES.roles[0]!.mainSessions).toMatchObject({ totals: [{ low: 3 }], sessions: 2, pricedSessions: 1 });
});

const readOf = (runs: readonly CostRun[], roles = ROLES): InsightCost => ({
  minSample: 10,
  sessionsLeftOut: [],
  perTokens: 1_000_000,
  amount: usageAmountOf(runs.map(({ amount }) => useOfRun(amount))),
  models: modelCostsOf(runs),
  tasks: taskCostsOf(TASKS, byTask(runs), ISSUES),
  pullRequests: pullRequestCostsOf([{ id: "p", url: "u", name: "feat/x", mergedAt: "2026-12-11T10:00:00.000Z", mergedOn: "2026-12-11", taskIds: ["t1"] }], byTask(runs), 0),
  rework: reworkCostsOf(runs, new Map([["t3", { reopenedAt: "2026-12-01", failedAt: null }]])),
  roles,
});
const cards = (read: InsightCost) => [cost.costPerMillion(read), cost.taskTokensAmount(read), ...["type", "area", "model"].map((by) => cost.amountPerTask(read, by)), cost.amountPerPullRequest(read), cost.reworkAmount(read), cost.roleAmount(read)];

describe("the cards", () => {
  test("a table of full model IDs heads them Model ID, and the other groupings of the amount per task keep their names", () => {
    const read = readOf(TASK_RUNS);
    expect(cost.costPerMillion(read).table.columns[0]).toBe("Model ID");
    expect(["type", "area", "model"].map((by) => cost.amountPerTask(read, by).table.columns[0])).toEqual(["Type", "Area", "Model ID"]);
  });

  test("a group with too few priced tasks is named under the amount per task and kept in its table; with none on enough, all are drawn", () => {
    const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, issueId: i < 10 ? "bug" : "docs" }));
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
    expect(coverage).toEqual(["4 of 5 runs priced, too few to compare", "4 of 5 runs priced, too few to compare", ...Array(3).fill("4 of 5 runs priced, too few to compare"), "2 of 2 runs priced, too few to compare", "4 of 5 runs priced, too few to compare", "2 of 2 runs and 1 of 2 main sessions priced, too few to compare"]);
  });

  test("with nothing priced each says so in words, with what it covers, and has nothing to draw", () => {
    const none = roleCostsOf([{ ...useOfRun(NONE), role: "worker", outputTokens: 1 }]);
    for (const card of cards(readOf([run()], none))) expect(card).toMatchObject({ empty: true, emptyText: "No amount to show: nothing here has a price", coverage: "0 of 1 run priced" });
  });

  test("with some priced runs but no wholly priced task, a card over tasks says that", () => {
    const card = cost.taskTokensAmount(readOf([run({ amount: usd(1) }), run()]));
    expect(card).toMatchObject({ empty: true, emptyText: "No task in this period has a price for each of its runs", note: "3 tasks with a run that has no price left out" });
  });

  test("a task's point opens it and names it with both measures", () => {
    expect(cost.taskTokensAmount(readOf(TASK_RUNS)).points[0]).toMatchObject({ label: "Task t1", x: 2_000_000, y: 3, href: "#/tasks/t1", words: "2,000,000 tokens, amount USD 3.00, 2 of 2 runs priced" });
  });

  test.each([["Count the runs.", "Count the runs"], ["Count the runs:", "Count the runs"], ["v1.2 counts runs", "v1.2 counts runs"], ["Which runs?", "Which runs?"]])("the title %p starts its point's tooltip with no stop before the colon", (title, label) => {
    const read = readOf(TASK_RUNS);
    const titled = { ...read, tasks: { ...read.tasks, tasks: read.tasks.tasks.map((task) => ({ ...task, title })) } };
    expect(cost.taskTokensAmount(titled).points[0]).toMatchObject({ label });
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
  const bucket = (day: string, amount: object) => ({ from: day, to: day, partial: false, runs: 1, notMeasured: 0, sessions: 0, sessionsNotMeasured: 0, amount, models: [{ model: "opus", ...kinds(10), runs: 1, slot: 0, amount }], mainModels: [], roles: [] });
  const read = { granularity: "day", minSample: 10, sessionsLeftOut: [], runs: 2, notMeasured: 0, sessions: 0, sessionsNotMeasured: 0, amount: pricedAt(1234, 1, 2), buckets: [bucket("2026-12-10", unpriced(1)), bucket("2026-12-11", pricedAt(1234, 1))], roles: [] };
  const model = cost.usageOverTime(read, { preset: "7" });

  test("two charts of one measure each over the same dates, no amount drawn where nothing is priced", () => {
    expect(model.panels.map((panel: { series: unknown[]; categories: { key: string }[] }) => [panel.series.length, panel.categories.map(({ key }) => key)])).toEqual([[1, ["2026-12-10", "2026-12-11"]], [1, ["2026-12-10", "2026-12-11"]]]);
    expect(model.panels[0].categories[0].values).toEqual({ tokens: 100 });
    expect(model.panels[1].categories.map((c: { notMeasured: boolean }) => c.notMeasured)).toEqual([true, false]);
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
