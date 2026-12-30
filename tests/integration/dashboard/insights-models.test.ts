// The Models tab over `tmb dashboard`: GET /api/insights/models follows the period and every filter,
// keeps roles, hosts and main sessions apart, and compares with a baseline only when asked; and the
// tab draws the shares, the spreads, the averages and, in Compare Periods, each model's change.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { InsightModels } from "../../../src/dashboard/answers/index.ts";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { NO_FILTERS } from "../../../src/dashboard/record/insights.ts";
import { RUN_PAGE_SIZE } from "../../../src/dashboard/record/run-filters.ts";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { type Actor, openProjectStore, projectDbPath } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { openRecord } from "../../lib/record.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { readApi, renderSteps } from "./api-fixtures.ts";
import { SUBSCRIPTION_VENDORS } from "./start-dashboard.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const OPUS = "claude-opus-5-5";
const HOUR_MS = 3_600_000;
const DAY_HOURS = 24;
/** The clock is read once, so a run lasts exactly the hours between its start and its end. */
const NOW = Date.now();
const hoursAgo = (hours: number) => new Date(NOW - hours * HOUR_MS).toISOString();
/** Period 1 as the 90 days that hold the older runs too, Period 2 the default 30. */
const BASELINE = "p1_days=90";

let scratch: string;
let dashboard: RunningDashboard;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-models-")));
  gitRepo(scratch, { "README.md": "models\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const task = () => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "Charts" }), title: "Task", state: "in_progress", kind: "code" });
    const run = (host: string, role: string, { model, ...of }: { model?: string; effort?: string; taskId?: string }, hours: number, output: number | null) => {
      const actor = { kind: "agent", role, host } as Actor;
      const id = store.appendRun(actor, { role, startedAt: hoursAgo(hours), ...of });
      const cost = output === null ? null : [{ model: model ?? "unnamed", inputTokens: 1, outputTokens: output, cacheReadTokens: 100, cacheWriteTokens: 0 }];
      store.endRun(actor, id, { endedAt: hoursAgo(hours - 1), outcome: "finished", ...(model === undefined ? {} : { model }), cost, usage: { usageSource: "transcript", toolCalls: 1 } });
    };
    const shared = task();
    for (let i = 0; i < 20; i++) run("claude-code", "worker", { model: OPUS, effort: "high", taskId: i < 2 ? shared : task() }, 30 + i, 1000 * (i + 1));
    run("claude-code", "worker", { model: "claude-haiku-5-5", effort: "low", taskId: task() }, 30, 70);
    run("claude-code", "worker", { model: "claude-haiku-5-5", effort: "low", taskId: task() }, 31, null);
    run("codex", "reviewer", { model: "gpt-6", taskId: shared }, 32, 300);
    run("claude-code", "worker", {}, 33, 40);
    for (let i = 0; i < 40; i++) run("claude-code", "worker", { model: OPUS, taskId: task() }, 40 * DAY_HOURS + i, 2000);
    store.backdated(hoursAgo(30), () => store.openSession({ host: "claude-code", hostSessionId: "planner", role: "planner" }));
    store.backdated(hoursAgo(29), () => store.endSession("claude-code", "planner", [{ model: OPUS, inputTokens: 1, outputTokens: 90_000, cacheReadTokens: 0, cacheWriteTokens: 0 }]));
  } finally {
    store.close();
  }
  // Runs from before a host's provider was recorded: their subscription alone tells who served them.
  const db = new Database(projectDbPath(scratch));
  db.run("UPDATE runs SET billing = 'subscription' WHERE model IS NOT NULL");
  db.close();
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function read(query = ""): Promise<InsightModels> {
  const res = await fetch(new URL(`api/insights/models${query}`, dashboard.url));
  expect(res.status).toBe(200);
  return (await res.json()) as InsightModels;
}

const countsOf = (mix: InsightModels) => mix.modelIds.map(({ role, host, name, runs }) => [role, host, name, runs]);

describe("the read", () => {
  test("each role and host apart, with tokens and time per run and per task, and the main session in none of them", async () => {
    const mix = await read();
    expect(countsOf(mix)).toEqual([["reviewer", "codex", "gpt-6", 1], ["worker", "claude-code", OPUS, 20], ["worker", "claude-code", "claude-haiku-5-5", 2], ["worker", "claude-code", null, 1]]);
    expect(mix.modelIds[1]).toMatchObject({
      few: false,
      tasks: 19,
      perRun: { outputTokens: { count: 20, median: 10_000, mean: 10_500, q1: 5000, q3: 15_000, p10: 2000, p90: 18_000, values: null }, durationMs: { median: HOUR_MS } },
      perTask: { outputTokens: { count: 19, p90: null } },
    });
    expect(mix.modelIds[2]).toMatchObject({ few: true, perRun: { outputTokens: { count: 1, notMeasured: 1, values: [70], q1: null } } });
    expect(mix).toMatchObject({ runs: 24, notMeasured: 1, sessions: [{ role: "planner", name: OPUS, sessions: 1, outputTokens: { median: 90_000 } }], sessionsMeasured: 1, baseline: null });
    expect(mix.shares.find(({ role }) => role === "worker")!.vendors.map(({ name, runs }) => [name, runs])).toEqual([["Anthropic", 22], [null, 1]]);
  });

  test("the period and the role, model and effort filters each narrow it, the slots staying", async () => {
    const whole = await read();
    expect((await read("?days=90")).runs).toBe(64);
    expect(countsOf(await read("?role=reviewer"))).toEqual([["reviewer", "codex", "gpt-6", 1]]);
    expect((await read(`?model_id=${OPUS}`)).runs).toBe(20);
    expect((await read("?model_id=~none")).modelIds).toMatchObject([{ name: null, runs: 1 }]);
    const low = await read("?effort=low");
    expect(countsOf(low)).toEqual([["worker", "claude-code", "claude-haiku-5-5", 2]]);
    expect(low).toMatchObject({ sessions: [] });
    expect(low.sessionsLeftOut).toContain("effort");
    expect(low.modelIds[0]!.slot).toBe(whole.modelIds[2]!.slot);
    expect((await fetch(new URL("api/insights/models?days=5", dashboard.url))).status).toBe(400);
  });

  test("a baseline gives each model's change under the same filters with its intervals, and too few in either period no change", async () => {
    const { compared } = await read(`?${BASELINE}`);
    const changeOf = (name: string) => compared[0]!.changes.find((held) => held.name === name)!;
    expect(changeOf(OPUS)).toMatchObject({ before: { value: 2000, basis: 60, interval: { low: 2000 } }, after: { value: 10_000, basis: 20, interval: { high: expect.any(Number) } }, change: { kind: "change", amount: 400, word: "more" } });
    expect(changeOf("gpt-6").change.kind).toBe("too_few");
    expect((await read(`?${BASELINE}&role=reviewer`)).compared[0]!.changes.map(({ name }) => name)).toEqual(["gpt-6"]);
  });

  test("each later period has its own days and every model's change from the same baseline, in one order of models", async () => {
    const [two, three] = [await read(`?${BASELINE}`), await read(`?${BASELINE}&p3_days=90&p4_days=7`)];
    expect(three.compared).toHaveLength(3);
    expect(three.compared[0]!.changes).toEqual(two.compared[0]!.changes);
    for (const { changes } of three.compared) expect(changes.map(({ role, host, name }) => [role, host, name])).toEqual(three.compared[0]!.changes.map(({ role, host, name }) => [role, host, name]));
    const same = three.compared[1]!.changes.find(({ name }) => name === OPUS)!;
    expect(same.after).toEqual(same.before);
    expect(same.change).toEqual({ kind: "no_clear_difference" });
    expect([three.compared[1]!.from, three.compared[1]!.to]).toEqual([three.baseline!.from, three.baseline!.to]);
  });
});

test("the vendor is who served each run, whoever made its model, and choosing it still offers the model's ID", () => {
  const SERVED: ReadonlyArray<[provider: string | null, billing: string | null, runs: number]> = [["openrouter", "api", 4], ["local", null, 3], [null, "subscription", 2], [null, null, 1]];
  const record = openRecord();
  const db = new Database(record.path);
  try {
    for (const [provider, billing, runs] of SERVED) {
      for (let i = 0; i < runs; i++) db.query("UPDATE runs SET provider = ?, billing = ?, model = ? WHERE id = ?").run(provider, billing, OPUS, record.store.appendRun(PLANNER, { role: "worker", startedAt: hoursAgo(1) }));
    }
    const queries = new RecordQueries(db, undefined, undefined, SUBSCRIPTION_VENDORS);
    const scopeOf = (vendor: Array<string | null>) => ({ period: { from: null, to: hoursAgo(0).slice(0, 10) }, tzOffset: 0, filters: { ...NO_FILTERS, vendor } });
    const vendorsOf = (vendor: Array<string | null>) => queries.insights.insightModels(scopeOf(vendor)).vendors.map(({ name, runs }) => [name, runs]);
    expect(vendorsOf([])).toEqual([["OpenRouter", 4], ["Local", 3], ["Anthropic", 2], [null, 1]]);
    expect(vendorsOf(["Anthropic"])).toEqual([["Anthropic", 2]]);
    expect(vendorsOf([null])).toEqual([[null, 1]]);
    const slots = (vendor: Array<string | null>) => queries.insights.insightModels(scopeOf(vendor)).vendors.map(({ slot }) => slot);
    expect(slots(["OpenRouter"])).toEqual([slots([])[0]!]);
    expect(queries.insights.insightFilterOptions(scopeOf(["OpenRouter"])).model_id).toEqual([{ value: OPUS, runs: 4, sessions: 0 }]);
  } finally {
    db.close();
    record.close();
  }
});

test("family and model are what the models table says of a run's ID, whatever its name tells, a part it leaves empty is unknown, and the table is read once", () => {
  const LISTED: ReadonlyArray<[id: string | null, row: [family: string | null, model: string | null] | null, runs: number]> = [["claude-opus-5-6", ["Gemini", "Pro"], 4], ["gpt-6.2-sol", ["GPT", null], 3], ["claude-sonnet-5", null, 2], [null, null, 1]];
  const record = openRecord();
  const db = new Database(record.path);
  try {
    for (const [id, row, runs] of LISTED) {
      if (row !== null) db.query("INSERT INTO models (id, family, model) VALUES (?, ?, ?)").run(id, ...row);
      for (let i = 0; i < runs; i++) db.query("UPDATE runs SET model = ? WHERE id = ?").run(id, record.store.appendRun(PLANNER, { role: "worker", startedAt: hoursAgo(1) }));
    }
    let lookups = 0;
    const counted = new Proxy(db, { get: (target, key) => (key !== "query" ? Reflect.get(target, key) : (sql: string) => ((lookups += Number(sql.includes("FROM models"))), target.query(sql))) });
    const queries = new RecordQueries(counted);
    const scopeOf = (filters: Partial<typeof NO_FILTERS> = {}) => ({ period: { from: null, to: hoursAgo(0).slice(0, 10) }, tzOffset: 0, filters: { ...NO_FILTERS, ...filters } });
    const mix = queries.insights.insightModels(scopeOf());
    expect(lookups).toBe(1);
    const named = (groups: ReadonlyArray<{ name: string | null; runs: number }>) => groups.map(({ name, runs }) => [name, runs]);
    const [families, models] = [[["GPT", 3], ["Gemini", 4], ["unknown", 2], [null, 1]], [["Pro", 4], ["unknown", 5], [null, 1]]];
    const byName = (rows: unknown[][]) => rows.toSorted(([a], [b]) => String(a).localeCompare(String(b)));
    expect([mix.families, mix.shares[0]!.families].map((groups) => byName(named(groups)))).toEqual([byName(families), byName(families)]);
    expect([mix.models, mix.shares[0]!.models].map((groups) => byName(named(groups)))).toEqual([byName(models), byName(models)]);
    const offered = queries.insights.insightFilterOptions(scopeOf({ family: ["Gemini"], model_id: ["claude-opus-5-6", "gpt-6.2-sol"] }));
    expect(offered.model.map(({ value }) => value)).toEqual(["Pro"]);
    expect(offered.model_id).toEqual([{ value: "claude-opus-5-6", runs: 4, sessions: 0 }]);
    expect(queries.insights.insightModels(scopeOf({ family: ["Claude"] })).runs).toBe(0);
    expect(queries.insights.insightModels(scopeOf({ model: ["unknown"] })).modelIds.map(({ name }) => name).sort()).toEqual(["claude-sonnet-5", "gpt-6.2-sol"]);
  } finally {
    db.close();
    record.close();
  }
});

test("`tmb dashboard` takes from every registered adapter the vendor of its host's subscription", async () => {
  const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-vendors-")));
  let served: RunningDashboard | undefined;
  try {
    gitRepo(folder, { "README.md": "vendors\n" });
    const opened = openProjectStore(folder, { create: true });
    if (!opened.ok) throw opened.error;
    for (const { id: host } of HOST_ADAPTERS) opened.store.appendRun({ kind: "agent", role: "worker", host }, { role: "worker", startedAt: hoursAgo(1) });
    opened.store.close();
    const db = new Database(projectDbPath(folder));
    db.run("UPDATE runs SET billing = 'subscription'");
    db.close();
    served = await spawnDashboard(folder);
    const { vendors } = await readApi<InsightModels>(new URL("api/insights/models", served.url));
    expect(Object.fromEntries(vendors.map(({ host, name }) => [host, name]))).toEqual({ "claude-code": "Anthropic", codex: "OpenAI", antigravity: "Google" });
  } finally {
    served?.process.kill("SIGTERM");
    rmSync(folder, { recursive: true, force: true });
  }
});

function render(steps: RenderStep[]): RenderedStep[] {
  return renderSteps(dashboard.url, steps, ["[]"]);
}

test("the tab: shares with a bar list, spreads with the models on few runs in a line, and averages; the address picks the vendor; the change only in Compare Periods", () => {
  const CHOSEN = '[aria-label="Share by"] [aria-checked="true"]';
  const SHARE_OF = '[aria-label="Share of"] [aria-checked="true"]';
  const SECTIONS = '[data-insights-card="model-tokens"] [data-model-section]';
  const CHANGE = '[data-insights-card="model-changes"]';
  const FEW = '[data-insights-card="model-tokens"] [data-too-few]';
  const RINGS = '[data-insights-card="model-share"] [data-slice]';
  const AVERAGES_HEADING = '[data-insights-card="model-averages"] thead tr:first-child th:first-child';
  const [byModel, compared, tokens] = render([
    { hash: "#/insights/models", texts: ["Average and median by model", "worker: 23 runs", "Main sessions, apart from every run"], selectors: [CHOSEN, SHARE_OF, SECTIONS, CHANGE, AVERAGES_HEADING, FEW, RINGS] },
    { hash: `#/insights/models?compare=1&${BASELINE}&share_by=vendor`, texts: ["Change in tokens per run by model", "400% more", "no clear difference", "worker: 23 runs"], selectors: [CHOSEN, CHANGE] },
    { hash: "#/insights/models?share_by=vendor&share_of=tokens", texts: ["Share of output tokens by vendor", "measured runs"], selectors: [CHOSEN, SHARE_OF] },
  ]);
  expect(byModel!.found[CHOSEN]).toEqual(["Model"]);
  expect(byModel!.found[SHARE_OF]).toEqual(["Runs"]);
  expect(tokens!.found[CHOSEN]).toEqual(["Vendor"]);
  expect(tokens!.found[SHARE_OF]).toEqual(["Output tokens"]);
  expect(tokens!.labels.join("\n")).toMatch(/Anthropic used \d+% of the output tokens of the worker role, on \d+ measured runs/);
  expect(byModel!.found[SECTIONS]).toHaveLength(1);
  expect(new Set(byModel!.found[AVERAGES_HEADING])).toEqual(new Set(["Model ID"]));
  expect(byModel!.found[CHANGE] ?? []).toEqual([]);
  const labels = byModel!.labels.join("\n");
  for (const words of ["Opus: 20 runs, 87% · on claude-code", `${OPUS}: median 10,000, average 10,500, middle half 5,000 to 15,000, 10th to 90th percentile 2,000 to 18,000, on 20 runs`, "reviewer. Opens this 1 run in Runs & Gates"]) expect(labels).toContain(words);
  expect(labels).not.toContain("each a point");
  expect(byModel!.found[FEW]).toEqual(["Too few runs to compare: gpt-6 (reviewer on codex, 1 run), claude-haiku-5-5 (worker on claude-code, 1 run), No model recorded (worker on claude-code, 1 run)"]);
  expect(byModel!.found[RINGS]).toEqual([]);
  expect(compared!.found[CHOSEN]).toEqual(["Vendor"]);
  expect(compared!.labels.join("\n")).toContain("Anthropic: 22 runs, 96%");
  expect(compared!.found[CHANGE]).toHaveLength(1);
  expect(compared!.reads.some((url) => url.includes("/api/insights/models?") && url.includes(BASELINE))).toBe(true);
});

describe("the runs behind a mark", () => {
  const LISTED = "main li[data-hover-highlight-row]";
  const linkOf = (card: string, words: string) => `[data-insights-card="${card}"] a[aria-label^="${words}"]`;

  test("a bar, a segment of a filtered card and a model's row each open Runs & Gates listing exactly the runs it counted", async () => {
    const CASES: [hash: string, card: string, words: string, runs: number][] = [
      ["#/insights/models", "model-share", "Opus: 20 runs", 20],
      ["#/insights/models", "model-share", "No model recorded: 1 run", 1],
      ["#/insights/models", "model-share", "reviewer. Opens", 1],
      ["#/insights/models?share_by=family", "model-share", "Claude: 22 runs", 22],
      ["#/insights/models?days=90", "model-share", "Opus: 60 runs", 60],
      ["#/insights/models?share_by=vendor", "model-share", "Not recorded: 1 run", 1],
      ["#/insights/models?share_by=vendor&effort=low", "model-share", "Anthropic: 2 runs", 2],
      ["#/insights/models", "model-averages", "claude-haiku-5-5. Opens", 2],
      ["#/insights/hosts", "host-share", "reviewer. Opens", 1],
    ];
    for (const [hash, card, words, runs] of CASES) {
      const [opened] = render([{ hash, texts: ["Remote checks"], press: [linkOf(card, words)], selectors: [LISTED] }]);
      expect(opened!.hash).toStartWith("#/runs?kind=run&");
      expect([words, opened!.found[LISTED]!.length]).toEqual([words, Math.min(runs, RUN_PAGE_SIZE)]);
      const res = await fetch(new URL(`api/run-totals?${opened!.hash.split("?")[1]}&tz_offset=${-new Date().getTimezoneOffset()}`, dashboard.url));
      expect([words, ((await res.json()) as { runs: number }).runs]).toEqual([words, runs]);
    }
  });
});

test("the Tokens card switches its figure from the control on it, in the address", () => {
  const [chosen, amount] = render([
    { hash: "#/insights/models", texts: ["Cache read share"], press: ['[aria-label="Tokens card shows"] button:nth-of-type(3)'], selectors: ['[data-insights-card="output-tokens"] h2, [data-insights-card="output-tokens"] h3', '[aria-label="Tokens card shows"] [aria-checked="true"]'] },
    { hash: "#/insights/models?measure=amount&tokens_of=toolUses", texts: ["Amount"], selectors: ['[aria-label="Tokens card shows"]'] },
  ]);
  expect(chosen!.hash).toBe("#/insights/models?tokens_of=cacheShare");
  expect(Object.values(chosen!.found).map((texts) => texts[0])).toEqual([expect.stringContaining("Cache read share"), "Cache read share"]);
  expect(chosen!.labels.join("\n")).toContain("Cache read share in the last 30 days: ");
  expect(Object.values(amount!.found)[0]).toEqual([]);
});
