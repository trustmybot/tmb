// The Insights page's Explore section, run as `tmb dashboard` over a prepared record: the pivot by one and two
// dimensions against values computed here, its refusals, the periods, and the card on the page, restored from its address.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore, projectDbPath } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { readApi, renderSteps } from "./api-fixtures.ts";
import type { RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import type { InsightCost, InsightExplore } from "../../../src/dashboard/answers/index.ts";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { NO_FILTERS } from "../../../src/dashboard/record/insights.ts";
import { openRecord } from "../../lib/record.ts";
import { SUBSCRIPTION_VENDORS } from "./start-dashboard.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const NOW = Date.now();
const ago = (days: number, minutes = 0) => new Date(NOW - days * 86_400_000 + minutes * 60_000).toISOString();
const dayBack = (days: number) => ago(days).slice(0, 10);

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const prUrlOf = (branch: string) => `https://github.com/o/r/pull/${Number(branch.split("/")[1]) + 1}`;
type Seeded = { role: "worker" | "reviewer"; model: string; output: number | null; days: number; branch: string; labels: string[] };
const runs: Seeded[] = [
  // Twelve per role and model, half ten days ago and half three days ago.
  ...["claude-opus-5", "gpt-6"].flatMap((model, m) =>
    (["worker", "reviewer"] as const).flatMap((role, r) =>
      Array.from({ length: 12 }, (_, i): Seeded => ({ role, model, output: (m + 1) * 1000 + r * 100 + i * i, days: i < 6 ? 10 : 3, branch: `feat/${i % 8}`, labels: i === 0 ? ["area/engine", "area/dashboard"] : ["area/engine"] })),
    ),
  ),
  { role: "worker", model: "gpt-6", output: null, days: 2, branch: "feat/0", labels: [] },
  { role: "worker", model: "gpt-6", output: 7, days: 2, branch: "feat/0", labels: [] },
];

let scratch: string;
let dashboard: RunningDashboard;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-explore-")));
  gitRepo(scratch, { "README.md": "explore\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const branches = new Map([...new Set(runs.map(({ branch }) => branch))].map((name) => [name, store.createFeature(PLANNER, { name, baseBranch: "main", baseCommit: COMMIT })]));
    for (const [name, id] of branches) store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: prUrlOf(name), prHeadCommit: COMMIT });
    for (const { role, model, output, days, branch, labels } of runs) {
      const issueId = store.createIssue(PLANNER, { title: "Work", labels });
      const taskId = store.appendTask(PLANNER, { issueId, title: "Work", state: "in_progress", kind: "code", featureId: branches.get(branch)! });
      const actor: Actor = { kind: "agent", role, host: "claude-code" };
      const id = store.appendRun(actor, { role, startedAt: ago(days), taskId });
      store.endRun(actor, id, {
        endedAt: ago(days, 5),
        outcome: "finished",
        model,
        ...(output === null ? {} : { cost: [{ model, inputTokens: 1, outputTokens: output, cacheReadTokens: 10, cacheWriteTokens: 0 }] }),
        usage: { usageSource: output === null ? "not_measured" : "transcript", toolCalls: 2 },
      });
    }
  } finally {
    store.close();
  }
  const db = new Database(projectDbPath(scratch));
  db.run("UPDATE runs SET provider = iif(model = 'gpt-6', 'openai', 'openrouter')");
  db.run("UPDATE models SET family = iif(id = 'gpt-6', 'Mistral', 'Llama'), model = iif(id = 'gpt-6', NULL, 'Scout')");
  db.close();
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

const urlOf = (route: string) => new URL(`api/insights/${route}`, dashboard.url);
/** Reads 30 days unless the query names its own dates: the seeded runs are older than the default period. */
const pivot = (query: string) => readApi<InsightExplore>(urlOf(`explore?${query.includes("from=") ? "" : "days=30&"}${query}`));
const outputs = (keeps: (run: Seeded) => boolean) => runs.filter(keeps).flatMap(({ output }) => output ?? []).sort((a, b) => a - b);
const nearestRank = (values: number[], percent: number) => values[Math.max(1, Math.ceil((percent / 100) * values.length)) - 1]!;

