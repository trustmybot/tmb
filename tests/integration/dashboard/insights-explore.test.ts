// The Insights page's Explore section, run as `tmb dashboard` over a prepared record: the pivot by one and two
// dimensions against values computed here, its refusals, the periods, what each tmb version changed, and both cards on
// the page, restored from their address.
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
import type { InsightChangeImpact, InsightExplore } from "../../../src/dashboard/answers/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const NOW = Date.now();
const ago = (days: number, minutes = 0) => new Date(NOW - days * 86_400_000 + minutes * 60_000).toISOString();
const dayBack = (days: number) => ago(days).slice(0, 10);
const [OLD, NEW, NEWEST] = ["0.1.0-dev.98.gh1", "0.1.0-dev.398.gh651", "0.1.0-dev.400.gh700"];

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const prUrlOf = (branch: string) => `https://github.com/o/r/pull/${Number(branch.split("/")[1]) + 1}`;
type Seeded = { role: "worker" | "reviewer"; model: string; output: number | null; days: number; version: string | null; branch: string; labels: string[] };
const runs: Seeded[] = [
  // Twelve per role and model, on the old version ten days ago and the new one three days ago.
  ...["claude-opus-5", "gpt-6"].flatMap((model, m) =>
    (["worker", "reviewer"] as const).flatMap((role, r) =>
      Array.from({ length: 12 }, (_, i): Seeded => ({ role, model, output: (m + 1) * 1000 + r * 100 + i * i, days: i < 6 ? 10 : 3, version: i < 6 ? OLD : NEW, branch: `feat/${i % 8}`, labels: i === 0 ? ["area/engine", "area/dashboard"] : ["area/engine"] })),
    ),
  ),
  { role: "worker", model: "gpt-6", output: null, days: 2, version: NEWEST, branch: "feat/0", labels: [] },
  { role: "worker", model: "gpt-6", output: 7, days: 2, version: null, branch: "feat/0", labels: [] },
];

let scratch: string;
let dashboard: RunningDashboard;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-explore-")));
  gitRepo(scratch, { "README.md": "explore\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  const ids: string[] = [];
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
      ids.push(id);
    }
  } finally {
    store.close();
  }
  // tmb records its own version on each run, so these are written past it.
  const db = new Database(projectDbPath(scratch));
  for (const [i, { version }] of runs.entries()) db.run("UPDATE runs SET tmb_version = ? WHERE id = ?", [version, ids[i]!]);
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
const pivot = (query: string) => readApi<InsightExplore>(urlOf(`explore?${query}`));
const impact = (query: string) => readApi<InsightChangeImpact>(urlOf(`change-impact?${query}`));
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

  test("a pivot by week counts whole days, whatever column the charts over time draw", async () => {
    const byWeek = (by: string) => pivot(`pivot_measure=runs&pivot_aggregate=count&pivot_group=week&from=${dayBack(2)}&to=${dayBack(0)}&by=${by}`);
    const byHour = await byWeek("hour");
    expect(byHour.cells).not.toHaveLength(0);
    expect(byHour).toEqual(await byWeek("day"));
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

describe("the change impact read", () => {
  test("a version has the medians before and from its first run on, their ratio and both run counts", async () => {
    const { versions } = await impact("pivot_measure=outputTokens");
    expect(versions.map(({ version }) => version)).toEqual([OLD, NEW, NEWEST]);
    const before = outputs((run) => run.days === 10);
    const after = outputs((run) => run.days < 10);
    const sides = [nearestRank(before, 50), nearestRank(after, 50)] as const;
    expect(versions[1]).toMatchObject({ before: { median: sides[0], runs: before.length }, after: { median: sides[1], runs: after.length }, ratio: sides[1] / sides[0] });
  });

  test("too few runs on either side leave no ratio, and a filter keeps the moment a version came in", async () => {
    const { versions } = await impact("");
    expect(versions[0]).toMatchObject({ before: { median: null, runs: 0 }, ratio: null });
    expect(versions[2]).toMatchObject({ before: { runs: 48 }, after: { runs: 1 }, ratio: null });
    const filtered = await impact("role=reviewer&model_id=gpt-6");
    expect(filtered.versions.map(({ firstRunAt }) => firstRunAt)).toEqual(versions.map(({ firstRunAt }) => firstRunAt));
    expect(filtered.versions[1]).toMatchObject({ before: { runs: 6 }, after: { runs: 6 }, ratio: null });
  });

  test("a measure not on the list is refused with 400", async () => {
    expect((await fetch(urlOf("change-impact?pivot_measure=nothing"))).status).toBe(400);
  });
});

describe("the page", () => {
  const [PIVOT, IMPACT] = ['[data-insights-card="pivot"]', '[data-insights-card="change-impact"]'] as const;
  const render = (steps: RenderStep[]) => renderSteps(dashboard.url, steps, [], { TZ: "UTC" });

  test("an address restores its pivot, and a choice in the menu changes the address", () => {
    const hash = "#/insights/explore?pivot_measure=outputTokens&pivot_aggregate=median&pivot_group=model_id&pivot_split=role";
    const [open, table, picked] = render([
      { hash, texts: ["Median output tokens by model ID and role"], selectors: [`${PIVOT} h3`, `${PIVOT} table`, `${PIVOT} [aria-label="Legend"] li`, `${IMPACT} tbody tr`, '[data-tour="menu-Pivot"]', '[data-tour="menu-Measure"]'] },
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
    expect(open!.found[`${IMPACT} tbody tr`]!.map((row) => /too few to compare$|×$/.exec(row)?.[0])).toEqual(["too few to compare", "×", "too few to compare"]);
    expect(picked!.hash).toContain("pivot_aggregate=average");
    expect(picked!.hash).toContain("pivot_split=role");
  });

  test("each period is a series named in the legend and in the table's headers", () => {
    const [step] = render([{ hash: `#/insights/explore?compare=1&from=${dayBack(6)}&to=${dayBack(0)}&p1_from=${dayBack(13)}&p1_to=${dayBack(7)}&pivot_group=model_id`, texts: ["Period 2 runs with a value"], press: [`${PIVOT} [data-action="toggle-view"]`], selectors: [`${PIVOT} [aria-label="Legend"] li`, `${PIVOT} th`, "[data-period-line]"] }]);
    expect(step!.found[`${PIVOT} [aria-label="Legend"] li`]!.map((entry) => entry.split(",")[0])).toEqual(["Period 1 (baseline)", "Period 2"]);
    expect(step!.found[`${PIVOT} th`]).toEqual(["Model ID", ...["Period 1", "Period 2"].flatMap((period) => [`${period} median output tokens`, `${period} runs with a value`, `${period} runs`])]);
    expect(step!.found["[data-period-line]"]![0]).toStartWith("The pivot compares the two periods; change impact shows Period 2:");
  });
});
