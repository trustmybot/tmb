// Amounts on Insights over `tmb dashboard`: the reads return the amount and what it covers beside each
// token sum, under the same period and filters; and one Tokens or Amount switch, kept in the address,
// decides what every usage card draws, while its table shows both.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type InsightHosts, type InsightTokens } from "../../../src/dashboard/record/index.ts";
import type { UsageAmount } from "../../../src/dashboard/record/insights.ts";
import { type Actor, type Amount, openProjectStore, projectDbPath } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { pricedAt, unpriced } from "../../unit/dashboard/usage-amounts.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { renderSteps } from "./api-fixtures.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const HOUR_MS = 3_600_000;
const NOW = Date.now();
const hoursAgo = (hours: number) => new Date(NOW - hours * HOUR_MS).toISOString();
const dayAgo = (days: number) => hoursAgo(days * 24).slice(0, 10);

let scratch: string;
let dashboard: RunningDashboard;

const line = (model: string, low: number, currency = "USD") => ({ model, day: hoursAgo(30).slice(0, 10), currency, low, high: low, prices: [1] });
const missing = (model: string) => ({ model, day: hoursAgo(30).slice(0, 10), why: "before_first_price" as const });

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
  for (const [id, amount] of amounts) db.run("UPDATE runs SET amount = ? WHERE id = ?", [amount && JSON.stringify(amount), id]);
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
    const mix = await read<InsightHosts>("hosts");
    expect(mix.amount).toMatchObject({ runs: 5, priced: 3, partial: true });
    expect(mix.amount.totals.map(({ currency, low }) => [currency, low]).sort()).toEqual([["CNY", 7], ["USD", 2.5]]);
    const workers = mix.roles.find(({ role }) => role === "worker")!.hosts[0]!;
    expect(workers.amount).toMatchObject({ count: 2, tally: pricedAt(2.5, 2, 3, { partial: true, estimates: 2 }) });
  });

  /** Every sum of amounts anywhere in an answer. */
  const sumsIn = (value: unknown): UsageAmount[] => {
    if (typeof value !== "object" || value === null) return [];
    return ["priced" in value && "estimates" in value ? [value as UsageAmount] : [], ...Object.values(value).map(sumsIn)].flat();
  };

  test("every read counts its estimates by how the runs were billed: all of them while it is not known, none once billed by the token", async () => {
    const reads = ["tokens", "time", "quality", "flow", "work-mix", "models", "hosts", "cost", "summary", "prompts", "explore", "change-impact", "compare"];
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
  const COVERAGE = "[data-amount-coverage]";
  const card = (id: string) => `[data-insights-card="${id}"]`;
  const LINK = 'a[href*="insights/hosts"]';

  test("it opens on Tokens, offers each measure as an icon and a word, and the choice is kept in the address and across sections", () => {
    const [tokens, chosen, moved] = render([
      { hash: "#/insights/models?model_id=opus", texts: ["Output tokens per run by model"], selectors: [BUTTON, COVERAGE] },
      { hash: "#/insights/models?model_id=opus", texts: ["Amount per run by model"], press: [BUTTON, TILE, `${CHOICES}:nth-of-type(2)`], selectors: [BUTTON, CHOICES, ICONS, COVERAGE] },
      { hash: "#/insights/models?model_id=opus&measure=amount", texts: ["Amount per run by host"], press: [LINK], selectors: [BUTTON] },
    ]);
    expect(tokens!.found).toEqual({ [BUTTON]: ["Measure: Tokens"], [COVERAGE]: [] });
    expect(chosen!.hash).toBe("#/insights/models?model_id=opus&measure=amount");
    expect(chosen!.found[BUTTON]).toEqual(["Measure: Amount"]);
    expect(chosen!.found[CHOICES]).toEqual(["Tokens", "Amount"]);
    // One of each choice, and the mark of the chosen one.
    expect(chosen!.found[ICONS]).toHaveLength(3);
    for (const words of chosen!.found[COVERAGE]!) expect(words).toMatch(/^2 of 3 runs priced, some of their tokens with no price(, too few to compare)?\. An estimate: 2 of 2 priced runs are estimates/);
    expect(moved!.hash).toContain("#/insights/hosts");
    expect(moved!.hash).toContain("measure=amount");
    expect(moved!.found[BUTTON]).toEqual(["Measure: Amount"]);
  });

  test("a card with nothing priced, or in two currencies, says so and draws no chart; a table shows both measures", () => {
    const HOSTS = card("host-tokens");
    const CHART = `${HOSTS} [role="img"]`;
    const TABLE = `${HOSTS} table`;
    const TOGGLE = `${HOSTS} [data-action="toggle-view"]`;
    const [none, several, inTokens, inAmount] = render([
      { hash: "#/insights/hosts?model_id=gpt-6&measure=amount", texts: ["No amount to show"], selectors: [HOSTS, CHART] },
      { hash: "#/insights/hosts?measure=amount", texts: ["never added together"], selectors: [HOSTS, CHART] },
      { hash: "#/insights/hosts?model_id=opus", texts: ["Amount covers"], press: [TOGGLE], selectors: [TABLE] },
      { hash: "#/insights/hosts?model_id=opus&measure=amount", texts: ["Amount per run by host", "Amount covers"], selectors: [TABLE] },
    ]);
    expect(none!.found[HOSTS]![0]).toContain("0 of 1 run priced");
    expect(several!.found[HOSTS]![0]).toContain("3 of 5 runs priced");
    for (const step of [none!, several!]) expect(step.found[CHART]).toEqual([]);
    // The caption names the drawn measure, and the last columns the other one.
    expect(inTokens!.found[TABLE]![0]).toMatch(/^Output tokens per run by host.*Median amount/s);
    expect(inAmount!.found[TABLE]![0]).toMatch(/^Amount per run by host.*Median output tokens/s);
    for (const step of [inTokens!, inAmount!]) expect(step.found[TABLE]![0]).toContain("2 of 3 runs priced");
  });
});