describe("the pivot read", () => {
  test("the median output tokens by model ID and role are those of the seeded runs, each with its runs", async () => {
    const read = await pivot("pivot_measure=outputTokens&pivot_aggregate=median&pivot_group=model_id&pivot_split=role");
    const expected = ["claude-opus-5", "gpt-6"].flatMap((model) =>
      ["reviewer", "worker"].map((role) => {
        const values = outputs((run) => run.model === model && run.role === role);
        return { period: 0, group: model, split: role, value: nearestRank(values, 50), measured: values.length, runs: runs.filter((run) => run.model === model && run.role === role).length };
      }),
    );
    expect(read.cells).toEqual(expected);
    expect(read).toMatchObject({ minSample: 10, groups: ["gpt-6", "claude-opus-5"], splits: ["reviewer", "worker"] });
    expect(read.bars).toEqual(expected.map((cell) => ({ ...cell, other: false })));
  });

  test.each([
    ["sum", (values: number[]) => values.reduce((a, b) => a + b, 0)],
    ["average", (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length],
    ["p90", (values: number[]) => nearestRank(values, 90)],
    ["max", (values: number[]) => values.at(-1)!],
    ["count", (values: number[]) => values.length],
  ])("the %s of each model", async (aggregate, of) => {
    const { cells } = await pivot(`pivot_aggregate=${aggregate}&pivot_group=model_id`);
    for (const cell of cells) expect(cell.value).toBeCloseTo(of(outputs((run) => run.model === cell.group)));
  });

  test("a 90th percentile on too few runs has no value, and a run count counts every run", async () => {
    const { cells } = await pivot("pivot_aggregate=p90&pivot_group=model_id&pivot_split=role");
    expect(cells.map(({ value }) => value)).toEqual([null, null, null, null]);
    const counted = await pivot("pivot_measure=runs&pivot_aggregate=median&pivot_group=role");
    expect(counted.pivot.aggregate).toBe("count");
    expect(counted.cells.map(({ group, value }) => [group, value])).toEqual([["reviewer", 24], ["worker", 26]]);
  });

  test("past six values of the second dimension the chart takes the median of all the others together", async () => {
    const { splits, bars, cells, pullRequests } = await pivot("pivot_group=role&pivot_split=pull_request");
    expect(splits.map((id) => pullRequests.find((pull) => pull.id === id)?.url)).toEqual([0, 1, 2, 3, 4, 5].map((n) => prUrlOf(`feat/${n}`)));
    expect(cells).toHaveLength(16);
    const other = bars.find((bar) => bar.other && bar.group === "worker")!;
    expect(other).toMatchObject({ split: null, value: nearestRank(outputs((run) => run.role === "worker" && ["feat/6", "feat/7"].includes(run.branch)), 50), measured: 4 });
  });

  test("a run of an issue with two area labels counts under each, and once where they are together", async () => {
    const { cells, severalAreas } = await pivot("pivot_measure=runs&pivot_group=area");
    expect(cells.map(({ group, value }) => [group, value])).toEqual([[null, 2], ["area/dashboard", 4], ["area/engine", 48]]);
    expect(severalAreas).toBe(4);
  });

  test("a pivot by week counts whole days, though the charts over time draw a period that short by the hour", async () => {
    const { cells } = await pivot(`pivot_measure=runs&pivot_aggregate=count&pivot_group=week&from=${dayBack(2)}&to=${dayBack(0)}`);
    expect(cells).not.toHaveLength(0);
    for (const { group } of cells) expect(group).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test("the filters narrow it, and each period is counted apart, Period 1 first", async () => {
    expect((await pivot("pivot_group=model_id&role=worker&vendor=OpenAI")).cells).toMatchObject([{ group: "gpt-6", runs: 14 }]);
    expect((await pivot("pivot_measure=runs&pivot_group=vendor&role=worker")).bars.map(({ group, value }) => [group, value]).toSorted()).toEqual([["OpenAI", 14], ["OpenRouter", 12]]);
    const { periods, cells, bars } = await pivot(`from=${dayBack(6)}&to=${dayBack(0)}&p1_from=${dayBack(13)}&p1_to=${dayBack(7)}&pivot_measure=runs&pivot_group=role&pivot_split=model_id`);
    expect(periods).toEqual([{ from: dayBack(13), to: dayBack(7) }, { from: dayBack(6), to: dayBack(0) }]);
    expect(cells).toHaveLength(8);
    expect(bars.map(({ period, group, value }) => [period, group, value])).toEqual([[0, "reviewer", 12], [0, "worker", 12], [1, "reviewer", 12], [1, "worker", 14]]);
  });

  test("each level of the model groups by what the models table holds, which here is not what the names tell, and the full ID is the default", async () => {
    const groups = async (query: string) => (await pivot(`pivot_measure=runs&${query}`)).cells.map(({ group, split, value }) => [group, split, value]);
    expect(await groups("pivot_group=family&pivot_split=model")).toEqual([["Llama", "Scout", 24], ["Mistral", "unknown", 26]]);
    expect(await groups("")).toEqual([["claude-opus-5", null, 24], ["gpt-6", null, 26]]);
    expect(await groups("pivot_group=model&family=Llama")).toEqual([["Scout", null, 24]]);
  });

  test.each(["pivot_measure=cost", "pivot_aggregate=total", "pivot_group=r.id", "pivot_split=1;DROP TABLE runs", "pivot_group=constructor", "pivot_group=role&pivot_split=role"])("%s is refused with 400", async (query) => {
    const answer = await fetch(urlOf(`explore?${query}`));
    expect(answer.status).toBe(400);
    expect(await answer.text()).toContain(query.split("&").at(-1)!.split("=")[0]!);
  });
});

describe("who served a run and what its model is", () => {
  const today = { from: null, to: ago(0).slice(0, 10) };
  const RUNS_BY = { measure: "runs", aggregate: "count", split: null } as const;
  const scopeOf = (filters: Partial<typeof NO_FILTERS> = {}) => ({ period: today, tzOffset: 0, filters: { ...NO_FILTERS, ...filters } });
  /** Each group with its runs, by name. */
  const groupsOf = (queries: RecordQueries, group: "vendor" | "family" | "model" | "model_id", filters: Partial<typeof NO_FILTERS> = {}) =>
    queries.insights.insightExplore(scopeOf(filters), { ...RUNS_BY, group }).cells.map((cell) => [cell.group, cell.runs]).toSorted(([a], [b]) => String(a).localeCompare(String(b)));
  const withRuns = (each: (db: Database, run: () => string) => void, check: (db: Database) => void) => {
    const record = openRecord();
    const db = new Database(record.path);
    try {
      each(db, () => record.store.appendRun(PLANNER, { role: "worker", startedAt: ago(0, -60) }));
      check(db);
    } finally {
      db.close();
      record.close();
    }
  };

  test("the vendor is who served each run, whoever made its model, and choosing it still offers the model's ID", () => {
    const MODEL = "claude-opus-5-5";
    const SERVED: ReadonlyArray<[provider: string | null, billing: string | null, runs: number]> = [["openrouter", "api", 4], ["local", null, 3], [null, "subscription", 2], [null, null, 1]];
    withRuns(
      (db, run) => {
        for (const [provider, billing, count] of SERVED) for (let i = 0; i < count; i++) db.query("UPDATE runs SET provider = ?, billing = ?, model = ? WHERE id = ?").run(provider, billing, MODEL, run());
      },
      (db) => {
        const queries = new RecordQueries(db, undefined, undefined, SUBSCRIPTION_VENDORS);
        expect(groupsOf(queries, "vendor")).toEqual([["Anthropic", 2], ["Local", 3], [null, 1], ["OpenRouter", 4]]);
        expect(groupsOf(queries, "vendor", { vendor: ["Anthropic"] })).toEqual([["Anthropic", 2]]);
        expect(groupsOf(queries, "vendor", { vendor: [null] })).toEqual([[null, 1]]);
        expect(queries.insights.insightFilterOptions(scopeOf({ vendor: ["OpenRouter"] })).model_id).toEqual([{ value: MODEL, runs: 4, conversations: 0 }]);
      },
    );
  });

  test("family and model are what the models table says of a run's ID, whatever its name tells, a part it leaves empty is unknown, and the table is read once", () => {
    const LISTED: ReadonlyArray<[id: string | null, row: [family: string | null, model: string | null] | null, runs: number]> = [["claude-opus-5-6", ["Gemini", "Pro"], 4], ["gpt-6.2-sol", ["GPT", null], 3], ["claude-sonnet-5", null, 2], [null, null, 1]];
    withRuns(
      (db, run) => {
        for (const [id, row, count] of LISTED) {
          if (row !== null) db.query("INSERT INTO models (id, family, model) VALUES (?, ?, ?)").run(id, ...row);
          for (let i = 0; i < count; i++) db.query("UPDATE runs SET model = ? WHERE id = ?").run(id, run());
        }
      },
      (db) => {
        let lookups = 0;
        const counted = new Proxy(db, { get: (target, key) => (key !== "query" ? Reflect.get(target, key) : (sql: string) => ((lookups += Number(sql.includes("FROM models"))), target.query(sql))) });
        const queries = new RecordQueries(counted);
        expect(groupsOf(queries, "family")).toEqual([["Gemini", 4], ["GPT", 3], [null, 1], ["unknown", 2]]);
        expect(lookups).toBe(1);
        expect(groupsOf(queries, "model")).toEqual([[null, 1], ["Pro", 4], ["unknown", 5]]);
        const offered = queries.insights.insightFilterOptions(scopeOf({ family: ["Gemini"], model_id: ["claude-opus-5-6", "gpt-6.2-sol"] }));
        expect(offered.model.map(({ value }) => value)).toEqual(["Pro"]);
        expect(offered.model_id).toEqual([{ value: "claude-opus-5-6", runs: 4, conversations: 0 }]);
        expect(groupsOf(queries, "model_id", { family: ["Claude"] })).toEqual([]);
        expect(groupsOf(queries, "model_id", { model: ["unknown"] })).toEqual([["claude-sonnet-5", 2], ["gpt-6.2-sol", 3]]);
      },
    );
  });

  test("`tmb dashboard` takes from every registered adapter the vendor of its host's subscription", async () => {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-vendors-")));
    let served: RunningDashboard | undefined;
    try {
      gitRepo(folder, { "README.md": "vendors\n" });
      const opened = openProjectStore(folder, { create: true });
      if (!opened.ok) throw opened.error;
      for (const { id: host } of HOST_ADAPTERS) opened.store.appendRun({ kind: "agent", role: "worker", host }, { role: "worker", startedAt: ago(0, -60) });
      opened.store.close();
      const db = new Database(projectDbPath(folder));
      db.run("UPDATE runs SET billing = 'subscription'");
      db.close();
      served = await spawnDashboard(folder);
      const { cells } = await readApi<InsightExplore>(new URL("api/insights/explore?pivot_measure=runs&pivot_group=host&pivot_split=vendor", served.url));
      expect(Object.fromEntries(cells.map(({ group, split }) => [group, split]))).toEqual({ "claude-code": "Anthropic", codex: "OpenAI", antigravity: "Google" });
    } finally {
      served?.process.kill("SIGTERM");
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("a type held in two cases counts once in the pivot and the cost, as most issues spell it and as the capitalised of a tie", async () => {
    const db = new Database(projectDbPath(scratch));
    const issues = (db.query("SELECT DISTINCT i.id FROM issues i JOIN tasks t ON t.issue_id = i.id JOIN runs r ON r.task_id = t.id LIMIT 3").all() as { id: string }[]).map(({ id }) => id);
    const setTypes = (...types: Array<string | null>) => types.forEach((type, i) => db.run("UPDATE issues SET type = ? WHERE id = ?", [type, issues[i]!]));
    const typesRead = async () => {
      const cost = await readApi<InsightCost>(urlOf("cost?days=30"));
      return [(await pivot("pivot_measure=runs&pivot_group=type")).groups, cost.tasks.groups.type.map(({ name }) => name)].map((names) => names.filter((name) => name !== null));
    };
    try {
      setTypes("feature", "Feature", null);
      expect(await typesRead()).toEqual([["Feature"], ["Feature"]]);
      setTypes("feature", "Feature", "feature");
      expect(await typesRead()).toEqual([["feature"], ["feature"]]);
      expect(db.query("SELECT type FROM issues WHERE id = ?").get(issues[1]!)).toEqual({ type: "Feature" });
    } finally {
      setTypes(null, null, null);
      db.close();
    }
  });
});

describe("the page", () => {
  const PIVOT = '[data-insights-card="pivot"]';
  const render = (steps: RenderStep[]) => renderSteps(dashboard.url, steps, [], { TZ: "UTC" });

  test("an address restores its pivot, and a choice in the menu changes the address", () => {
    const hash = "#/insights/explore?days=30&pivot_measure=outputTokens&pivot_aggregate=median&pivot_group=model_id&pivot_split=role";
    const [open, table, picked] = render([
      { hash, texts: ["Median output tokens by model ID and role"], selectors: [`${PIVOT} h3`, `${PIVOT} table`, `${PIVOT} [aria-label="Legend"] li`, '[data-tour="menu-Pivot"]', '[data-tour="menu-Measure"]'] },
      { hash, texts: ["Runs with a value"], press: [`${PIVOT} [data-action="toggle-view"]`], selectors: [`${PIVOT} tbody tr`, `${PIVOT} [data-bar]`] },
      { hash, texts: ["Average output tokens by model ID and role"], press: ['[data-tour="menu-Pivot"]', '[data-setting="pivot-aggregate"] button', '[data-setting="pivot-aggregate"] .tmb-settings-menu-item:nth-of-type(2)'] },
    ]);
    expect(open!.found[`${PIVOT} h3`]).toEqual(["Median output tokens by model ID and role"]);
    expect(open!.found['[data-tour="menu-Pivot"]']).toEqual(["Pivot: Median output tokens by model ID and role"]);
    expect(open!.found['[data-tour="menu-Measure"]']).toEqual([]);
    expect(open!.found[`${PIVOT} table`]).toEqual([]);
    const rows = table!.found[`${PIVOT} tbody tr`]!;
    expect(table!.found[`${PIVOT} [data-bar]`]).toEqual([]);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatch(/^gpt-6reviewer2125\d*1212$/);
    expect(open!.found[`${PIVOT} [aria-label="Legend"] li`]).toEqual(["reviewer", "worker"]);
    expect(picked!.hash).toContain("pivot_aggregate=average");
    expect(picked!.hash).toContain("pivot_split=role");
  });

  test("each period is a series named in the legend and in the table's headers", () => {
    const [step] = render([{ hash: `#/insights/explore?compare=1&from=${dayBack(6)}&to=${dayBack(0)}&p1_from=${dayBack(13)}&p1_to=${dayBack(7)}&pivot_group=model_id`, texts: ["Period 2 runs with a value"], press: [`${PIVOT} [data-action="toggle-view"]`], selectors: [`${PIVOT} [aria-label="Legend"] li`, `${PIVOT} th`, "[data-period-line]"] }]);
    expect(step!.found[`${PIVOT} [aria-label="Legend"] li`]!.map((entry) => entry.split(",")[0])).toEqual(["Period 1 (baseline)", "Period 2"]);
    expect(step!.found[`${PIVOT} th`]).toEqual(["Model ID", ...["Period 1", "Period 2"].flatMap((period) => [`${period} median output tokens`, `${period} runs with a value`, `${period} runs`])]);
    expect(step!.found["[data-period-line]"]![0]).toBe("The pivot compares the two periods, days in your time zone and weeks from Monday.");
  });
});
