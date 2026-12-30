// The Insights page and the Overview's two small charts, rendered against `tmb dashboard` over a
// record this file prepares, its times counted back from today: the dock's entry, the seven
// sections behind the section dock with the values the reads return, the old section links, the period, picked on its calendar, and the role, model and effort filters in
// the address and on every read, the not-measured notes, the no-data text,
// and a failing read beside cards that keep working.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore, projectDbPath } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const PR = "https://github.com/o/r/pull/1";
const DAY_MS = 86_400_000;
const COMPARED = "[data-compare] [data-change]";
const PERIOD_BUTTON = ".tmb-settings-menu-trigger[data-summary]:has(+ .tmb-settings-menu-trigger)";
const MEASURE_BUTTON = ".tmb-settings-menu-trigger[data-summary]:has(+ [data-filter-bar])";
const MODEL_BUTTON = "[data-filter-bar] .tmb-settings-menu-trigger";
const tile = (setting: string) => `[data-setting="${setting}"] .tmb-settings-menu-sub-trigger`;
/** What the open menu shows of the one setting it has widened: its choices, and the one marked. */
const CHOICES = ".tmb-settings-menu-sub-panel .tmb-settings-menu-item";
const MARKED = `${CHOICES}[aria-pressed="true"]`;
const day = (date: string) => `[data-day="${date}"]`;
const presetGroup = (name: string) => `[data-preset-group="${name}"]`;
const wheelPickerItem = (nth: number) => `.tmb-wheel-picker-item:nth-of-type(${nth})`;
const DAYS_ITEMS = ["Last 7 days", "Last 14 days", "Last 30 days", "Last 90 days"];
const daysRange = (label: string) => [presetGroup("Days"), wheelPickerItem(DAYS_ITEMS.indexOf(label) + 1)];
const ALL_TIME = ['[data-preset-range="all"]'];
const LAST_MONTH = [presetGroup("Month"), wheelPickerItem(2)];
const SAVE = "[data-calendar-save]";
/** Turns the calendar to months before every range in use and presses their first day, which starts the next period. */
const START_NEXT = [...Array(4).fill('[aria-label="Previous month"]'), "[data-day]:not(:disabled)"];
const PERIOD_ROWS = "[data-period-row]";
const PRESSED_RANGE = '[data-preset-group][aria-pressed="true"]';
const choice = (setting: string, nth: number) => `[data-setting="${setting}"] .tmb-settings-menu-item:nth-of-type(${nth})`;
const READS = ["tokens", "time", "quality", "throughput", "tools", "outcomes", "checks"];
const SECTIONS = ["Summary", "Work mix", "Models", "Cost", "Hosts", "Prompts", "Quality", "Flow", "Explore"];
const SECTION_KEYS = ["summary", "work-mix", "models", "cost", "hosts", "prompts", "quality", "flow", "explore"];
const SECTION_NAV = 'nav[aria-label="Insights sections"]';
const SECTION_LINKS = `${SECTION_NAV} a`;
const CURRENT_SECTION = `${SECTION_NAV} a[aria-current="page"]`;
const HEADING = "[data-insights-section] > h2";
const CARDS = "[data-insights-card]";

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
    store.updateFeature(PLANNER, feature, { state: "pr_open", prUrl: PR, prHeadCommit: COMMIT });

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
  const db = new Database(projectDbPath(scratch));
  db.run("UPDATE runs SET provider = 'firstParty' WHERE model IS NOT NULL");
  db.close();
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

const chosen = (step: RenderedStep) => Object.fromEntries(new URLSearchParams(step.hash.split("?")[1]));

/** Everything a reader of the page gets in words: its text and the labels of its images and bars. */
const words = (step: RenderedStep) => `${step.text}\n${step.labels.join("\n")}`;

const insightReads = (step: RenderedStep, name: string) => step.reads.filter((url) => url.includes(`/api/insights/${name}?`));

