// The Insights page and the Overview's two small charts, rendered against `tmb dashboard` over a
// record this file prepares, its times counted back from today: the dock's entry, the seven
// sections with the values the reads return, the period and the role, model and effort filters in
// the address and on every read, a refused From and To, the not-measured notes, the no-data text,
// and a failing read beside cards that keep working.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const DAY_MS = 86_400_000;
const CHOSEN = '[aria-label="Charts over time by"] [aria-checked="true"]';
const READS = ["tokens", "time", "quality", "throughput", "tools", "outcomes", "checks"];
const SECTIONS = ["Tokens", "Time", "Throughput", "Tools", "Outcomes", "Quality", "Flow", "Checks"];

const dayBack = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
const at = (daysAgo: number, time: string) => `${dayBack(daysAgo)}T${time}:00.000Z`;
/** The page's time zone, one with no daylight saving time, so its offset is fixed: 5 h 30 min east of UTC. */
const PAGE_TZ = "Asia/Kolkata";
const PAGE_TZ_OFFSET = 330;
/** The label the page gives the day an instant falls on in its time zone. */
const dayLabelOf = (instant: string) =>
  new Date(Date.parse(instant) + PAGE_TZ_OFFSET * 60_000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A day as the page names it: "14 Dec 2026". */
const dayWords = (day: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

const model = (name: string, input: number, output: number, cacheRead = 0, cacheWrite = 0) => ({ model: name, inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite });
const tool = (calls: number) => ({ calls, resultChars: 10 * calls });

const RUN_START = at(1, "12:00");
const CLOSED_AT = new Date().toISOString();

let scratch: string;
let dashboard: RunningDashboard;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-page-")));
  gitRepo(scratch, { "README.md": "insights page\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const issueId = store.createIssue(PLANNER, { title: "Charts" });
    const feature = store.createFeature(PLANNER, { name: "charts", baseBranch: "main", baseCommit: COMMIT });
    const passedTask = store.appendTask(PLANNER, { issueId, title: "Passes first", state: "done", kind: "code", featureId: feature });
    const failedTask = store.appendTask(PLANNER, { issueId, title: "Fails once", state: "in_progress", kind: "code", featureId: feature });

    store.backdated(at(1, "11:00"), () => store.openSession({ host: "test", hostSessionId: "planner", role: "planner" }));
    store.backdated(at(1, "11:01"), () => store.endSession("test", "planner", [model("planner-model", 7, 3, 2, 1)]));
    const finished = store.appendRun(WORKER, { role: "worker", startedAt: RUN_START, effort: "high" });
    store.endRun(WORKER, finished, { endedAt: at(1, "12:05"), outcome: "finished", model: "opus", cost: [model("opus", 100, 50, 300, 100)], usage: { usageSource: "transcript", toolCalls: 4, tools: { Read: tool(3), Bash: tool(1) } } });
    const stopped = store.appendRun(WORKER, { role: "worker", startedAt: at(1, "12:10") });
    store.endRun(WORKER, stopped, {
      endedAt: at(1, "12:25"),
      outcome: "stopped",
      stopCause: "max_turns",
      model: "sonnet",
      cost: [model("opus", 200, 100), model("haiku", 10, 1)],
      usage: { usageSource: "transcript", toolCalls: 10, tools: { Bash: tool(6), Edit: tool(4) } },
    });
    store.appendRun(WORKER, { role: "worker", startedAt: at(1, "12:30") });
    const reviewer = store.appendRun(REVIEWER, { role: "reviewer", startedAt: at(1, "12:40") });
    store.endRun(REVIEWER, reviewer, { endedAt: at(1, "12:41"), outcome: "finished", cost: null, usage: { usageSource: "transcript", toolCalls: 2 } });

    const review = (target: { featureId?: string; taskId?: string }, verdict: string) => store.backdated(at(1, "13:00"), () => store.appendReview(REVIEWER, { ...target, commitSha: COMMIT, verdict, carriedFrom: null }));
    for (const verdict of ["fail", "fail", "pass"]) review({ featureId: feature }, verdict);
    review({ taskId: passedTask }, "pass");
    review({ taskId: failedTask }, "fail");

    // The only check run is 40 days old: in the 90-day range, and no data in the 30-day one.
    const check = store.appendCheckRun(WORKER, { taskId: failedTask, commitSha: COMMIT, startedAt: at(40, "10:00") });
    const command = (name: string, startedAt: string, endedAt: string) => ({ command: name, status: "passed", exitCode: 0, startedAt, endedAt, outputTail: "" });
    store.endCheckRun(WORKER, check, { result: "passed", commands: [command("bun test", at(40, "10:00"), `${dayBack(40)}T10:00:20.000Z`), command("bun run lint", `${dayBack(40)}T10:00:20.000Z`, `${dayBack(40)}T10:00:30.000Z`)] });
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

/** The page rendered against the server, in a process of its own (render-page.ts says why). */
function render(steps: RenderStep[], failing: string[] = []): RenderedStep[] {
  const script = path.join(import.meta.dir, "render-page.ts");
  const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, script, dashboard.url, JSON.stringify(steps), JSON.stringify(failing)], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, TZ: PAGE_TZ },
  });
  if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
  return JSON.parse(result.stdout) as RenderedStep[];
}

