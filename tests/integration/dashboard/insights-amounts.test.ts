// Amounts on Insights over `tmb dashboard`: the reads return the amount and what it covers beside each
// token sum, under the same period and filters; and one Tokens or Amount switch, kept in the address,
// decides what every usage card draws, while its table shows both.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, type Amount, openProjectStore, projectDbPath } from "../../../src/engine/index.ts";
import { giveAmount } from "../../lib/priced-usage.ts";
import { gitRepo } from "../../lib/project.ts";
import { pricedAt, unpriced } from "../../unit/dashboard/usage-amounts.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { renderSteps } from "./api-fixtures.ts";
import type { InsightCost, InsightTokens, UsageAmount } from "../../../src/dashboard/answers/index.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const HOUR_MS = 3_600_000;
const NOW = Date.now();
const hoursAgo = (hours: number) => new Date(NOW - hours * HOUR_MS).toISOString();
const dayAgo = (days: number) => hoursAgo(days * 24).slice(0, 10);

let scratch: string;
let dashboard: RunningDashboard;

const line = (model: string, low: number, currency = "USD") => ({ model, day: hoursAgo(30).slice(0, 10), currency, low, high: low, prices: [1] });
const missing = (model: string) => ({ model, day: hoursAgo(54).slice(0, 10), why: "before_first_price" as const });

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insight-amounts-")));
  gitRepo(scratch, { "README.md": "amounts\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  const amounts: [id: string, amount: Amount | null][] = [];
  try {
    const issueId = store.createIssue(PLANNER, { title: "Charts" });
    const run = (role: string, model: string, output: number, amount: Amount | null, hours = 30) => {
      const actor: Actor = { kind: "agent", role, host: "claude-code" };
      const taskId = store.appendTask(PLANNER, { issueId, title: `Task on ${model}`, state: "in_progress", kind: "code" });
      const id = store.appendRun(actor, { role, startedAt: hoursAgo(hours), taskId });
      const cost = [{ model, inputTokens: 1, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0 }];
      store.endRun(actor, id, { endedAt: hoursAgo(hours - 1), outcome: "finished", model, cost, usage: { usageSource: "transcript", toolCalls: 1 } });
      amounts.push([id, amount]);
    };
    run("worker", "opus", 100, { lines: [line("opus", 2)], missing: [] });
    run("worker", "opus", 300, { lines: [line("opus", 0.5)], missing: [missing("opus")] });
    run("worker", "opus", 500, null);
    run("reviewer", "gpt-6", 50, { lines: [], missing: [missing("gpt-6")] });
    run("reviewer", "qwen", 60, { lines: [line("qwen", 7, "CNY")], missing: [] });
    run("worker", "opus", 5, { lines: [line("opus", 40)], missing: [] }, 60 * 24);
    store.updateIssue(PLANNER, issueId, { state: "closed" });
  } finally {
    store.close();
  }
  const db = new Database(projectDbPath(scratch));
  for (const [id, amount] of amounts) if (amount !== null) giveAmount(db, { of: "run", id }, amount);
  db.close();
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function read<T>(name: string, query = ""): Promise<T> {
  const res = await fetch(new URL(`api/insights/${name}${query}`, dashboard.url));
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

describe("the reads", () => {
  test("an amount sums the priced runs alone, says how many of the figure's runs those are, and follows the filters and the period", async () => {
    expect((await read<InsightTokens>("tokens", "?model_id=opus")).amount).toEqual(pricedAt(2.5, 2, 3, { partial: true, estimates: 2 }));
    expect((await read<InsightTokens>("tokens", "?model_id=opus&days=90")).amount).toEqual(pricedAt(42.5, 3, 4, { partial: true, estimates: 3 }));
    expect((await read<InsightTokens>("tokens", "?model_id=gpt-6")).amount).toEqual(unpriced(1));
  });

  test("two currencies stay two sums, and no statistic is taken over both", async () => {
    const { tasks } = await read<InsightCost>("cost");
    expect(tasks.amount).toMatchObject({ runs: 5, priced: 3, partial: true });
    expect(tasks.amount.totals.map(({ currency, low }) => [currency, low]).sort()).toEqual([["CNY", 7], ["USD", 2.5]]);
    expect(tasks.groups.type).toMatchObject([{ amount: { median: null, tally: { runs: 5, priced: 3 } } }]);
  });

  /** Every sum of amounts anywhere in an answer. */
  const sumsIn = (value: unknown): UsageAmount[] => {
    if (typeof value !== "object" || value === null) return [];
    return ["priced" in value && "estimates" in value ? [value as UsageAmount] : [], ...Object.values(value).map(sumsIn)].flat();
  };

  test("every read counts its estimates by how the runs were billed: all of them while it is not known, none once billed by the token", async () => {
    const reads = ["tokens", "quality", "cost", "compare"];
    const counts = async () => Promise.all(reads.map(async (name) => ({ name, sums: sumsIn(await read(name, name === "compare" ? `?days=90&p1_from=${dayAgo(100)}&p1_to=${dayAgo(91)}` : "?days=90")) })));
    for (const { name, sums } of await counts()) {
      expect({ name, priced: sums.some(({ priced }) => priced > 0) }).toEqual({ name, priced: true });
      expect({ name, wrong: sums.filter(({ priced, estimates }) => estimates !== priced) }).toEqual({ name, wrong: [] });
    }
    const db = new Database(projectDbPath(scratch));
    try {
      db.run("UPDATE runs SET billing = 'api'");
      for (const { name, sums } of await counts()) expect({ name, estimates: sums.filter(({ estimates }) => estimates > 0) }).toEqual({ name, estimates: [] });
    } finally {
      db.run("UPDATE runs SET billing = NULL");
      db.close();
    }
  });
});

function render(steps: RenderStep[]): RenderedStep[] {
  return renderSteps(dashboard.url, steps, ["[]"]);
}

describe("the switch", () => {
  const BUTTON = ".tmb-settings-menu-trigger[data-summary]:has(+ [data-filter-bar])";
  const TILE = '[data-setting="measure"] .tmb-settings-menu-sub-trigger';
  const CHOICES = '[data-setting="measure"] .tmb-settings-menu-item';
  const ICONS = `${CHOICES} svg`;
  const card = (id: string) => `[data-insights-card="${id}"]`;
  const LINK = 'a[href*="insights/quality"]';
  const TASKS = card("expensive-tasks");
  const COMPARISON = card("compare-periods");

  test("it stands on Summary while periods are compared, opens straight on its choices with no tile, offers each measure as an icon and a word, and the choice is kept in the address and across sections", () => {
    const COMPARED = `compare=1&from=${dayAgo(6)}&to=${dayAgo(0)}&p1_from=${dayAgo(13)}&p1_to=${dayAgo(7)}&model_id=opus`;
    const [tokens, chosen, moved] = render([
      { hash: `#/insights/summary?${COMPARED}`, texts: ["Output tokens, "], selectors: [BUTTON] },
      { hash: `#/insights/summary?${COMPARED}`, texts: ["Amount, "], press: [BUTTON, `${CHOICES}:nth-of-type(2)`], selectors: [BUTTON, CHOICES, ICONS, COMPARISON, TILE] },
      { hash: `#/insights/summary?${COMPARED}&measure=amount`, texts: ["How work held up"], press: [LINK], selectors: [BUTTON] },
    ]);
    expect(tokens!.found[BUTTON]).toEqual(["Measure: Tokens"]);
    expect(chosen!.hash).toContain("measure=amount");
    expect(chosen!.found[BUTTON]).toEqual(["Measure: Amount"]);
    expect(chosen!.found[CHOICES]).toEqual(["Tokens", "Amount"]);
    expect(chosen!.found[TILE]).toEqual([]);
    // One of each choice, and the mark of the chosen one.
    expect(chosen!.found[ICONS]).toHaveLength(3);
    expect(chosen!.found[COMPARISON]![0]).toContain("USD 2.50 est.2 of 3 runs priced");
    expect(moved!.hash).toContain("#/insights/quality");
    expect(moved!.hash).toContain("measure=amount");
    // No card of Quality draws a measure, so it shows no switch for one.
    expect(moved!.found[BUTTON]).toEqual([expect.stringMatching(/^Period: /)]);
  });

  test("the most expensive tasks rank by tokens and say so with nothing priced, draw no chart in two currencies, and their table shows both measures", () => {
    const CHART = `${TASKS} [data-item]`;
    const TABLE = `${TASKS} table`;
    const TOGGLE = `${TASKS} [data-action="toggle-view"]`;
    const [none, several, priced] = render([
      { hash: "#/insights/cost?model_id=gpt-6", texts: ["No task has a price"], selectors: [TASKS, CHART] },
      { hash: "#/insights/cost", texts: ["never added together"], selectors: [TASKS, CHART] },
      { hash: "#/insights/cost?model_id=opus", texts: ["Most expensive tasks"], press: [TOGGLE], selectors: [TABLE, TASKS] },
    ]);
    expect(none!.found[TASKS]![0]).toContain("No task has a price, so the tasks rank by output tokens.");
    expect(none!.found[CHART]).toEqual(["Task on gpt-6501 run"]);
    expect(several!.found[TASKS]![0]).toContain("3 of 5 runs priced");
    expect(several!.found[CHART]).toEqual([]);
    for (const words of ["Output tokens", "Amount", "1 of 1 run priced", "USD 2.00"]) expect(priced!.found[TABLE]![0]).toContain(words);
    expect(priced!.found[TASKS]![0]).toContain("1 task with no price is not ranked.");
  });
});