describe("the Insights page", () => {
  const steps: RenderedStep[] = [];
  let models: RenderedStep;
  let quality: RenderedStep;
  let flow: RenderedStep;

  beforeAll(() => {
    steps.push(
      ...render([
        { hash: "#/insights?by=day", texts: ["Summary shows up to 6 periods side by side", "As of now, whatever the period"], selectors: [HEADING, CURRENT_SECTION, SECTION_LINKS, CARDS, PERIOD_BUTTON, CHOICES] },
        { hash: "#/insights/work-mix?by=day", texts: ["Most expensive tasks", "Output tokens per closed issue"], selectors: [HEADING, CURRENT_SECTION, CARDS] },
        { hash: "#/insights/models?by=day", texts: ["Calls per tool", "Bash", "Run duration: worker"], selectors: [HEADING, CURRENT_SECTION, CARDS] },
        { hash: "#/insights/cost?by=day", texts: ["Cost per million tokens", "No amount to show"], selectors: [HEADING, CURRENT_SECTION, CARDS] },
        { hash: "#/insights/hosts?by=day", texts: ["Share of runs by host", "No data in the last 30 days"], selectors: [HEADING, CURRENT_SECTION, CARDS] },
        { hash: "#/insights/prompts?by=day", texts: ["A version stands for its prompts and skills", "Run time by version"], selectors: [HEADING, CURRENT_SECTION, CARDS] },
        { hash: "#/insights/quality?by=day", texts: ["max turns", "Pass rates"], selectors: [HEADING, CURRENT_SECTION, CARDS] },
        { hash: "#/insights/flow?by=day", texts: ["Slowest check commands", "No data in the last 30 days", "Issues closed against all issues of the milestone", "Agent runs by the weekday and hour"], selectors: [HEADING, CURRENT_SECTION, CARDS] },
        { hash: "#/insights/explore?by=day", texts: ["Median output tokens by model ID", "Change impact on output tokens by tmb version"], selectors: [HEADING, CURRENT_SECTION, CARDS] },
      ]),
    );
    [models, quality, flow] = [steps[2]!, steps[6]!, steps[7]!];
  });

  test("the dock lists Live and Insights after Overview, and the section dock names its nine sections, each open at its own address", () => {
    const text = steps[0]!.text;
    const dock = text.slice(text.lastIndexOf("Overview"));
    const order = ["Overview", "Live", "Insights", "Trajectory", "Code Graph"].map((name) => dock.indexOf(name));
    expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]!))).toBe(true);
    expect(steps[0]!.found[SECTION_LINKS]).toEqual(SECTIONS);
    expect(steps.map((s) => s.found[HEADING])).toEqual(SECTIONS.map((title) => [title]));
    expect(steps.map((s) => s.found[CURRENT_SECTION])).toEqual(SECTIONS.map((title) => [title]));
    expect(steps.map((s) => s.found[CARDS]?.length ?? 0)).toEqual([1, 7, 14, 7, 4, 4, 15, 9, 2]);
  });

  test("the period is one collapsed button that says the choice in words and shows no option until it opens", () => {
    expect(steps[0]!.found[PERIOD_BUTTON]).toEqual(["Period: Last 30 days · by day"]);
    expect(steps[0]!.found[CHOICES]).toEqual([]);
    for (const label of ["Range: last 30 days", "Group by: Day"]) expect(steps[0]!.labels).toContain(label);
    expect(steps[0]!.labels.some((label) => label.startsWith("Mode:"))).toBe(false);
  });

  test("it opens on one calendar with no date input, where a preset range reaches the address only on Save", () => {
    const at = "#/insights/models?by=day&role=worker";
    const [opened, unsaved, saved, group] = render([
      { hash: at, texts: ["Calls per tool"], press: [PERIOD_BUTTON], selectors: ["[data-calendar]", "[data-preset-group]", PRESSED_RANGE, 'input[type="date"]', '[data-setting="mode"]'] },
      { hash: at, texts: ["Calls per tool"], press: [...daysRange("Last 7 days"), PERIOD_BUTTON], selectors: ["[data-calendar]"] },
      { hash: at, texts: ["Calls per tool"], press: [PERIOD_BUTTON, ...daysRange("Last 7 days"), SAVE], selectors: ["[data-calendar]", PERIOD_BUTTON] },
      { hash: `${at}&days=7`, texts: ["Calls per tool"], press: [PERIOD_BUTTON, tile("by"), choice("by", 1)], selectors: [CHOICES, MARKED] },
    ]);
    expect(opened!.found).toMatchObject({ "[data-preset-group]": ["Days: Last 30 days", "Week", "Month", "Quarter"], [PRESSED_RANGE]: ["Days: Last 30 days"], 'input[type="date"]': [], '[data-setting="mode"]': [] });
    expect(opened!.found["[data-calendar]"]).toHaveLength(1);
    expect(unsaved!.hash).toBe(at);
    expect(unsaved!.found["[data-calendar]"]).toEqual([]);
    expect(chosen(saved!)).toEqual({ by: "day", role: "worker", days: "7" });
    expect(saved!.found).toMatchObject({ "[data-calendar]": [], [PERIOD_BUTTON]: ["Period: Last 7 days · by day"] });
    expect(group!.found).toMatchObject({ [CHOICES]: ["Week", "Day"], [MARKED]: ["Week"] });
    expect(chosen(group!)).toEqual({ by: "week", role: "worker", days: "7" });
  });

  test("a second period saved is Compare Periods with Period 1 as the baseline, and removing back to one clears it", () => {
    const comparison = "#/insights/models?by=week&compare=1&p1_days=90&days=7";
    const [added, removed] = render([
      { hash: "#/insights/models?by=week&days=90", texts: ["Calls per tool"], press: [PERIOD_BUTTON, ...START_NEXT, ...daysRange("Last 7 days"), SAVE], selectors: [PERIOD_BUTTON] },
      { hash: comparison, texts: ["Calls per tool"], press: [PERIOD_BUTTON, '[aria-label="Remove Period 1"]', SAVE], selectors: [PERIOD_BUTTON] },
    ]);
    expect(chosen(added!)).toEqual({ by: "week", compare: "1", p1_days: "90", days: "7" });
    expect(added!.found[PERIOD_BUTTON]).toEqual(["Period: Compare: last 7 days with last 90 days · by week"]);
    expect(chosen(removed!)).toEqual({ by: "week", days: "7" });
  });

  test("a click outside dates and then Last week save as two periods, and the period button and the reopened Week button name Last week", () => {
    const [saved] = render([{ hash: "#/insights/models?by=week&from=2026-01-01&to=2026-01-07", texts: ["Calls per tool"], press: [PERIOD_BUTTON, ...START_NEXT, presetGroup("Week"), wheelPickerItem(2), SAVE], selectors: [PERIOD_BUTTON] }]);
    expect(saved!.found[PERIOD_BUTTON]).toEqual(["Period: Compare: last week with 1 Jan to 7 Jan 2026 · by week"]);
    expect(chosen(saved!)).toEqual({ by: "week", compare: "1", p1_from: "2026-01-01", p1_to: "2026-01-07", days: "last-week" });
    const [reopened] = render([{ hash: saved!.hash, texts: ["Calls per tool"], press: [PERIOD_BUTTON], selectors: [PERIOD_ROWS, PRESSED_RANGE] }]);
    expect(reopened!.found[PERIOD_ROWS]).toHaveLength(2);
    expect(reopened!.found[PRESSED_RANGE]).toEqual(["Week: Last week"]);
  });

  test("six periods added on the calendar all reach the address on Save, a seventh cannot be added, and the address opens the six again", () => {
    const ranges = [LAST_MONTH, ...["Last 7 days", "Last 30 days", "Last 90 days"].map(daysRange), ALL_TIME];
    const press = (list: string[][]) => list.flatMap((range) => [...START_NEXT, ...range]);
    const start = "#/insights/summary?by=week&from=2026-01-05&to=2026-01-11";
    const [saved, seventh] = render([
      { hash: start, texts: ["Output tokens, all 6 periods"], press: [PERIOD_BUTTON, ...press(ranges), SAVE], selectors: [PERIOD_BUTTON] },
      { hash: start, texts: ["Summary shows up to 6 periods"], press: [PERIOD_BUTTON, ...press([...ranges.slice(0, 4), daysRange("Last 14 days")]), ...START_NEXT], selectors: ["[data-period-row]", "[data-calendar-note]"] },
    ]);
    const address = chosen(saved!);
    expect(address).toMatchObject({ compare: "1", p1_from: "2026-01-05", p1_to: "2026-01-11", days: "last-month", p3_days: "7", p4_days: "30", p5_days: "90", p6_days: "all" });
    expect(saved!.found[PERIOD_BUTTON]).toEqual(["Period: Compare: 5 periods with 5 Jan to 11 Jan 2026 · by week"]);
    expect(seventh!.found["[data-period-row]"]).toHaveLength(6);
    expect(seventh!.found["[data-calendar-note]"]).toEqual(["Insights compares 6 periods at most. Remove one to add another."]);

    const [reopened] = render([{ hash: `#/insights/summary?${new URLSearchParams(address)}`, texts: ["Output tokens, all 6 periods"], press: [PERIOD_BUTTON], selectors: ["[data-period-row]", "[data-later-period]", `[data-compare] th`, `[data-chart-card] [data-series]`] }]);
    expect(reopened!.found["[data-period-row]"]).toHaveLength(6);
    expect(reopened!.found["[data-later-period]"]).toHaveLength(4 * 6);
    expect(reopened!.found["[data-compare] th"]).toEqual(["Measure", ...[1, 2, 3, 4, 5, 6].map((n) => `Period ${n}`)]);
    expect(reopened!.found["[data-chart-card] [data-series]"]).toHaveLength(6);
    expect(reopened!.found["[data-chart-card] [data-series]"]![5]).toContain("from Period 1: ");
  });

  test("only the open section's reads are fetched, each with the default 30 days and the browser's time zone offset", () => {
    const names = (step: RenderedStep) => new Set(step.reads.flatMap((url) => /\/api\/insights\/([\w-]+)\?/.exec(url)?.[1] ?? []));
    const added = steps.map((step, i) => [...names(step)].filter((name) => i === 0 || !names(steps[i - 1]!).has(name)).sort());
    expect(added).toEqual([["filters", "summary"], ["flow", "quality", "tokens", "work-mix"], ["models", "task-tokens", "time", "tools"], ["cost"], ["hosts"], ["prompts"], ["outcomes"], ["checks", "throughput"], ["change-impact", "explore"]]);
    for (const name of READS) {
      const urls = insightReads(flow, name);
      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls) expect(url).toContain(`days=30&tz_offset=${PAGE_TZ_OFFSET}`);
    }
  });

  test("a section link keeps the period, the baseline, the filters and the repo of the address and drops the card a link named", () => {
    const query = "days=7&compare=1&p1_days=30&by=day&role=worker&model_id=opus&effort=high";
    const [step] = render([{ hash: `#/insights/models?${query}&section=calls-per-tool`, texts: ["Calls per tool"], selectors: SECTION_KEYS.map((key) => `${SECTION_NAV} a[href="#/insights/${key}?${query}"]`) }]);
    expect(Object.values(step!.found)).toEqual(SECTIONS.map((title) => [title]));
  });

  test("an address of no section opens Summary, and an old section link the section that holds its card now", () => {
    const old = [["tokens", "Models", "Output tokens"], ["time", "Models", "Run duration"], ["throughput", "Flow", "Closed tasks"], ["tools", "Models", "Calls per tool"], ["outcomes", "Quality", "Runs by outcome"], ["quality", "Quality", "First-time pass rate"], ["flow", "Flow", "Lead time per pull request"], ["checks", "Flow", "Slowest check commands"]] as const;
    const rendered = render([{ hash: "#/insights/nonsense", texts: ["Summary shows up to 6 periods"], selectors: [HEADING] }, ...old.map(([key, , card]) => ({ hash: `#/insights?days=30&section=${key}`, texts: [card], selectors: [HEADING] }))]);
    expect(rendered.map((s) => s.found[HEADING])).toEqual([["Summary"], ...old.map(([, tab]) => [tab])]);
    for (const [i, [, , card]] of old.entries()) {
      expect(rendered[i + 1]!.scrolledTo.at(-1)).toStartWith(card);
    }
  });

  test("a link to a card in another section is followed until the section's cards have loaded, or the reader scrolls", () => {
    const summary = { hash: "#/insights/summary", texts: ["Summary shows up to 6 periods"] };
    const card = { hash: "#/insights/quality?section=run-outcomes", texts: ["Runs by outcome"] };
    const [, followed] = render([summary, card]);
    expect(followed!.scrolledTo.at(-1)).toStartWith("Runs by outcome");
    expect(followed!.textAtLastScroll).toBe(followed!.text);
    const [, left] = render([summary, { ...card, wheel: true }]);
    expect(left!.scrolledTo).toHaveLength(1);
  });

  test("leaving a linked card by a press while it loads and coming back scrolls to it again", () => {
    const [, returned] = render([
      { hash: "#/insights/summary", texts: ["Summary shows up to 6 periods"] },
      { hash: "#/insights/flow?section=waiting", leaveTo: "#/insights/quality", texts: ["Waiting"] },
    ]);
    expect(returned!.scrolledTo.at(-1)).toStartWith("Waiting");
    expect(returned!.textAtLastScroll).toBe(returned!.text);
  });

  test("main session attribution is visible in Insights and Overview", () => {
    expect(words(models)).toContain("Main session · planner · planner-model");
  });

  test("the tokens, time, quality, throughput, tools and outcomes values are on their sections in words", () => {
    const day = dayLabelOf(RUN_START);
    const shown = words(models);
    // Tokens: output per source and model on the run day, the other kinds beside it; the running worker and the reviewer have no cost.
    for (const value of [`${day}, Runs · opus: 150`, `${day}, Runs · haiku: 1`, `${day}, Runs · opus: 300, column on 2 measured runs and 1 measured main session, too few to compare`, "On 2 measured runs and 1 measured main session, too few to compare", "2 runs not measured", "154 output tokens in the last 30 days"]) expect(shown).toContain(value);
    // Time: the worker's 5 and 15 minute runs, its tool calls 4 and 10; two runs are too few for a high percentile.
    for (const value of ["median 5 min", "2 ended runs, too few to compare", "worker: median 4", "reviewer: median 2"]) expect(shown).toContain(value);
    expect(shown).not.toMatch(/p9[05] \d/);
    // Tools: Bash 7, Edit 4, Read 3.
    for (const value of ["Bash: calls 7", "Edit: calls 4", "Read: calls 3"]) expect(shown).toContain(value);
    // Quality: 1 of 3 reviewed things passed first; 2 pass and 3 fail verdicts; the feature took 3 reviews.
    // Outcomes: two finished and one stopped by max turns; the running worker is not measured.
    for (const value of ["33%", "1 of 3 reviewed pull requests and tasks passed their first review", "pass", "fail", "2 reviews (40%)", "3 reviews (60%)", "https://github.com/o/r/pull/1: 3 reviews", "Fails once (no pass yet)", `${day}, finished: 2`, `${day}, stopped: 1`, "max turns", "1 run not measured"]) {
      expect(words(quality)).toContain(value);
    }
    // Throughput: the task closed today.
    expect(words(flow)).toContain(`${dayLabelOf(CLOSED_AT)}: 1`);
  });

  test("a range with no rows says so instead of drawing an empty chart", () => {
    expect(flow.text).toContain("No data in the last 30 days");
    expect(flow.labels.filter((label) => label.startsWith("Check command times."))).toEqual([]);
  });

  test("the period is kept in the address and every read takes it; 90 days reach the old check run", () => {
    const [, , wide] = render([
      { hash: "#/insights/models?days=90", texts: ["Calls per tool"] },
      { hash: "#/insights/quality?days=90", texts: ["Pass rates"] },
      { hash: "#/insights/flow?days=90", texts: ["bun test", "bun run lint"] },
    ]);
    for (const name of READS) expect(insightReads(wide!, name).every((url) => url.includes("days=90&"))).toBe(true);
    const shown = words(wide!);
    expect(shown).toContain("bun test: median 20 s, on 1 run, too few to compare");
    expect(shown).toContain("bun run lint: median 10 s, on 1 run, too few to compare");
  });

  test("a From and To in the address are the period: the line names it in words and every read takes it", () => {
    const from = dayBack(45);
    const to = dayBack(35);
    const query = `from=${from}&to=${to}`;
    const rendered = render([
      { hash: `#/insights/models?${query}`, texts: ["Calls per tool"] },
      { hash: `#/insights/quality?${query}`, texts: ["Pass rates"] },
      { hash: `#/insights/flow?${query}`, texts: ["bun test"], selectors: ["[data-period-line]"] },
      { hash: `#/insights/flow?${query}`, texts: ["bun test"], press: [PERIOD_BUTTON], selectors: [PERIOD_ROWS, PRESSED_RANGE] },
    ]);
    const custom = rendered[2]!;
    const span = from.slice(0, 4) === to.slice(0, 4) ? `${dayWords(from).slice(0, -5)} to ${dayWords(to)}` : `${dayWords(from)} to ${dayWords(to)}`;
    expect(custom.found["[data-period-line]"]).toEqual([`${span}, days in your time zone and weeks from Monday.`]);
    expect(rendered[3]!.found[PERIOD_ROWS]).toEqual([`1Period 1${span}11 days`]);
    expect(rendered[3]!.found[PRESSED_RANGE]).toEqual([]);
    for (const name of [...READS, "filters"]) {
      const urls = insightReads(custom, name);
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.every((url) => url.includes(`from=${from}&to=${to}&tz_offset=${PAGE_TZ_OFFSET}`))).toBe(true);
    }
    expect(rendered[0]!.text).toContain(`No data from ${span}`);
  });

  test("an address typed with a From after its To reads the default period", () => {
    const [step] = render([{ hash: `#/insights/models?from=${dayBack(3)}&to=${dayBack(5)}`, texts: ["Calls per tool"], selectors: [PERIOD_BUTTON] }]);
    expect(step!.found[PERIOD_BUTTON]![0]).toStartWith("Period: Last 30 days");
    expect(insightReads(step!, "tokens").every((url) => url.includes("days=30&"))).toBe(true);
  });

  test("two days clicked, the later one first, land in the address as From and To on Save", () => {
    const [from, to] = [dayBack(6), dayBack(2)];
    const [saved] = render([{ hash: "#/insights/models?by=day", texts: ["Output tokens"], press: [PERIOD_BUTTON, '[aria-label="Remove Period 1"]', day(to), day(from), SAVE] }]);
    expect(chosen(saved!)).toEqual({ by: "day", from, to });
  });

  test("role, model and effort in the address filter the reads, show as named chips with a count, and the cards that cannot apply them say so", () => {
    const query = "role=worker&model_id=opus&effort=high";
    const rendered = render([
      { hash: `#/insights/models?${query}`, texts: ["Role: worker", "Model ID: opus", "Effort: high", "3 filters", "Clear filters", "Calls per tool"], selectors: ["[data-filter-chip]"] },
      { hash: `#/insights/quality?${query}`, texts: ["Role: worker", "Pass rates"] },
      { hash: `#/insights/flow?${query}`, texts: ["Role: worker", "do not apply here"], selectors: ["[data-filter-chip]", "[data-filters-ignored]"] },
    ]);
    const [filtered, checked, moved] = rendered;
    for (const name of [...READS, "filters"]) {
      const urls = insightReads(moved!, name);
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.every((url) => url.includes(`days=30&tz_offset=${PAGE_TZ_OFFSET}&role=worker&model_id=opus&effort=high`))).toBe(true);
    }
    for (const step of [filtered!, moved!]) expect(step.found["[data-filter-chip]"]).toEqual(["Role: worker", "Model ID: opus", "Effort: high"]);
    expect(filtered!.labels).toContain("Remove filter Model ID: opus");
    expect(moved!.found["[data-filters-ignored]"]!.join("\n")).toContain("a closed task has no one role, model, effort or billing");
    expect(filtered!.text).toContain("Main sessions are left out while the effort filter is set: a session records no effort.");
    expect(checked!.text).toContain("The check pass rate ignores the role, vendor, family, model, model ID, effort and billing filters");
    expect(checked!.text).toContain("a check run names no agent run");
    const shown = words(filtered!);
    expect(shown).toContain("50 output tokens in the last 30 days");
    expect(shown).toContain(": 50, column on 1 measured run, too few to compare");
    expect(shown).not.toContain("haiku");
  });

  test("one Model button opens Vendor, Family, Model, Model ID and Effort beside the Role menu, and a vendor picked there lands in the address, the reads, the button and a chip", () => {
    const hash = "#/insights/models?by=day";
    const picked = `${hash}&vendor=Anthropic`;
    const [opened, chosen, reloaded] = render([
      { hash, texts: ["Output tokens", "All models"], press: [MODEL_BUTTON], selectors: [MODEL_BUTTON, "[data-filter-menu]", "[data-filter-count]"] },
      { hash: `${hash}&days=30`, texts: ["Vendor: Anthropic", "1 filter"], press: [tile("vendor"), choice("vendor", 2), MODEL_BUTTON, MODEL_BUTTON, tile("vendor")], selectors: [MODEL_BUTTON, MARKED, `${MARKED} [data-menu-mark=checkbox][data-held=all]`, "[data-filter-chip]"] },
      { hash: picked, texts: ["Vendor: Anthropic"], press: [tile("family")], selectors: [MODEL_BUTTON, CHOICES] },
    ]);
    expect(opened!.found[MODEL_BUTTON]).toEqual(["Model: All models"]);
    expect(opened!.found["[data-filter-menu]"]).toHaveLength(3);
    expect(opened!.found["[data-filter-count]"]).toEqual(["No filters"]);
    expect(opened!.labels.filter((l) => /^(Vendor|Family|Model|Model ID|Effort): /.test(l))).toEqual(["Vendor: All vendors", "Family: All families", "Model: All models", "Model ID: All model IDs", "Effort: All efforts"]);
    expect(new URLSearchParams(chosen!.hash.split("?")[1]).getAll("vendor")).toEqual(["Anthropic"]);
    expect(chosen!.found[MODEL_BUTTON]).toEqual(["Model: Anthropic"]);
    expect(chosen!.found[MARKED]).toEqual(["Anthropic 2"]);
    expect(chosen!.found[`${MARKED} [data-menu-mark=checkbox][data-held=all]`]).toHaveLength(1);
    expect(chosen!.found["[data-filter-chip]"]).toEqual(["Vendor: Anthropic"]);
    expect(chosen!.labels).toContain("Remove filter Vendor: Anthropic");
    for (const name of ["tokens", "models", "tools", "filters"]) expect(insightReads(chosen!, name).some((url) => url.includes("vendor=Anthropic"))).toBe(true);
    expect(reloaded!.found[CHOICES]).toEqual(["All families", "Claude 2"]);
  });

  test("a chosen model that a vendor in the address excludes is dropped from the address, and the other choices stay", () => {
    const [dropped] = render([{ hash: "#/insights/models?role=worker&vendor=OpenAI&family=unknown&model_id=opus&model_id=gpt-6", texts: ["Model ID: gpt-6", "4 filters"], selectors: ["[data-filter-chip]"] }]);
    expect(dropped!.hash).toBe("#/insights/models?role=worker&vendor=OpenAI&family=unknown&model_id=gpt-6");
    expect(dropped!.found["[data-filter-chip]"]).toEqual(["Role: worker", "Vendor: OpenAI", "Family: Unknown", "Model ID: gpt-6"]);
  });

  test("filters that leave a card no rows name the period and the filters, and offer Clear filters", () => {
    const [empty] = render([{ hash: "#/insights/models?model_id=gpt", texts: ["Filters in force: Model ID: gpt."], selectors: ['[data-card-state="empty"]'] }]);
    const card = empty!.found['[data-card-state="empty"]']!.find((t) => t.includes("Output tokens"));
    expect(card).toContain("No data in the last 30 days");
    expect(card).toContain("Filters in force: Model ID: gpt.");
    expect(card).toContain("Clear filters");
  });

  test("a failing read shows its error and Retry while the other cards still render", () => {
    const [failed] = render([{ hash: "#/insights/models?by=day", texts: ["HTTP 500", "Retry", "Calls per tool", "Tool calls per run", "Run duration: worker"], selectors: ['[data-card-state="error"]'] }], ["/api/insights/tools?"]);
    expect(failed!.found['[data-card-state="error"]']).toHaveLength(1);
    expect(failed!.found['[data-card-state="error"]']![0]).toContain("Retry");
    expect(failed!.text).not.toContain("Bash");
    expect(words(failed!)).toContain("worker: median 4");
    expect(words(failed!)).toContain(`${dayLabelOf(RUN_START)}, Runs · opus: 150`);
  });

  test("Week or Day: 30 days opens on weeks, a choice in the address reaches every read over time, and Compare Periods too", () => {
    const [weeks, days, closed, ended, compared] = render([
      { hash: "#/insights/models", texts: ["Output tokens per week"], selectors: [PERIOD_BUTTON] },
      { hash: "#/insights/models?by=day", texts: ["Output tokens per day"], selectors: [PERIOD_BUTTON] },
      { hash: "#/insights/flow?by=day", texts: ["Tasks that reached done, per day"] },
      { hash: "#/insights/quality?by=day", texts: ["Runs by outcome"] },
      { hash: "#/insights?compare=1&by=week", texts: ["Output tokens, both periods"], selectors: [COMPARED, PERIOD_BUTTON] },
    ]);
    expect(weeks!.found[PERIOD_BUTTON]).toEqual(["Period: Last 30 days · by week"]);
    expect(days!.found[PERIOD_BUTTON]).toEqual(["Period: Last 30 days · by day"]);
    expect(compared!.found[PERIOD_BUTTON]).toEqual(["Period: Compare: last 30 days with the 30 before · by week"]);
    expect(closed!.text).toContain("Tasks that reached done, per day");
    for (const name of ["tokens", "throughput", "outcomes"]) expect(insightReads(ended!, name).some((url) => url.endsWith("&by=day"))).toBe(true);
    expect(insightReads(compared!, "compare").every((url) => url.endsWith("&by=week"))).toBe(true);
    expect(compared!.found[COMPARED]!.length).toBeGreaterThan(0);
    expect(compared!.found[COMPARED]!.every((text) => text === "too few to compare")).toBe(true);
  });
});