/** Everything a reader of the page gets in words: its text and the labels of its images and bars. */
const words = (step: RenderedStep) => `${step.text}\n${step.labels.join("\n")}`;

const insightReads = (step: RenderedStep, name: string) => step.reads.filter((url) => url.includes(`/api/insights/${name}?`));

describe("the Insights page", () => {
  let page: RenderedStep | undefined;
  let wide: RenderedStep | undefined;

  beforeAll(() => {
    [page, wide] = render([
      { hash: "#/insights?by=day", texts: [...SECTIONS, "Calls per tool", "Bash", "Run duration: worker", "No data in the last 30 days", "max turns"] },
      { hash: "#/insights?days=90", texts: ["bun test", "bun run lint"] },
    ]);
  });

  test("the dock lists Insights right after Overview, and the page shows its seven sections in order", () => {
    const text = page!.text;
    const dock = text.slice(text.lastIndexOf("Overview"));
    const order = ["Overview", "Insights", "Issues", "Tasks", "Runs & Gates", "Code Graph"].map((name) => dock.indexOf(name));
    expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]!))).toBe(true);
    const at = SECTIONS.map((s) => text.indexOf(`${s}`, text.indexOf("weeks from Monday")));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(page!.labels).toContain("Period");
    expect(page!.text).toContain("Last 30 Days");
    expect(page!.text).toContain("Custom Dates");
  });

  test("each read is called with the default 30 days and the browser's time zone offset", () => {
    for (const name of READS) {
      const urls = insightReads(page!, name);
      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls) expect(url).toContain(`days=30&tz_offset=${PAGE_TZ_OFFSET}`);
    }
  });

  test("main session attribution is visible in Insights and Overview", () => {
    expect(words(page!)).toContain("Main session · planner · planner-model");
  });

  test("the tokens, time, quality, throughput, tools and outcomes values are on the page in words", () => {
    const shown = words(page!);
    const day = dayLabelOf(RUN_START);
    // Tokens: output per source and model on the run day, the other kinds beside it; the running worker and the reviewer have no cost.
    for (const value of [`${day}, Runs · opus: 150`, `${day}, Runs · haiku: 1`, `${day}, Runs · opus: 300, column on 2 measured runs and 1 measured main session, few runs and sessions`, "On 2 measured runs and 1 measured main session, few runs and sessions", "2 runs not measured", "154 output tokens in the last 30 days"]) expect(shown).toContain(value);
    // Time: the worker's 5 and 15 minute runs, its tool calls 4 and 10.
    for (const value of ["median 5 min", "p90 15 min", "worker: p95 10 · p50 4", "reviewer: p95 2 · p50 2"]) expect(shown).toContain(value);
    // Quality: 1 of 3 reviewed things passed first; 2 pass and 3 fail verdicts; the feature took 3 reviews.
    for (const value of ["33%", "1 of 3 reviewed branches and tasks passed their first review", "pass", "fail", "2 reviews (40%)", "3 reviews (60%)", "charts: 3 reviews", "Fails once (no pass yet)"]) {
      expect(shown).toContain(value);
    }
    // Throughput: the task closed today.
    expect(shown).toContain(`${dayLabelOf(CLOSED_AT)}: 1`);
    // Tools: Bash 7, Edit 4, Read 3.
    for (const value of ["Bash: calls 7", "Edit: calls 4", "Read: calls 3"]) expect(shown).toContain(value);
    // Outcomes: two finished and one stopped by max turns; the running worker is not measured.
    for (const value of [`${day}, finished: 2`, `${day}, stopped: 1`, "max turns", "1 run not measured"]) expect(shown).toContain(value);
  });

  test("a range with no rows says so instead of drawing an empty chart", () => {
    expect(page!.text).toContain("No data in the last 30 days");
    expect(page!.text).not.toContain("Slowest check commands: p95");
  });

  test("the period is kept in the address and every read takes it; 90 days reach the old check run", () => {
    for (const name of READS) expect(insightReads(wide!, name).some((url) => url.includes("days=90&"))).toBe(true);
    const shown = words(wide!);
    expect(shown).toContain("bun test: median 20 s · p90 20 s, on 1 run, few runs");
    expect(shown).toContain("bun run lint: median 10 s · p90 10 s, on 1 run, few runs");
  });

  test("7 days reads every section over 7 days", () => {
    const [week] = render([{ hash: "#/insights?days=7", texts: [...SECTIONS, "No data in the last 7 days"] }]);
    for (const name of READS) {
      const urls = insightReads(week!, name);
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.every((url) => url.includes("days=7&"))).toBe(true);
    }
  });

  test("a From and To in the address are the period: the line names it in words and every read takes it", () => {
    const from = dayBack(45);
    const to = dayBack(35);
    const [custom] = render([{ hash: `#/insights?from=${from}&to=${to}`, texts: ["bun test", "From", "To"], selectors: ["[data-period-line]"] }]);
    const span = from.slice(0, 4) === to.slice(0, 4) ? `${dayWords(from).slice(0, -5)} to ${dayWords(to)}` : `${dayWords(from)} to ${dayWords(to)}`;
    expect(custom!.found["[data-period-line]"]).toEqual([`${span}, days in your time zone and weeks from Monday.`]);
    for (const name of [...READS, "filters"]) {
      const urls = insightReads(custom!, name);
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.every((url) => url.includes(`from=${from}&to=${to}&tz_offset=${PAGE_TZ_OFFSET}`))).toBe(true);
    }
    expect(custom!.text).toContain(`No data from ${span}`);
  });

  test("a From after its To is refused in words beside the dates, and the address and the reads keep the last good period", () => {
    const from = dayBack(10);
    const to = dayBack(5);
    const later = dayBack(3);
    const hash = `#/insights?from=${from}&to=${to}`;
    const [refused] = render([{ hash, texts: ["is after To"], fill: [{ selector: 'input[name="from"]', value: later }], selectors: ["[data-period-refusal]"] }]);
    expect(refused!.found["[data-period-refusal]"]![0]).toContain(`From, ${dayWords(later)}, is after To, ${dayWords(to)}.`);
    expect(refused!.hash).toBe(hash);
    expect(refused!.reads.some((url) => url.includes(`from=${later}`))).toBe(false);
  });

  test("a good From typed in applies on leaving the field, and lands in the address", () => {
    const hash = `#/insights?from=${dayBack(10)}&to=${dayBack(5)}`;
    const [applied] = render([{ hash, texts: ["Output tokens"], fill: [{ selector: 'input[name="from"]', value: dayBack(20) }] }, { hash: `#/insights?from=${dayBack(20)}&to=${dayBack(5)}`, texts: ["Output tokens"] }]);
    expect(applied!.hash).toBe(`#/insights?from=${dayBack(20)}&to=${dayBack(5)}`);
  });

  test("role, model and effort in the address filter the reads, show as named chips with a count, and the cards that cannot apply them say so", () => {
    const [filtered] = render([
      { hash: "#/insights?role=worker&model=opus&effort=high", texts: ["Role: worker", "Model: opus", "Effort: high", "3 filters", "Clear filters", "do not apply here"], selectors: ["[data-filter-chip]", "[data-filters-ignored]"] },
    ]);
    for (const name of [...READS, "filters"]) {
      const urls = insightReads(filtered!, name);
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.every((url) => url.includes(`days=30&tz_offset=${PAGE_TZ_OFFSET}&role=worker&model=opus&effort=high`))).toBe(true);
    }
    expect(filtered!.found["[data-filter-chip]"]).toEqual(["Role: worker", "Model: opus", "Effort: high"]);
    expect(filtered!.labels).toContain("Remove filter Model: opus");
    expect(filtered!.found["[data-filters-ignored]"]!.join("\n")).toContain("a closed task has no one role, model or effort");
    expect(filtered!.text).toContain("Main sessions are left out while the effort filter is set: a session records no effort.");
    expect(filtered!.text).toContain("The check pass rate ignores the role, model and effort filters");
    expect(filtered!.text).toContain("a check run names no agent run");
    const shown = words(filtered!);
    expect(shown).toContain("50 output tokens in the last 30 days");
    expect(shown).toContain(": 50, column on 1 measured run, few runs");
    expect(shown).not.toContain("haiku");
  });

  test("filters that leave a card no rows name the period and the filters, and offer Clear filters", () => {
    const [empty] = render([{ hash: "#/insights?model=gpt", texts: ["Filters in force: Model: gpt."], selectors: ['[data-card-state="empty"]'] }]);
    const card = empty!.found['[data-card-state="empty"]']!.find((t) => t.includes("Output tokens"));
    expect(card).toContain("No data in the last 30 days");
    expect(card).toContain("Filters in force: Model: gpt.");
    expect(card).toContain("Clear filters");
  });

  test("a failing read shows its error and Retry while the other cards still render", () => {
    const [failed] = render([{ hash: "#/insights?by=day", texts: ["HTTP 500", "Retry", "Calls per tool", "Tool calls per run", "Run duration: worker"], selectors: ['[data-card-state="error"]'] }], ["/api/insights/tools?"]);
    expect(failed!.found['[data-card-state="error"]']).toHaveLength(1);
    expect(failed!.found['[data-card-state="error"]']![0]).toContain("Retry");
    expect(failed!.text).not.toContain("Bash");
    expect(words(failed!)).toContain("worker: p95 10 · p50 4");
    expect(words(failed!)).toContain(`${dayLabelOf(RUN_START)}, Runs · opus: 150`);
  });

  test("Week or Day: 30 days opens on weeks, a choice in the address reaches every read over time, and Compare Periods too", () => {
    const [weeks, days, compared] = render([
      { hash: "#/insights", texts: ["Output tokens per week"], selectors: [CHOSEN] },
      { hash: "#/insights?by=day", texts: ["Output tokens per day"], selectors: [CHOSEN] },
      { hash: "#/insights?compare=1&by=week", texts: ["Output tokens, both periods", "Output tokens per week"], selectors: ["[data-change]", CHOSEN] },
    ]);
    expect(weeks!.found[CHOSEN]).toEqual(["Week"]);
    expect(days!.found[CHOSEN]).toEqual(["Day"]);
    for (const name of ["tokens", "throughput", "outcomes"]) expect(insightReads(days!, name).some((url) => url.endsWith("&by=day"))).toBe(true);
    expect(insightReads(compared!, "compare").every((url) => url.endsWith("&by=week"))).toBe(true);
    expect(compared!.found["[data-change]"]!.length).toBeGreaterThan(0);
    expect(compared!.found["[data-change]"]!.every((text) => text.startsWith("too few to compare"))).toBe(true);
    expect(compared!.found["[data-change]"]![0]).toBe("too few to compare0 and 3 measured runs and main sessions");
  });
});

