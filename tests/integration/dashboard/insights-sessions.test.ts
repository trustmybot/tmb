// The Insights reads and page count the conversations beside the worker and reviewer runs, run as `tmb dashboard`
// over a workspace of two repos: a conversation counts once however many sessions it has, one with no cost is not
// measured, a worker host's session with a cost of its own counts as a run, and a repo or an effort filter leaves
// conversations out in words.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, type AmountLine, type MissingAmount, openProjectStore, type PublishedPrice, projectDbPath, writeSetting } from "../../../src/engine/index.ts";
import type { ComparedMeasure, InsightCompare, InsightFilterOptions, InsightTokens, Row } from "../../../src/dashboard/web/api/index.ts";
import { parseFilters, RecordQueries } from "../../../src/dashboard/record/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { readApi, renderSteps } from "./api-fixtures.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const DAY_MS = 86_400_000;
const REPOS = ["shop", "lint"] as const;

const dayBack = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
const noon = (daysAgo: number) => `${dayBack(daysAgo)}T12:00:00.000Z`;
const usage = (model: string, input: number, output: number, cacheRead: number, cacheWrite: number) => ({ model, inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite });
const SYNTHETIC = usage("<synthetic>", 0, 0, 0, 0);

let scratch: string;
let dashboard: RunningDashboard;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-sessions-")));
  for (const repo of REPOS) gitRepo(path.join(scratch, repo), { "README.md": `${repo}\n` });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  const times: Array<[startedAt: string, endedAt: string | null, id: string]> = [];
  try {
    writeSetting(store, HUMAN, "repos", { shop: { base_branch: "main" }, lint: { base_branch: "main" } });
    const repoId = store.registerRepo(HUMAN, "shop");
    const issueId = store.createIssue(PLANNER, { title: "Charts", repoId });
    const taskId = store.appendTask(PLANNER, { issueId, title: "Count", state: "in_progress", kind: "code", repo: "shop", baseCommit: COMMIT });

    const session = (hostSessionId: string, daysAgo: number, cost: ReturnType<typeof usage>[] | null, options: { role?: string; endedDaysAgo?: number } = {}) => {
      const id = store.backdated(noon(daysAgo), () => store.openSession({ host: "claude-code", hostSessionId, role: options.role ?? "planner" }));
      const { endedDaysAgo } = options;
      if (endedDaysAgo !== undefined) store.backdated(noon(endedDaysAgo), () => store.endSession("claude-code", hostSessionId, cost));
      times.push([noon(daysAgo), options.endedDaysAgo === undefined ? null : noon(options.endedDaysAgo), id]);
      return id;
    };
    // Two measured: one of two models that ran from 5 days ago to 2 days ago, one of a day.
    const long = session("long", 5, [SYNTHETIC, usage("opus", 10, 1000, 5000, 20), usage("haiku", 1, 7, 0, 0)], { endedDaysAgo: 2 });
    session("short", 1, [usage("opus", 5, 300, 100, 2)], { endedDaysAgo: 1 });
    // Three not measured: still in progress, ended with no cost, and with the synthetic entry alone.
    session("open", 1, null);
    session("no-cost", 3, null, { endedDaysAgo: 3 });
    session("synthetic", 3, [SYNTHETIC], { endedDaysAgo: 3 });
    // A host whose main agent is a worker: its session is no conversation, and counts as a run under its own role.
    session("worker-host", 1, [usage("opus", 9000, 9000, 9000, 9000)], { role: "worker", endedDaysAgo: 1 });

    const run = (actor: Actor, role: string, cost: ReturnType<typeof usage>[] | null) => {
      const id = store.appendRun({ ...actor, session: long } as Actor, { role, taskId, startedAt: noon(1), effort: "high" });
      store.endRun(actor, id, { endedAt: new Date(Date.parse(noon(1)) + 60_000).toISOString(), outcome: "finished", model: "opus", cost, usage: { usageSource: "transcript", toolCalls: 2, tools: { Read: { calls: 2, resultChars: 1 } } } });
    };
    run(WORKER, "worker", [usage("opus", 100, 50, 300, 10)]);
    run(REVIEWER, "reviewer", [usage("sonnet", 20, 4, 30, 1)]);
    run(WORKER, "worker", null);
  } finally {
    store.close();
  }
  // The store starts and ends a session now; the period needs them days back.
  const db = new Database(projectDbPath(scratch));
  try {
    for (const [startedAt, endedAt, id] of times) db.query("UPDATE sessions SET started_at = ?, ended_at = ? WHERE id = ?").run(startedAt, endedAt, id);
    for (const table of ["sessions", "runs"]) db.run(`UPDATE ${table} SET billing = 'subscription'`);
  } finally {
    db.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function read<T>(route: string): Promise<T> {
  return readApi<T>(new URL(`api/insights/${route}`, dashboard.url));
}

function render(steps: RenderStep[]): RenderedStep[] {
  return renderSteps(dashboard.url, steps, [], { TZ: "UTC" });
}

const totals = (tokens: InsightTokens) => {
  const models = tokens.buckets.flatMap((b) => [...b.models, ...b.mainModels]);
  const sum = (kind: "input" | "output" | "cacheRead" | "cacheWrite") => models.reduce((n, m) => n + m[kind], 0);
  return { input: sum("input"), output: sum("output"), cacheRead: sum("cacheRead"), cacheWrite: sum("cacheWrite") };
};
const byKey = (compared: InsightCompare) => Object.fromEntries(compared.measures.map((m) => [m.key, m])) as Record<string, ComparedMeasure>;

const RUN_TOTALS = { input: 120, output: 54, cacheRead: 330, cacheWrite: 11 };
const SESSION_TOTALS = { input: 16, output: 1307, cacheRead: 5100, cacheWrite: 22 };
const WORKER_HOST_TOTALS = { input: 9000, output: 9000, cacheRead: 9000, cacheWrite: 9000 };
const ALL_TOTALS = { input: 9136, output: 10361, cacheRead: 14430, cacheWrite: 9033 };

describe("with no repo filter", () => {
  test("each token total is the measured runs' tokens plus the measured conversations' own; the ones with no cost are counted apart and add nothing", async () => {
    const tokens = await read<InsightTokens>("tokens?days=7");
    expect(totals(tokens)).toEqual(ALL_TOTALS);
    expect(tokens).toMatchObject({ runs: 3, notMeasured: 1, conversations: 2, conversationsNotMeasured: 3, conversationsLeftOut: [] });
  });

  test("a session's usage is in the bucket it was observed in, not the one it started in, and the synthetic entry is no model", async () => {
    const { buckets } = await read<InsightTokens>("tokens?days=7");
    const on = (daysAgo: number) => buckets.find((b) => b.from === dayBack(daysAgo))!;
    expect(on(2)).toMatchObject({ runs: 0, conversations: 1, models: [], mainModels: [{ role: "planner", model: "haiku", output: 7, conversations: 1 }, { role: "planner", model: "opus", output: 1000, conversations: 1 }] });
    expect(on(5)).toMatchObject({ conversations: 0, conversationsNotMeasured: 0, mainModels: [] });
    expect(on(3)).toMatchObject({ conversations: 0, conversationsNotMeasured: 2, mainModels: [] });
    expect(on(1).models.find((m) => m.model === "opus")).toMatchObject({ output: 50, runs: 1 });
    expect(on(1).mainModels.find((m) => m.role === "planner")).toMatchObject({ model: "opus", output: 300, conversations: 1 });
    expect(on(1).mainModels.find((m) => m.role === "worker")).toMatchObject({ model: "opus", output: 9000, conversations: 0 });
    expect(buckets.flatMap((b) => [...b.models, ...b.mainModels].map((m) => m.model))).not.toContain("<synthetic>");
  });

  test("Compare Periods' token totals count conversations; its measures per run and its cache hit share do not", async () => {
    const compared = await read<InsightCompare>(`compare?days=7&p1_from=${dayBack(41)}&p1_to=${dayBack(39)}`);
    const m = byKey(compared);
    expect(compared.periods[1]!).toMatchObject({ runs: 3, notMeasured: 1, conversations: 2, conversationsNotMeasured: 3 });
    expect(m.outputTokens!.periods[1]!).toMatchObject({ value: ALL_TOTALS.output, basis: 5, conversations: 2 });
    const all = ALL_TOTALS.input + ALL_TOTALS.output + ALL_TOTALS.cacheRead + ALL_TOTALS.cacheWrite;
    expect(m.totalTokens!.periods[1]!.value).toBe(all);
    expect(m.tokensPerRun!).toMatchObject({ name: "Total tokens per run", periods: [{}, { value: (RUN_TOTALS.input + RUN_TOTALS.output + RUN_TOTALS.cacheRead + RUN_TOTALS.cacheWrite) / 2, basis: 2 }] });
    expect(m.cacheHitShare!.periods[1]!).toMatchObject({ value: expect.closeTo(RUN_TOTALS.cacheRead / (RUN_TOTALS.input + RUN_TOTALS.cacheRead + RUN_TOTALS.cacheWrite), 10), basis: 2 });
    expect(m.agentRuns!.periods[1]!).toMatchObject({ value: 3, basis: 3 });
    expect(m.toolCallsPerRun!.periods[1]!).toMatchObject({ value: 2, basis: 3 });
    expect(m.medianRunDurationMs!.periods[1]!).toMatchObject({ value: 60_000, basis: 3 });
    // A day with only conversations not measured has no value, never 0.
    expect(compared.periods[1]!.buckets.find((b) => b.from === dayBack(3))!.outputTokens).toBeNull();
  });

  test("a period with only conversations in it has data", async () => {
    const compared = await read<InsightCompare>(`compare?from=${dayBack(2)}&to=${dayBack(2)}&p1_from=${dayBack(41)}&p1_to=${dayBack(39)}`);
    expect([compared.periods[0]!.hasData, compared.periods[1]!.hasData]).toEqual([false, true]);
  });
});

describe("the filters", () => {
  test("Role offers planner with its count of conversations, and Model ID counts a conversation under each model of its cost", async () => {
    const options = await read<InsightFilterOptions>("filters?days=7");
    expect(options.role).toEqual([
      { value: "planner", runs: 0, conversations: 5 },
      { value: "worker", runs: 3, conversations: 0 },
      { value: "reviewer", runs: 1, conversations: 0 },
    ]);
    expect(options.model_id).toEqual([
      { value: "opus", runs: 4, conversations: 2 },
      { value: "haiku", runs: 0, conversations: 1 },
    ]);
    expect(options.effort).toEqual([{ value: "high", runs: 3, conversations: 0 }]);
  });

  test("only planner leaves only its conversations' tokens; only worker and reviewer leave the runs' and the worker host's session", async () => {
    const planner = await read<InsightTokens>("tokens?days=7&role=planner");
    expect(totals(planner)).toEqual(SESSION_TOTALS);
    expect(planner).toMatchObject({ runs: 0, notMeasured: 0, conversations: 2, conversationsNotMeasured: 3 });
    const others = await read<InsightTokens>("tokens?days=7&role=worker&role=reviewer");
    expect(totals(others)).toEqual({ input: RUN_TOTALS.input + WORKER_HOST_TOTALS.input, output: RUN_TOTALS.output + WORKER_HOST_TOTALS.output, cacheRead: RUN_TOTALS.cacheRead + WORKER_HOST_TOTALS.cacheRead, cacheWrite: RUN_TOTALS.cacheWrite + WORKER_HOST_TOTALS.cacheWrite });
    expect(others).toMatchObject({ runs: 3, conversations: 0, conversationsNotMeasured: 0 });
  });

  test("a model keeps the conversations that used it, with that model's tokens alone", async () => {
    expect(totals(await read<InsightTokens>("tokens?days=7&model_id=haiku"))).toEqual({ input: 1, output: 7, cacheRead: 0, cacheWrite: 0 });
    expect(await read<InsightTokens>("tokens?days=7&model_id=haiku")).toMatchObject({ runs: 0, conversations: 1, conversationsNotMeasured: 0 });
  });

  test("a vendor keeps every conversation it served, one that used no tokens included, until a family is chosen too", async () => {
    const all = await read<InsightTokens>("tokens?days=7");
    expect(all).toMatchObject({ conversations: 2, conversationsNotMeasured: 3 });
    expect(await read<InsightTokens>("tokens?days=7&vendor=Anthropic")).toEqual(all);
    expect(await read<InsightTokens>("tokens?days=7&vendor=OpenAI")).toMatchObject({ runs: 0, conversations: 0, conversationsNotMeasured: 0 });
    expect(await read<InsightTokens>("tokens?days=7&vendor=Anthropic&family=Claude&model=Opus")).toMatchObject({ conversations: 2, conversationsNotMeasured: 0 });
    expect((await read<InsightFilterOptions>("filters?days=7")).vendor).toEqual([{ value: "Anthropic", runs: 4, conversations: 5 }]);
  });

  test("no model recorded counts no conversation that used no tokens, though with no filter they are not measured", async () => {
    expect(await read<InsightTokens>("tokens?days=7")).toMatchObject({ conversationsNotMeasured: 3 });
    expect(await read<InsightTokens>("tokens?days=7&model_id=~none")).toMatchObject({ runs: 0, notMeasured: 0, conversations: 0, conversationsNotMeasured: 0 });
    expect((await read<InsightFilterOptions>("filters?days=7&model_id=~none")).model_id.find((o) => o.value === null)).toEqual({ value: null, runs: 0, conversations: 0 });
  });

  test("an effort leaves conversations out and says so, none recorded included", async () => {
    const high = await read<InsightTokens>("tokens?days=7&effort=high");
    expect(totals(high)).toEqual(RUN_TOTALS);
    expect(high).toMatchObject({ conversations: 0, conversationsNotMeasured: 0, conversationsLeftOut: ["effort"] });
    expect(await read<InsightTokens>("tokens?days=7&effort=~none")).toMatchObject({ conversations: 0, conversationsLeftOut: ["effort"] });
    expect((await read<InsightFilterOptions>("filters?days=7&effort=high")).role.find((o) => o.value === "planner")).toEqual({ value: "planner", runs: 0, conversations: 0 });
  });
});

describe("with a repo filter", () => {
  test("every token read leaves conversations out and names the repo as why", async () => {
    const tokens = await read<InsightTokens>("tokens?days=7&repo=shop");
    expect(totals(tokens)).toEqual(RUN_TOTALS);
    expect(tokens).toMatchObject({ runs: 2, conversations: 0, conversationsNotMeasured: 0, conversationsLeftOut: ["repo"] });
    const compared = await read<InsightCompare>("compare?days=7&repo=shop");
    expect(compared.conversationsLeftOut).toEqual(["repo"]);
    expect(byKey(compared).outputTokens!.periods[1]!).toMatchObject({ value: RUN_TOTALS.output, conversations: 0 });
    expect((await read<InsightFilterOptions>("filters?days=7&repo=shop")).role.map((o) => o.value)).toEqual(["worker", "reviewer"]);
  });
});

describe("the page", () => {
  const LEFT_OUT = "[data-conversations-left-out]";

  test("names runs and conversations apart on the tokens card", () => {
    const [page, compared] = render([
      { hash: "#/insights/cost?days=7", texts: ["Tokens per day"], selectors: ["[data-basis]", "[data-not-measured]", LEFT_OUT] },
      { hash: "#/insights?days=7&compare=1", texts: ["Output tokens, both periods", "Conversations not measured"], selectors: [LEFT_OUT] },
    ]);
    expect(page!.found["[data-basis]"]!.filter((t) => t === "On 3 measured runs and 2 measured conversations, too few to compare")).toHaveLength(1);
    expect(page!.found["[data-not-measured]"]!.filter((t) => t === "1 run and 3 conversations not measured")).toHaveLength(1);
    expect(page!.found[LEFT_OUT] ?? []).toEqual([]);
    expect(compared!.text).toContain("Conversations not measured, left out of every token figure: 0 in Period 1, 3 in Period 2.");
  });

  test("with a repo chosen, the tokens card says conversations are not counted for one repo", () => {
    const [page] = render([{ hash: "#/insights/cost?days=7&repo=shop", texts: ["not counted for one repo"], selectors: [LEFT_OUT] }]);
    expect(page!.found[LEFT_OUT]).toEqual([expect.stringMatching(/^Conversations are not counted for one repo/)]);
  });

  test("the tokens card says nothing of sessions with one total for several days when there are none", () => {
    const [page] = render([{ hash: "#/insights/cost?days=7", texts: ["Tokens per day"], selectors: ["[data-undated-sessions]"] }]);
    expect(page!.found["[data-undated-sessions]"] ?? []).toEqual([]);
  });

  test("with an effort chosen, the tokens card says conversations are left out", () => {
    const [page] = render([{ hash: "#/insights/cost?days=7&effort=high", texts: ["a conversation records no effort"], selectors: [LEFT_OUT] }]);
    expect(page!.found[LEFT_OUT]).toHaveLength(1);
  });
});

describe("Runs & Gates under the same filters", () => {
  const list = async (route: string) => {
    const res = await fetch(new URL(`api/${route}`, dashboard.url));
    expect(res.status).toBe(200);
    return (await res.json()) as Row[];
  };
  const shown = (rows: Row[]) => rows.map((s) => ({ runs: s["runs"], unmeasured: s["unmeasured"], tokens: (s["tokens"] as Row[]).map((t) => [t["model"], t["output"]]) }));

  test("the runs read keeps the runs of the chosen vendor, family, model and effort, before it takes the newest", async () => {
    expect(await list("runs?vendor=Anthropic&family=Claude&model=Opus&model_id=opus&effort=high")).toHaveLength(3);
    expect(await list("runs?vendor=OpenAI&vendor=Anthropic")).toHaveLength(3);
    for (const none of ["vendor=OpenAI", "family=GPT", "model_id=haiku", "model_id=~none", "effort=~none", "model_id=opus&effort=low"]) expect(await list(`runs?${none}`)).toEqual([]);
    expect((await list("runs?limit=1"))[0]).toMatchObject({ role: "worker" });
    expect((await list("runs?limit=1&role=reviewer"))[0]).toMatchObject({ role: "reviewer" });
    expect([(await list("runs?repo=shop&model_id=opus")).length, (await list("runs?repo=lint&model_id=opus")).length]).toEqual([3, 0]);
  });

  test("the conversations read keeps a conversation by its runs alone, with only the runs kept and their tokens", async () => {
    expect(await list("run-measures/conversations")).toHaveLength(5);
    expect(await list("run-measures/conversations?model_id=haiku")).toEqual([]);
    expect(shown(await list("run-measures/conversations?effort=high"))).toEqual([{ runs: 3, unmeasured: 1, tokens: [["opus", 50], ["sonnet", 4]] }]);
    expect(await list("run-measures/conversations?model_id=~none")).toEqual([]);
    expect(shown(await list("run-measures/conversations?model_id=opus&repo=shop"))).toEqual([{ runs: 3, unmeasured: 1, tokens: [["opus", 50], ["sonnet", 4]] }]);
    expect(await list("run-measures/conversations?vendor=OpenAI")).toEqual([]);
  });

  test("the page offers the values Insights' read answers, filters both tables from the address, and drops a value a higher choice excludes", () => {
    const [opened, old, sessions, excluded] = render([
      { hash: "#/runs", texts: ["Conversations"], press: ['[data-filter-menu="model"] button', '[data-setting="model_id"] .tmb-settings-menu-sub-trigger'], selectors: ['[data-setting="model_id"] .tmb-settings-menu-item'] },
      { hash: "#/runs?model_id=haiku", texts: ["No runs match these filters", "Model ID: haiku"], selectors: ['[data-filter-menu="model"] button'] },
      { hash: "#/runs?list=conversations&model_id=haiku", texts: ["No conversations match these filters", "Model ID: haiku"] },
      { hash: "#/runs?list=conversations&family=GPT&model_id=haiku", texts: ["No conversations match these filters"] },
    ]);
    expect(opened!.found['[data-setting="model_id"] .tmb-settings-menu-item']).toEqual(["All model IDs", "haiku 1", "opus 6"]);
    expect(old!.found['[data-filter-menu="model"] button']).toEqual(["haiku"]);
    expect(old!.reads.some((read) => read.includes("run-list?sort=started_at&order=desc&model_id=haiku"))).toBe(true);
    expect(sessions!.reads.some((read) => read.includes("run-measures/conversations?limit=1000&model_id=haiku"))).toBe(true);
    expect(excluded!.hash).toBe("#/runs?list=conversations&family=GPT");
  });
});

describe("a conversation of several sessions", () => {
  const MODELS = { opus: "opus", haiku: "haiku" } as const;
  type Used = { day: string; model?: keyof typeof MODELS; output?: number; price?: number; role?: string };
  /** The sessions of each conversation, and those of a worker, in none. */
  const CONVERSATIONS: Record<string, Used[]> = {
    oneDay: [{ day: "2026-03-01", output: 100, price: 1 }, { day: "2026-03-01", output: 200, price: 2 }],
    twoDays: [{ day: "2026-03-02", output: 10, price: 3 }, { day: "2026-03-03", output: 20, price: 4 }],
    oneMeasured: [{ day: "2026-03-04", output: 40, price: 5 }, { day: "2026-03-04" }],
    measuredLater: [{ day: "2026-03-05" }, { day: "2026-03-06", output: 80, price: 6 }],
    onePriced: [{ day: "2026-03-07", output: 5, price: 7 }, { day: "2026-03-07", output: 7 }],
    twoModels: [{ day: "2026-03-08", output: 1, price: 8 }, { day: "2026-03-08", model: "haiku", output: 2, price: 9 }],
    noneMeasured: [{ day: "2026-03-09" }, { day: "2026-03-09" }],
  };
  const WORKER_SESSIONS: Used[] = [{ day: "2026-03-10", output: 50, price: 10, role: "worker" }, { day: "2026-03-10", role: "worker" }];
  const EVERY = [...Object.values(CONVERSATIONS).flat(), ...WORKER_SESSIONS];
  const added = (of: (used: Used) => number | undefined) => EVERY.reduce((sum, used) => sum + (of(used) ?? 0), 0);

  let record: TestRecord;
  let db: Database;
  let queries: RecordQueries;
  /** What the reads answer while each session is a conversation of its own, before they are joined. */
  let apart: ReturnType<typeof figures>;

  const scopeOf = (query = "", from = "2026-03-01", to = "2026-03-10") => {
    const params = new URLSearchParams(query);
    return { period: { from, to }, filters: parseFilters((name) => params.getAll(name)), tzOffset: 0 };
  };
  const tokensOf = (query?: string) => queries.insights.insightTokens(scopeOf(query));
  const on = (day: string) => tokensOf().buckets.find((bucket) => bucket.from === day)!;
  const compared = () => queries.insights.insightCompare(scopeOf(), { baseline: { from: "2026-02-01", to: "2026-02-10" }, later: [] });

  /** Every token and amount of the reads, without what they count. */
  function figures() {
    const { amount, buckets } = tokensOf();
    return {
      totals: amount.totals,
      buckets: buckets.map((bucket) => ({ totals: bucket.amount.totals, models: bucket.mainModels.map(({ role, model, input, output, cacheRead, cacheWrite, amount: { totals } }) => ({ role, model, input, output, cacheRead, cacheWrite, totals })) })),
      measures: compared().measures.map(({ key, periods }) => ({ key, periods: periods.map(({ value, interval }) => ({ value, interval })) })),
    };
  }

  beforeAll(() => {
    record = openRecord();
    db = new Database(record.path);
    queries = new RecordQueries(db);
    let made = 0;
    const session = ({ day, model = "opus", output, price, role = "planner" }: Used): string => {
      const at = `${day}T12:00:00.000Z`;
      const hostSessionId = `session-${(made += 1)}`;
      const id = record.store.backdated(at, () => record.store.openSession({ host: "claude-code", hostSessionId, role }));
      record.store.backdated(at, () => record.store.endSession("claude-code", hostSessionId, output === undefined ? null : [usage(MODELS[model], 0, output, 0, 0)]));
      const amount = price === undefined ? null : JSON.stringify({ lines: [{ model: MODELS[model], day, currency: "USD", low: price, high: price, prices: [1] }], missing: [] });
      db.query("UPDATE sessions SET started_at = ?, ended_at = ?, amount = ?, billing = 'api' WHERE id = ?").run(at, at, amount, id);
      return id;
    };
    const joined = Object.values(CONVERSATIONS).map((sessions) => sessions.map(session));
    WORKER_SESSIONS.forEach(session);
    apart = figures();
    for (const [first, ...others] of joined) for (const other of others) db.query("UPDATE sessions SET conversation_id = (SELECT conversation_id FROM sessions WHERE id = ?) WHERE id = ?").run(first!, other);
  });
  afterAll(() => {
    db.close();
    record.close();
  });

  test("changes no token, amount, value or interval: each is still the sum over the sessions", () => {
    expect(figures()).toEqual(apart);
    expect(totals(tokensOf()).output).toBe(added(({ output }) => output));
    expect(tokensOf().amount.totals).toEqual([{ currency: "USD", low: added(({ price }) => price), high: added(({ price }) => price) }]);
    const measures = Object.fromEntries(compared().measures.map((m) => [m.key, m.periods[1]!]));
    expect(measures["outputTokens"]!.value).toBe(added(({ output }) => output));
    expect(measures["totalAmount"]!.value).toBe(added(({ price }) => price));
  });

  test("counts once on one day, and once on each of two days and in the total", () => {
    expect(on("2026-03-01")).toMatchObject({ conversations: 1, conversationsNotMeasured: 0, mainModels: [{ model: "opus", output: 300, conversations: 1 }], amount: { conversations: 1, pricedConversations: 1 } });
    for (const day of ["2026-03-02", "2026-03-03"]) expect(on(day)).toMatchObject({ conversations: 1, conversationsNotMeasured: 0 });
    expect(tokensOf()).toMatchObject({ conversations: 6, conversationsNotMeasured: 1, amount: { conversations: 7, pricedConversations: 6 } });
  });

  test("is measured in a day or a period when any of its sessions there is, and never counted as both", () => {
    expect(on("2026-03-04")).toMatchObject({ conversations: 1, conversationsNotMeasured: 0 });
    expect(on("2026-03-05")).toMatchObject({ conversations: 0, conversationsNotMeasured: 1 });
    expect(on("2026-03-06")).toMatchObject({ conversations: 1, conversationsNotMeasured: 0 });
    expect(queries.insights.insightTokens(scopeOf("", "2026-03-05", "2026-03-06"))).toMatchObject({ conversations: 1, conversationsNotMeasured: 0 });
    expect(on("2026-03-09")).toMatchObject({ conversations: 0, conversationsNotMeasured: 1 });
  });

  test("is priced in part when a session's tokens have no price, not when a session used none", () => {
    expect(on("2026-03-07").amount).toMatchObject({ partial: true, conversations: 1, pricedConversations: 1 });
    expect(on("2026-03-04").amount).toMatchObject({ partial: false, conversations: 1, pricedConversations: 1 });
    expect(queries.insights.insightTokens(scopeOf("", "2026-03-05", "2026-03-06")).amount).toMatchObject({ partial: false, conversations: 1, pricedConversations: 1 });
  });

  test("counts once under each of its models, and once under what they share", () => {
    expect(on("2026-03-08")).toMatchObject({ conversations: 1, mainModels: [{ model: "haiku", conversations: 1 }, { model: "opus", conversations: 1 }] });
    const options = queries.insights.insightFilterOptions(scopeOf());
    expect(options.model_id).toEqual([{ value: "opus", runs: 1, conversations: 6 }, { value: "haiku", runs: 0, conversations: 1 }]);
    expect(options.role).toEqual([{ value: "planner", runs: 0, conversations: 7 }, { value: "worker", runs: 1, conversations: 0 }]);
    expect(options.intent).toEqual([{ value: null, runs: 1, conversations: 7 }]);
    expect(tokensOf("model_id=haiku")).toMatchObject({ runs: 0, conversations: 1, conversationsNotMeasured: 0 });
  });

  test("a worker's session is none: with a cost of its own it counts as a run, with none it is left to its run", () => {
    expect(on("2026-03-10")).toMatchObject({ runs: 1, notMeasured: 0, conversations: 0, conversationsNotMeasured: 0, amount: { runs: 1, priced: 1, conversations: 0 } });
  });

  test("Compare Periods rests on the conversations and the runs", () => {
    const measures = Object.fromEntries(compared().measures.map((m) => [m.key, m.periods[1]!]));
    expect(measures["outputTokens"]).toMatchObject({ basis: 7, conversations: 6 });
    expect(measures["totalAmount"]).toMatchObject({ basis: 7, conversations: 6 });
  });
});

describe("the days a session's tokens and amount stand on", () => {
  type Counts = [input: number, output: number];
  type Part = [at: string, ...Counts];
  const part = ([firstUsedAt, inputTokens, outputTokens]: Part) => ({ firstUsedAt, tier: null, region: null, promptOver: null, promptUpTo: null, inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 });
  const costOf = (parts: Part[]) => ({ ...usage("opus", parts.reduce((sum, [, input]) => sum + input, 0), parts.reduce((sum, [, , output]) => sum + output, 0), 0, 0), firstUsedAt: parts[0]![0], parts: parts.map(part) });

  let record: TestRecord;
  let db: Database;
  let queries: RecordQueries;

  beforeEach(() => {
    record = openRecord();
    db = new Database(record.path);
    queries = new RecordQueries(db);
    session("2026-02-20T12:00:00.000Z", null, {});
  });
  afterEach(() => {
    db.close();
    record.close();
  });

  /** A session with this cost, a price for each UTC day, and what each reading added. */
  function session(startedAt: string, cost: object | null, prices: Record<string, number>, readings: Part[] = []): void {
    const hostSessionId = `days-${startedAt}`;
    const id = record.store.backdated(startedAt, () => record.store.openSession({ host: "claude-code", hostSessionId, role: "planner" }));
    const lines = Object.entries(prices).map(([day, price]) => ({ model: "opus", day, currency: "USD", low: price, high: price, prices: [1] }));
    db.query("UPDATE sessions SET started_at = ?, cost = ?, amount = ? WHERE id = ?").run(startedAt, cost && JSON.stringify([cost]), cost && JSON.stringify({ lines, missing: [] }), id);
    for (const [at, input, output] of readings) {
      db.query("INSERT INTO events (at, data, record_kind, record_id, type, actor_kind) SELECT ?, ?, record_kind, record_id, 'updated', 'human' FROM events WHERE record_id = ? LIMIT 1").run(at, JSON.stringify({ usage_delta: [usage("opus", input, output, 0, 0)] }), id);
    }
  }

  const read = (from: string | null, to: string, tzOffset = 0, granularity?: "hour" | "day") => queries.insights.insightTokens({ period: { from, to }, filters: parseFilters(() => []), tzOffset, granularity });
  /** Output tokens and price of each bucket that has either. */
  const shown = (...scope: Parameters<typeof read>) =>
    Object.fromEntries(read(...scope).buckets.flatMap(({ from, mainModels, amount }) => {
      const output = mainModels.reduce((sum, model) => sum + model.output, 0);
      const price = amount.totals[0]?.low ?? 0;
      return output === 0 && price === 0 ? [] : [[from, [output, price]]];
    }));

  const LONG: Part[] = [["2026-03-02T03:00:00.000Z", 1, 100], ["2026-03-04T20:00:00.000Z", 2, 200], ["2026-03-06T12:00:00.000Z", 3, 400]];
  const LONG_PRICES = { "2026-03-02": 1, "2026-03-04": 2, "2026-03-06": 4 };

  test("a session with no reading has each day's tokens and amount on the reader's day they were used", () => {
    session("2026-03-02T02:00:00.000Z", costOf(LONG), LONG_PRICES);
    expect(shown("2026-03-01", "2026-03-10")).toEqual({ "2026-03-02": [100, 1], "2026-03-04": [200, 2], "2026-03-06": [400, 4] });
    expect(shown("2026-03-01", "2026-03-10", -300)).toEqual({ "2026-03-01": [100, 1], "2026-03-04": [200, 2], "2026-03-06": [400, 4] });
    expect(shown("2026-03-01", "2026-03-10", 480)).toEqual({ "2026-03-02": [100, 1], "2026-03-05": [200, 2], "2026-03-06": [400, 4] });
  });

  test("by the hour each part is on the hour it was first used in", () => {
    session("2026-03-02T02:00:00.000Z", costOf(LONG), LONG_PRICES);
    expect(shown("2026-03-02", "2026-03-06", 480, "hour")).toEqual({ "2026-03-02T11": [100, 1], "2026-03-05T04": [200, 2], "2026-03-06T20": [400, 4] });
  });

  test("a session started before the period counts there with what it used in it, and not on days it used nothing", () => {
    session("2026-03-02T02:00:00.000Z", costOf(LONG), LONG_PRICES);
    expect(shown("2026-03-05", "2026-03-10")).toEqual({ "2026-03-06": [400, 4] });
    expect(read("2026-03-05", "2026-03-10")).toMatchObject({ conversations: 1, conversationsNotMeasured: 0 });
    expect(read("2026-03-08", "2026-03-10")).toMatchObject({ conversations: 0, conversationsNotMeasured: 0 });
  });

  test("the parts give only what the readings do not account for, the oldest first", () => {
    session("2026-03-02T02:00:00.000Z", costOf(LONG), LONG_PRICES, [["2026-03-05T12:00:00.000Z", 1, 150], ["2026-03-06T13:00:00.000Z", 3, 400]]);
    expect(shown("2026-03-01", "2026-03-10")).toEqual({ "2026-03-02": [100, 1], "2026-03-04": [50, 0.504950495], "2026-03-05": [150, 1.495049505], "2026-03-06": [400, 4] });
  });

  test("a negative reading comes off the tokens it corrects, and off the nearest day's when its own has too few", () => {
    const cost = costOf([["2026-03-02T03:00:00.000Z", 0, 100], ["2026-03-04T03:00:00.000Z", 0, 50]]);
    const readings: Part[] = [["2026-03-02T04:00:00.000Z", 0, 700], ["2026-03-02T04:00:00.000Z", 0, -600], ["2026-03-04T04:00:00.000Z", 0, 80], ["2026-03-05T04:00:00.000Z", 0, -30]];
    session("2026-03-02T02:00:00.000Z", cost, { "2026-03-02": 1, "2026-03-04": 2 }, readings);
    expect(shown("2026-03-01", "2026-03-10")).toEqual({ "2026-03-02": [100, 1], "2026-03-04": [50, 2] });
  });

  test("an amount of a day with no tokens is on the nearest day the session used that model", () => {
    session("2026-03-02T02:00:00.000Z", costOf(LONG), LONG_PRICES, [["2026-03-05T12:00:00.000Z", 6, 700]]);
    expect(shown("2026-03-01", "2026-03-10")).toEqual({ "2026-03-05": [700, 7] });
    expect(shown("2026-03-02", "2026-03-04")).toEqual({});
  });

  test("usage with no part is at its model's first use, else at the session's start, and an amount of a model with no tokens at the start", () => {
    session("2026-03-02T02:00:00.000Z", { ...usage("opus", 1, 10, 0, 0), firstUsedAt: "2026-03-03T02:00:00.000Z" }, {});
    session("2026-03-05T02:00:00.000Z", usage("opus", 1, 20, 0, 0), {});
    session("2026-03-07T02:00:00.000Z", usage("haiku", 1, 0, 0, 0), { "2026-03-09": 3 });
    expect(shown("2026-03-01", "2026-03-10")).toEqual({ "2026-03-03": [10, 0], "2026-03-05": [20, 0], "2026-03-07": [0, 3] });
  });

  test("use from before the record began is on the session's start, so all time holds every token", () => {
    session("2026-03-02T02:00:00.000Z", costOf([["2026-01-05T03:00:00.000Z", 1, 100], ["2026-03-03T03:00:00.000Z", 1, 50]]), { "2026-01-05": 1, "2026-03-03": 2 });
    expect(shown(null, "2026-03-10", 0, "day")).toEqual({ "2026-03-02": [100, 1], "2026-03-03": [50, 2] });
  });

  describe("one UTC day on several places", () => {
    const START = "2026-03-02T09:00:00.000Z";
    const MORNING = "2026-03-02T10:00:00.000Z";
    const EVENING = "2026-03-02T20:00:00.000Z";
    const UTC_DAY = "2026-03-02";
    const line = (price: number, options: Partial<AmountLine> = {}): AmountLine => ({ model: "opus", day: UTC_DAY, currency: "USD", low: price, high: price, prices: [], ...options });
    const setAmount = (lines: AmountLine[], missing: MissingAmount[] = []) => db.query("UPDATE sessions SET amount = ? WHERE started_at = ?").run(JSON.stringify({ lines, missing }), START);
    const partialOn = (...scope: Parameters<typeof read>) => read(...scope).buckets.filter(({ amount }) => amount.partial).map(({ from }) => from);
    /** Adds a price of each kind for opus, and gives their ids. */
    const addPrices = (prices: Array<[kind: PublishedPrice["kind"], amount: number, tier?: string]>): number[] => {
      const row = { vendor: "anthropic", model: "opus", cacheTtl: null, promptOver: null, promptUpTo: null, region: null, currency: "USD", validFrom: "2026-01-01T00:00:00Z", validFromBasis: "published", fetchedAt: "2026-03-01T00:00:00.000Z", source: "https://example.test/prices" };
      record.store.prices.addPrices({ prices: prices.map(([kind, amount, tier = "standard"]) => ({ ...row, kind, amount, tier })), days: [] });
      return record.store.prices.pricesOf(["opus"]).map(({ id }) => id);
    };

    test("is on each local day that holds its tokens, with no day partly priced", () => {
      session(START, costOf([[MORNING, 0, 100], [EVENING, 0, 50]]), { [UTC_DAY]: 3 });
      expect(shown("2026-03-01", "2026-03-10", 480)).toEqual({ "2026-03-02": [100, 2], "2026-03-03": [50, 1] });
      expect(partialOn("2026-03-01", "2026-03-10", 480)).toEqual([]);
      expect(shown("2026-03-01", "2026-03-10", -300)).toEqual({ "2026-03-02": [150, 3] });
      session("2026-03-05T01:00:00.000Z", costOf([["2026-03-05T02:00:00.000Z", 0, 30], ["2026-03-05T12:00:00.000Z", 0, 10]]), { "2026-03-05": 4 });
      expect(shown("2026-03-03", "2026-03-10", -300)).toEqual({ "2026-03-04": [30, 3], "2026-03-05": [10, 1] });
      expect(partialOn("2026-03-01", "2026-03-10", -300)).toEqual([]);
      expect(read("2026-03-01", "2026-03-10", 480).amount).toMatchObject({ totals: [{ low: 7, high: 7 }], partial: false });
    });

    test("is on each hour that holds its tokens, with readings too, and one read after midnight is of the day before", () => {
      const readings: Part[] = [[MORNING, 0, 100], ["2026-03-02T10:30:00.000Z", 0, 100], [EVENING, 0, 150], ["2026-03-03T00:05:00.000Z", 0, 50]];
      session(START, costOf([[MORNING, 0, 400]]), { [UTC_DAY]: 4 }, readings);
      expect(shown("2026-03-02", "2026-03-03", 0, "hour")).toEqual({ "2026-03-02T10": [200, 2], "2026-03-02T20": [150, 1.5], "2026-03-03T00": [50, 0.5] });
      expect(partialOn("2026-03-02", "2026-03-03", 0, "hour")).toEqual([]);
    });

    test("is shared by the line's own prices for each kind of token, low and high alike, the mean of a kind with several", () => {
      session(START, costOf([[MORNING, 100, 0], [EVENING, 0, 100]]), {});
      const prices = addPrices([["input", 1], ["output", 3], ["output", 5, "batch"]]);
      setAmount([line(5, { high: 10, prices })]);
      const { buckets } = read("2026-03-02", "2026-03-03", 480, "day");
      expect(buckets.map(({ amount }) => amount.totals)).toEqual([[{ currency: "USD", low: 1, high: 2 }], [{ currency: "USD", low: 4, high: 8 }]]);
    });

    test("is shared by all tokens when the record no longer holds the prices", () => {
      session(START, costOf([[MORNING, 100, 0], [EVENING, 0, 100]]), {});
      setAmount([line(5, { prices: [987654] })]);
      expect(shown("2026-03-02", "2026-03-03", 480, "day")).toEqual({ "2026-03-02": [0, 2.5], "2026-03-03": [100, 2.5] });
    });

    test("adds up to the line when it does not divide evenly", () => {
      session(START, costOf([[MORNING, 0, 1], ["2026-03-02T12:00:00.000Z", 0, 1], [EVENING, 0, 1]]), { [UTC_DAY]: 1 });
      expect(shown("2026-03-02", "2026-03-02", 0, "hour")).toEqual({ "2026-03-02T10": [1, 0.3333333333], "2026-03-02T12": [1, 0.3333333334], "2026-03-02T20": [1, 0.3333333333] });
      expect(read("2026-03-02", "2026-03-02", 0, "hour").amount.totals).toEqual([{ currency: "USD", low: 1, high: 1 }]);
    });

    test("a part with no price is on each place of its day and on no other", () => {
      session(START, costOf([[MORNING, 0, 100], [EVENING, 0, 50], ["2026-03-05T10:00:00.000Z", 0, 20]]), {});
      setAmount([line(3), line(2, { day: "2026-03-05" })], [{ model: "opus", day: UTC_DAY, why: "no_price" }]);
      expect(partialOn("2026-03-01", "2026-03-10", 480)).toEqual(["2026-03-02", "2026-03-03"]);
      expect(partialOn("2026-03-01", "2026-03-10")).toEqual(["2026-03-02"]);
      setAmount([line(2, { day: "2026-03-05" })], [{ model: "opus", day: UTC_DAY, why: "no_price" }]);
      expect(partialOn("2026-03-05", "2026-03-10", 480)).toEqual([]);
      expect(shown("2026-03-01", "2026-03-10", 480)).toEqual({ "2026-03-02": [100, 0], "2026-03-03": [50, 0], "2026-03-05": [20, 2] });
    });
  });

  describe("a session with a total alone that went on past the place it stands on", () => {
    const TOTAL = usage("opus", 1, 100, 0, 0);
    const endAt = (startedAt: string, endedAt: string) => db.query("UPDATE sessions SET ended_at = ? WHERE started_at = ?").run(endedAt, startedAt);
    const undated = (from: string | null, to: string, options: { granularity?: "hour" | "day" | "week"; tzOffset?: number; filters?: string } = {}) => {
      const params = new URLSearchParams(options.filters);
      return queries.insights.insightTokens({ period: { from, to }, filters: parseFilters((name) => params.getAll(name)), tzOffset: options.tzOffset ?? 0, granularity: options.granularity ?? "day" }).undatedSessions;
    };
    const TUESDAY = "2026-03-03T10:00:00.000Z";

    test("is counted, not one that ended on its day, one with parts or one its readings account for", () => {
      session("2026-03-02T02:00:00.000Z", costOf(LONG), LONG_PRICES);
      endAt("2026-03-02T02:00:00.000Z", "2026-03-06T13:00:00.000Z");
      session("2026-03-04T10:00:00.000Z", TOTAL, {});
      endAt("2026-03-04T10:00:00.000Z", "2026-03-04T10:30:00.000Z");
      session("2026-03-05T10:00:00.000Z", TOTAL, {}, [["2026-03-07T10:00:00.000Z", 1, 100]]);
      endAt("2026-03-05T10:00:00.000Z", "2026-03-08T10:00:00.000Z");
      expect(undated("2026-03-01", "2026-03-10")).toBe(0);
      session(TUESDAY, TOTAL, {});
      expect(undated("2026-03-01", "2026-03-10")).toBe(0);
      endAt(TUESDAY, "2026-03-05T10:00:00.000Z");
      expect(undated("2026-03-01", "2026-03-10")).toBe(1);
    });

    test("goes by its last use where the cost says it, not by its end", () => {
      session(TUESDAY, { ...TOTAL, firstUsedAt: TUESDAY, lastUsedAt: "2026-03-03T11:00:00.000Z" }, {});
      endAt(TUESDAY, "2026-03-05T10:00:00.000Z");
      expect(undated("2026-03-01", "2026-03-10")).toBe(0);
      expect(undated("2026-03-01", "2026-03-10", { granularity: "hour" })).toBe(1);
    });

    test("is counted by the hour, the day or the week it went past, on the reader's clock", () => {
      session(TUESDAY, TOTAL, {});
      endAt(TUESDAY, "2026-03-03T20:00:00.000Z");
      expect((["hour", "day", "week"] as const).map((granularity) => undated("2026-03-01", "2026-03-10", { granularity }))).toEqual([1, 0, 0]);
      expect(undated("2026-03-01", "2026-03-10", { tzOffset: 480 })).toBe(1);
      endAt(TUESDAY, "2026-03-08T20:00:00.000Z");
      expect(undated("2026-03-01", "2026-03-10", { granularity: "week" })).toBe(0);
      expect(undated("2026-03-02", "2026-03-04", { granularity: "week" })).toBe(0);
      endAt(TUESDAY, "2026-03-09T00:00:00.000Z");
      expect(undated("2026-03-01", "2026-03-10", { granularity: "week" })).toBe(1);
    });

    test("is counted only in a period that holds its total, and under filters that keep it", () => {
      session(TUESDAY, TOTAL, {});
      endAt(TUESDAY, "2026-03-05T10:00:00.000Z");
      expect([undated("2026-03-03", "2026-03-03"), undated("2026-03-04", "2026-03-10"), undated(null, "2026-03-10")]).toEqual([1, 0, 1]);
      expect(["model_id=opus", "model_id=haiku", "role=planner", "role=worker", "effort=high"].map((filters) => undated("2026-03-01", "2026-03-10", { filters }))).toEqual([1, 0, 1, 0, 0]);
    });
  });
});