describe("the Overview", () => {
  const LINKS = ['a[href="#/insights/models?days=30&section=output-tokens"]', 'a[href="#/insights/flow?days=30&section=closed-tasks"]'];

  test("shows output tokens, the other kinds beside them, and closed tasks by the week as small charts linking to their Insights sections, with Needs attention unchanged", () => {
    const [overview] = render([{ hash: "#/overview", texts: ["Needs Attention", "Live Activity", "Output tokens", "Closed tasks"], selectors: ["[data-insights-link]", "[data-overview-charts]", "[data-token-measures]", ...LINKS] }]);
    expect(overview!.found["[data-insights-link]"]).toEqual(["Open Tokens in Insights", "Open Closed Tasks in Insights"]);
    for (const link of LINKS) expect(overview!.found[link]).toHaveLength(1);
    const shown = words(overview!);
    expect(shown).toContain("154 output tokens in the last 30 days");
    expect(shown).toContain(", Runs · opus: 150, column on 2 measured runs and 1 measured main session, too few to compare");
    expect(shown).toContain("Main session · planner · planner-model");
    expect(overview!.found["[data-token-measures]"]).toEqual(["Input tokens317Cache read tokens302Cache write tokens101"]);
    expect(shown).toContain("1 task closed in the last 30 days");
    expect(shown).toContain("2 runs not measured");
    for (const name of ["tokens", "throughput"]) expect(insightReads(overview!, name).every((url) => url.endsWith(`?days=30&tz_offset=${PAGE_TZ_OFFSET}`))).toBe(true);
  });

  test("keeps each chart's link to its Insights section when its read fails", () => {
    const [overview] = render([{ hash: "#/overview", texts: ["Output tokens", "Closed tasks", "Retry"], selectors: ["[data-insights-link]", '[data-card-state="error"]'] }], ["/api/insights/throughput?"]);
    expect(overview!.found['[data-card-state="error"]']).toHaveLength(1);
    expect(overview!.found['[data-card-state="error"]']![0]).toContain("Open Closed Tasks in Insights");
    expect(overview!.found["[data-insights-link]"]).toEqual(["Open Tokens in Insights", "Open Closed Tasks in Insights"]);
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
