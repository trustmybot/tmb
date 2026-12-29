// The Insights reads and page count the main sessions, the planner's and a worker host's, beside the worker and reviewer runs,
// run as `tmb dashboard` over a workspace of two repos: each session's own cost is a unit of its own,
// one with no cost is not measured, and a repo or an effort filter leaves sessions out in words.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore, projectDbPath, writeSetting } from "../../../src/engine/index.ts";
import type { ComparedMeasure, InsightCompare, InsightFilterOptions, InsightOutcomes, InsightTime, InsightTokens, InsightTools, Row } from "../../../src/dashboard/web/api/index.ts";
import { gitRepo } from "../../lib/project.ts";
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
    // A host whose main agent is a worker: its session counts under its own role.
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
  test("each token total is the measured runs' tokens plus the measured main sessions' own; the ones with no cost are counted apart and add nothing", async () => {
    const tokens = await read<InsightTokens>("tokens?days=7");
    expect(totals(tokens)).toEqual(ALL_TOTALS);
    expect(tokens).toMatchObject({ runs: 2, notMeasured: 1, sessions: 3, sessionsNotMeasured: 3, sessionsLeftOut: [] });
  });

  test("a session's usage is in the bucket it was observed in, not the one it started in, and the synthetic entry is no model", async () => {
    const { buckets } = await read<InsightTokens>("tokens?days=7");
    const on = (daysAgo: number) => buckets.find((b) => b.from === dayBack(daysAgo))!;
    expect(on(2)).toMatchObject({ runs: 0, sessions: 1, models: [], mainModels: [{ role: "planner", model: "haiku", output: 7, sessions: 1 }, { role: "planner", model: "opus", output: 1000, sessions: 1 }] });
    expect(on(5)).toMatchObject({ sessions: 0, sessionsNotMeasured: 0, mainModels: [] });
    expect(on(3)).toMatchObject({ sessions: 0, sessionsNotMeasured: 2, mainModels: [] });
    expect(on(1).models.find((m) => m.model === "opus")).toMatchObject({ output: 50, runs: 1 });
    expect(on(1).mainModels.find((m) => m.role === "planner")).toMatchObject({ model: "opus", output: 300, sessions: 1 });
    expect(on(1).mainModels.find((m) => m.role === "worker")).toMatchObject({ model: "opus", output: 9000, sessions: 1 });
    expect(buckets.flatMap((b) => [...b.models, ...b.mainModels].map((m) => m.model))).not.toContain("<synthetic>");
  });

  test("the planner is a role of the token measures, over its sessions, and has no duration or tool calls", async () => {
    const planner = (await read<InsightTime>("time?days=7")).roles.find((r) => r.role === "planner")!;
    expect(planner).toMatchObject({ runs: 0, sessions: 5 });
    expect(planner.outputTokens).toMatchObject({ count: 2, max: 1007, sessions: 2, notMeasured: 3, sessionsNotMeasured: 3 });
    expect(planner.cacheHitShare).toMatchObject({ count: 2, sessions: 2 });
    expect(planner.durationMs).toMatchObject({ count: 0, notMeasured: 0 });
    expect(planner.toolCalls).toMatchObject({ count: 0, notMeasured: 0 });
  });

  test("Compare Periods' token totals count sessions; its measures per run and its cache hit share do not", async () => {
    const compared = await read<InsightCompare>(`compare?days=7&p1_from=${dayBack(41)}&p1_to=${dayBack(39)}`);
    const m = byKey(compared);
    expect(compared.periods[1]!).toMatchObject({ runs: 2, notMeasured: 1, sessions: 3, sessionsNotMeasured: 3 });
    expect(m.outputTokens!.periods[1]!).toMatchObject({ value: ALL_TOTALS.output, basis: 5, sessions: 3 });
    const all = ALL_TOTALS.input + ALL_TOTALS.output + ALL_TOTALS.cacheRead + ALL_TOTALS.cacheWrite;
    expect(m.totalTokens!.periods[1]!.value).toBe(all);
    expect(m.tokensPerRun!).toMatchObject({ name: "Total tokens per run", periods: [{}, { value: (RUN_TOTALS.input + RUN_TOTALS.output + RUN_TOTALS.cacheRead + RUN_TOTALS.cacheWrite) / 2, basis: 2 }] });
    expect(m.cacheHitShare!.periods[1]!).toMatchObject({ value: expect.closeTo(RUN_TOTALS.cacheRead / (RUN_TOTALS.input + RUN_TOTALS.cacheRead + RUN_TOTALS.cacheWrite), 10), basis: 2 });
    expect(m.agentRuns!.periods[1]!).toMatchObject({ value: 3, basis: 3 });
    expect(m.toolCallsPerRun!.periods[1]!).toMatchObject({ value: 2, basis: 3 });
    expect(m.medianRunDurationMs!.periods[1]!).toMatchObject({ value: 60_000, basis: 3 });
    // A day with only sessions not measured has no value, never 0.
    expect(compared.periods[1]!.buckets.find((b) => b.from === dayBack(3))!.outputTokens).toBeNull();
  });

  test("a period with only sessions in it has data", async () => {
    const compared = await read<InsightCompare>(`compare?from=${dayBack(2)}&to=${dayBack(2)}&p1_from=${dayBack(41)}&p1_to=${dayBack(39)}`);
    expect([compared.periods[0]!.hasData, compared.periods[1]!.hasData]).toEqual([false, true]);
  });
});