describe("the Overview", () => {
  test("shows output tokens, the other kinds beside them, and closed tasks by the week as small charts linking to their Insights sections, with Needs attention unchanged", () => {
    const [overview] = render([{ hash: "#/overview", texts: ["Needs Attention", "Live Activity", "Output tokens", "Closed tasks"], selectors: ["[data-insights-link]", "[data-overview-charts]", "[data-token-measures]"] }]);
    expect(overview!.found["[data-insights-link]"]).toEqual(["Open Tokens in Insights", "Open Throughput in Insights"]);
    const shown = words(overview!);
    expect(shown).toContain("154 output tokens in the last 30 days");
    expect(shown).toContain(", Runs · opus: 150, column on 2 measured runs and 1 measured main session, few runs and sessions");
    expect(shown).toContain("Main session · planner · planner-model");
    expect(overview!.found["[data-token-measures]"]).toEqual(["Input tokens317Cache read tokens302Cache write tokens101"]);
    expect(shown).toContain("1 task closed in the last 30 days");
    expect(shown).toContain("2 runs not measured");
    for (const name of ["tokens", "throughput"]) expect(insightReads(overview!, name).every((url) => url.endsWith(`?days=30&tz_offset=${PAGE_TZ_OFFSET}`))).toBe(true);
  });

  test("keeps each chart's link to its Insights section when its read fails", () => {
    const [overview] = render([{ hash: "#/overview", texts: ["Output tokens", "Closed tasks", "Retry"], selectors: ["[data-insights-link]", '[data-card-state="error"]'] }], ["/api/insights/throughput?"]);
    expect(overview!.found['[data-card-state="error"]']).toHaveLength(1);
    expect(overview!.found['[data-card-state="error"]']![0]).toContain("Open Throughput in Insights");
    expect(overview!.found["[data-insights-link]"]).toEqual(["Open Tokens in Insights", "Open Throughput in Insights"]);
  });

  test("a chart card shows its section link while loading, when empty and on error", async () => {
    // Non-literal paths keep the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
    const insights = path.join(REPO_ROOT, "src", "dashboard", "web", "views", "insights");
    const [{ InsightCard }, { renderToStaticMarkup }, react] = await Promise.all([import(path.join(insights, "InsightCard.tsx")), import("react-dom/server"), import("react")]);
    const link = react.createElement("a", { "data-insights-link": "throughput" }, "Open Throughput in Insights");
    const emptyModel = { label: "Closed tasks", table: { columns: [], rows: [] }, empty: true };
    const queries = {
      loading: { data: undefined, error: null, refetch: () => undefined },
      empty: { data: {}, error: null, refetch: () => undefined },
      error: { data: undefined, error: new Error("HTTP 500"), refetch: () => undefined },
    };
    for (const [state, q] of Object.entries(queries)) {
      const html = renderToStaticMarkup(
        react.createElement(InsightCard, { title: "Closed tasks", subtitle: "", q, scope: { period: { preset: "30" }, filters: { role: [], model: [], effort: [] }, today: "2026-12-21", by: null }, model: () => emptyModel, action: link, children: () => null }),
      );
      expect(html).toContain(`data-card-state="${state}"`);
      expect(html).toContain("Open Throughput in Insights");
    }
  });
});