describe("the filters", () => {
  test("Role offers planner with its count of sessions, and Model ID counts a session under each model of its cost", async () => {
    const options = await read<InsightFilterOptions>("filters?days=7");
    expect(options.role).toEqual([
      { value: "planner", runs: 0, sessions: 5 },
      { value: "worker", runs: 2, sessions: 1 },
      { value: "reviewer", runs: 1, sessions: 0 },
    ]);
    expect(options.model_id).toEqual([
      { value: "opus", runs: 3, sessions: 3 },
      { value: "haiku", runs: 0, sessions: 1 },
    ]);
    expect(options.effort).toEqual([{ value: "high", runs: 3, sessions: 0 }]);
  });

  test("only planner leaves only its sessions' tokens; only worker and reviewer leave the runs' and the worker host's session", async () => {
    const planner = await read<InsightTokens>("tokens?days=7&role=planner");
    expect(totals(planner)).toEqual(SESSION_TOTALS);
    expect(planner).toMatchObject({ runs: 0, notMeasured: 0, sessions: 2, sessionsNotMeasured: 3 });
    const others = await read<InsightTokens>("tokens?days=7&role=worker&role=reviewer");
    expect(totals(others)).toEqual({ input: RUN_TOTALS.input + WORKER_HOST_TOTALS.input, output: RUN_TOTALS.output + WORKER_HOST_TOTALS.output, cacheRead: RUN_TOTALS.cacheRead + WORKER_HOST_TOTALS.cacheRead, cacheWrite: RUN_TOTALS.cacheWrite + WORKER_HOST_TOTALS.cacheWrite });
    expect(others).toMatchObject({ runs: 2, sessions: 1, sessionsNotMeasured: 0 });
  });

  test("a model keeps the sessions that used it, with that model's tokens alone", async () => {
    expect(totals(await read<InsightTokens>("tokens?days=7&model_id=haiku"))).toEqual({ input: 1, output: 7, cacheRead: 0, cacheWrite: 0 });
    expect(await read<InsightTokens>("tokens?days=7&model_id=haiku")).toMatchObject({ runs: 0, sessions: 1, sessionsNotMeasured: 0 });
  });

  test("a vendor keeps every session it served, one that used no tokens included, until a family is chosen too", async () => {
    const all = await read<InsightTokens>("tokens?days=7");
    expect(all).toMatchObject({ sessions: 3, sessionsNotMeasured: 3 });
    expect(await read<InsightTokens>("tokens?days=7&vendor=Anthropic")).toEqual(all);
    expect(await read<InsightTokens>("tokens?days=7&vendor=OpenAI")).toMatchObject({ runs: 0, sessions: 0, sessionsNotMeasured: 0 });
    expect(await read<InsightTokens>("tokens?days=7&vendor=Anthropic&family=Claude&model=Opus")).toMatchObject({ sessions: 3, sessionsNotMeasured: 0 });
    expect((await read<InsightFilterOptions>("filters?days=7")).vendor).toEqual([{ value: "Anthropic", runs: 3, sessions: 6 }]);
  });

  test("no model recorded counts no session that used no tokens, though with no filter they are not measured", async () => {
    expect(await read<InsightTokens>("tokens?days=7")).toMatchObject({ sessionsNotMeasured: 3 });
    expect(await read<InsightTokens>("tokens?days=7&model_id=~none")).toMatchObject({ runs: 0, notMeasured: 0, sessions: 0, sessionsNotMeasured: 0 });
    expect((await read<InsightFilterOptions>("filters?days=7&model_id=~none")).model_id.find((o) => o.value === null)).toEqual({ value: null, runs: 0, sessions: 0 });
  });

  test("an effort leaves sessions out and says so, none recorded included", async () => {
    const high = await read<InsightTokens>("tokens?days=7&effort=high");
    expect(totals(high)).toEqual(RUN_TOTALS);
    expect(high).toMatchObject({ sessions: 0, sessionsNotMeasured: 0, sessionsLeftOut: ["effort"] });
    expect(await read<InsightTokens>("tokens?days=7&effort=~none")).toMatchObject({ sessions: 0, sessionsLeftOut: ["effort"] });
    expect((await read<InsightFilterOptions>("filters?days=7&effort=high")).role.find((o) => o.value === "planner")).toEqual({ value: "planner", runs: 0, sessions: 0 });
  });

  test("the reads over runs alone count no session", async () => {
    expect(await read<InsightTools>("tools?days=7")).toMatchObject({ runs: 3, notMeasured: 0 });
    const outcomes = await read<InsightOutcomes>("outcomes?days=7");
    expect(outcomes.buckets.reduce((n, b) => n + b.finished + b.stopped, 0) + outcomes.notMeasured).toBe(3);
  });
});

describe("with a repo filter", () => {
  test("every token read leaves main sessions out and names the repo as why", async () => {
    const tokens = await read<InsightTokens>("tokens?days=7&repo=shop");
    expect(totals(tokens)).toEqual(RUN_TOTALS);
    expect(tokens).toMatchObject({ runs: 2, sessions: 0, sessionsNotMeasured: 0, sessionsLeftOut: ["repo"] });
    const time = await read<InsightTime>("time?days=7&repo=shop");
    expect(time.roles.map((r) => r.role)).toEqual(["reviewer", "worker"]);
    expect(time.sessionsLeftOut).toEqual(["repo"]);
    const compared = await read<InsightCompare>("compare?days=7&repo=shop");
    expect(compared.sessionsLeftOut).toEqual(["repo"]);
    expect(byKey(compared).outputTokens!.periods[1]!).toMatchObject({ value: RUN_TOTALS.output, sessions: 0 });
    expect((await read<InsightFilterOptions>("filters?days=7&repo=shop")).role.map((o) => o.value)).toEqual(["worker", "reviewer"]);
  });
});

describe("the page", () => {
  const LEFT_OUT = "[data-sessions-left-out]";

  test("names runs and main sessions apart in every token card, and draws no duration card for the planner", () => {
    const [page, compared] = render([
      { hash: "#/insights/models?days=7", texts: ["Output tokens per run or session", "Run duration: worker"], selectors: ["[data-basis]", "[data-not-measured]", LEFT_OUT] },
      { hash: "#/insights?days=7&compare=1", texts: ["Output tokens, both periods", "Main sessions not measured"], selectors: [LEFT_OUT] },
    ]);
    // Four token cards, the two token measures per role and, for what is not measured, the averages by model.
    expect(page!.found["[data-basis]"]!.filter((t) => t === "On 2 measured runs and 3 measured main sessions, too few to compare")).toHaveLength(6);
    expect(page!.found["[data-not-measured]"]!.filter((t) => t === "1 run and 3 main sessions not measured")).toHaveLength(7);
    expect(page!.found[LEFT_OUT] ?? []).toEqual([]);
    expect(page!.text).not.toContain("Run duration: planner");
    expect(page!.labels.some((label) => label.startsWith("planner: median"))).toBe(true);
    expect(compared!.text).toContain("Main sessions not measured, left out of every token figure: 0 in Period 1, 3 in Period 2.");
  });

  test("with a repo chosen, each token card says main sessions are not counted for one repo", () => {
    const [page] = render([{ hash: "#/insights/models?days=7&repo=shop", texts: ["Output tokens per run or session", "not counted for one repo"], selectors: [LEFT_OUT] }]);
    expect(page!.found[LEFT_OUT]).toHaveLength(7);
    expect(page!.found[LEFT_OUT]!.every((t) => t.startsWith("Main sessions are not counted for one repo"))).toBe(true);
  });

  test("with an effort chosen, each token card says main sessions are left out", () => {
    const [page] = render([{ hash: "#/insights/models?days=7&effort=high", texts: ["Output tokens per run or session", "a session records no effort"], selectors: [LEFT_OUT] }]);
    expect(page!.found[LEFT_OUT]).toHaveLength(7);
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

  test("the sessions read keeps a session by its runs alone, with only the runs kept and their tokens", async () => {
    expect(await list("run-measures/sessions")).toHaveLength(6);
    expect(await list("run-measures/sessions?model_id=haiku")).toEqual([]);
    expect(shown(await list("run-measures/sessions?effort=high"))).toEqual([{ runs: 3, unmeasured: 1, tokens: [["opus", 50], ["sonnet", 4]] }]);
    expect(await list("run-measures/sessions?model_id=~none")).toEqual([]);
    expect(shown(await list("run-measures/sessions?model_id=opus&repo=shop"))).toEqual([{ runs: 3, unmeasured: 1, tokens: [["opus", 50], ["sonnet", 4]] }]);
    expect(await list("run-measures/sessions?vendor=OpenAI")).toEqual([]);
  });

  test("the page offers the values Insights' read answers, filters both tables from the address, and drops a value a higher choice excludes", () => {
    const [opened, old, sessions, excluded] = render([
      { hash: "#/runs", texts: ["Sessions"], press: ['[data-filter-menu="model"] button', '[data-setting="model_id"] .tmb-settings-menu-sub-trigger'], selectors: ['[data-setting="model_id"] .tmb-settings-menu-item'] },
      { hash: "#/runs?model_id=haiku", texts: ["No runs match these filters", "Model ID: haiku"], selectors: ['[data-filter-menu="model"] button'] },
      { hash: "#/runs?list=sessions&model_id=haiku", texts: ["No sessions match these filters", "Model ID: haiku"] },
      { hash: "#/runs?list=sessions&family=GPT&model_id=haiku", texts: ["No sessions match these filters"] },
    ]);
    expect(opened!.found['[data-setting="model_id"] .tmb-settings-menu-item']).toEqual(["All model IDs", "haiku 1", "opus 6"]);
    expect(old!.found['[data-filter-menu="model"] button']).toEqual(["haiku"]);
    expect(old!.reads.some((read) => read.includes("run-list?sort=started_at&order=desc&model_id=haiku"))).toBe(true);
    expect(sessions!.reads.some((read) => read.includes("run-measures/sessions?limit=1000&model_id=haiku"))).toBe(true);
    expect(excluded!.hash).toBe("#/runs?list=sessions&family=GPT");
  });
});
