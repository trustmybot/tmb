// The filter by intent, the top-level parent issue, run as `tmb dashboard`: the four lists, Insights' reads and cards,
// Explore's groups and the issue page, over one record with a chain of three issues, a closed intent, an issue with no
// parent, a run with no task and a conversation.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { InsightCompare, InsightExplore, InsightFilterOptions, InsightFlow, InsightThroughput, InsightTokens, Row, RunListPage } from "../../../src/dashboard/web/api/index.ts";
import { type Actor, type Amount, openProjectStore, projectDbPath } from "../../../src/engine/index.ts";
import { giveAmount } from "../../lib/priced-usage.ts";
import { gitRepo } from "../../lib/project.ts";
import { readApi, renderSteps } from "./api-fixtures.ts";
import type { RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";
const HOUR_AGO = new Date(Date.now() - 3_600_000).toISOString();
const ENDED = new Date(Date.now() - 3_000_000).toISOString();
const NONE = "~none";
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };

// Imported by a computed path: the root typecheck has no JSX or DOM for the page's modules.
const INSIGHTS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "insights");
const reads = await import(path.join(INSIGHTS, "reads.ts"));
const { compareRead } = await import(path.join(INSIGHTS, "compare.ts"));
const { NO_FILTERS } = await import(path.join(INSIGHTS, "filters.ts"));

let scratch: string;
let dashboard: RunningDashboard;
const issues: Record<"goal" | "child" | "grandchild" | "past" | "pastChild" | "lone", string> = { goal: "", child: "", grandchild: "", past: "", pastChild: "", lone: "" };

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-intents-")));
  gitRepo(scratch, { "README.md": "intents\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  const amounts: [id: string, amount: Amount][] = [];
  try {
    const issue = (title: string, parent?: string) => {
      const id = store.createIssue(HUMAN, { title, body: "" });
      if (parent !== undefined) store.linkIssues(id, "parent", parent, HUMAN);
      return id;
    };
    issues.goal = issue("Goal");
    issues.child = issue("Child", issues.goal);
    issues.grandchild = issue("Grandchild", issues.child);
    issues.past = issue("Past goal");
    issues.pastChild = issue("Past child", issues.past);
    issues.lone = issue("Lone");
    store.updateIssue(HUMAN, issues.goal, { status: "in_progress", priority: "high" });
    store.updateIssue(HUMAN, issues.past, { state: "closed" });
    const feature = store.createFeature(PLANNER, { name: "feat/both", baseBranch: "main", baseCommit: "0123456789abcdef0123456789abcdef01234567" });
    const task = (issueId: string, title: string, featureId?: string) => store.appendTask(PLANNER, { issueId, title, state: "in_progress", kind: "code", ...(featureId === undefined ? {} : { featureId }) });
    const [grand, past, lone] = [task(issues.grandchild, "Grand task", feature), task(issues.pastChild, "Past task", feature), task(issues.lone, "Lone task")];
    const run = (role: string, taskId: string | null, outputTokens: number, usd?: number, stopped = false) => {
      const actor: Actor = { kind: "agent", role, host: "claude-code" };
      const id = store.appendRun(actor, { role, startedAt: HOUR_AGO, ...(taskId === null ? {} : { taskId }) });
      store.endRun(actor, id, { endedAt: ENDED, ...(stopped ? { outcome: "stopped", stopCause: "max_turns" } : { outcome: "finished" }), model: "opus", cost: [{ model: "opus", inputTokens: 1, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }], usage: { usageSource: "transcript" } });
      if (usd !== undefined) amounts.push([id, { lines: [{ model: "opus", day: ENDED.slice(0, 10), currency: "USD", low: usd, high: usd, prices: [1] }], missing: [] }]);
    };
    run("worker", grand, 100, 1);
    run("worker", grand, 200, 2);
    run("worker", past, 400, 4, true);
    run("worker", lone, 800, 8);
    run("reviewer", null, 1600);
    const checkId = store.appendCheckRun(WORKER, { taskId: grand, commitSha: "abcdef1234567", startedAt: HOUR_AGO });
    store.endCheckRun(WORKER, checkId, { endedAt: ENDED, result: "passed", commands: [{ command: "bun test", status: "passed", exitCode: 0, startedAt: HOUR_AGO, endedAt: ENDED, outputTail: "" }] });
    store.updateTask(WORKER, grand, { state: "done", move: { cause: "folded", causeRef: null } });
    store.openSession({ host: "claude-code", hostSessionId: "main", role: "planner" });
    store.endSession("claude-code", "main", [{ model: "opus", inputTokens: 1, outputTokens: 3200, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
    const pull = (number: number, fields: Record<string, unknown>) => store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/${number}`, repo_id: store.mirror.repoId(HUMAN, "."), state: "open", remote: REMOTE, remote_id: `P${number}`, ...fields });
    const own = pull(1, { task_id: grand, link_source: "tmb" });
    pull(2, { feature_id: feature, link_source: "tmb" });
    pull(3, {});
    store.recordFailedChecks(SYNCER, own, [{ remoteId: "lint", name: "lint", headCommit: "abcdef1234567", conclusion: "failure", endedAt: ENDED, url: "https://ci.example/lint" }]);
  } finally {
    store.close();
  }
  const db = new Database(projectDbPath(scratch));
  for (const [id, amount] of amounts) giveAmount(db, { of: "run", id }, amount);
  db.close();
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

const read = <T>(route: string) => readApi<T>(new URL(`api/${route}`, dashboard.url));
const render = (steps: RenderStep[]) => renderSteps(dashboard.url, steps);
const menu = '[data-filter-menu="intent"] button';

describe("the lists", () => {
  const ROWS = "tbody tr, li[data-hover-highlight-row]";
  const INTENT = '[data-filter-menu="intent"] > button';
  const titles = async (page: string, intent: string, texts: string[]) => {
    const [shown] = render([{ hash: `#/${page}?intent=${intent}`, texts, selectors: [ROWS, "[data-filter-chip]", INTENT] }]);
    expect(shown!.hash).toContain(`intent=${intent}`);
    return { rows: shown!.found[ROWS]!, chips: shown!.found["[data-filter-chip]"]!, button: shown!.found[INTENT]! };
  };

  test("Issues keeps the intent and every issue below it, or those with none", async () => {
    const goal = await titles("issues", issues.goal, ["Grandchild"]);
    expect(goal.button).toEqual(["Goal"]);
    expect(["Goal", "Child", "Grandchild"].map((title) => goal.rows.filter((row) => row.includes(title)).length > 0)).toEqual([true, true, true]);
    expect(goal.rows).toHaveLength(3);
    const none = await titles("issues", NONE, ["Lone"]);
    expect(none.button).toEqual(["No intent"]);
    expect(none.rows).toHaveLength(1);
  });

  test("Tasks keeps the tasks of its issues, a closed intent marked with the word", async () => {
    const past = await titles("tasks", issues.past, ["Past task"]);
    expect(past.button).toEqual(["Past goal (Closed)"]);
    expect(past.rows).toHaveLength(1);
    expect((await titles("tasks", NONE, ["Lone task"])).rows).toHaveLength(1);
  });

  test("Pull Requests keeps one of several intents under each of them", async () => {
    const rowsOf = async (intent: string, texts: string[]) => (await titles("pulls", intent, texts)).rows.length;
    expect(await rowsOf(issues.goal, ["o/r#1"])).toBe(2);
    expect(await rowsOf(issues.past, ["o/r#2"])).toBe(1);
    expect(await rowsOf(NONE, ["o/r#3"])).toBe(1);
  });

  test("Runs & Gates keeps the runs of its tasks and the remote checks of its pull requests; a run with no task has no intent", async () => {
    const list = (query: string) => read<RunListPage>(`run-list?${query}`);
    const outputs = (page: RunListPage) => page.rows.map(({ kind, row }) => (kind === "run" ? (row as Row)["task_title"] : kind));
    expect(outputs(await list(`intent=${issues.goal}`)).sort()).toEqual(["Grand task", "Grand task", "check", "remote_check"]);
    expect(outputs(await list(`intent=${NONE}`)).sort()).toEqual(["Lone task", null]);
    expect((await list("")).matching).toBe(7);
    expect((await list([issues.goal, issues.past, NONE].map((id) => `intent=${id}`).join("&"))).matching).toBe(7);
    const { button, rows } = await titles("runs", NONE, ["Lone task", "reviewer"]);
    expect(button).toEqual(["No intent"]);
    expect(rows.some((row) => row.includes("Grand task"))).toBe(false);
  });

  test("a choice in the menu lands in the address as the menu closes, and Runs & Gates offers each intent on a wheel", () => {
    const WHEEL = '[role="listbox"][aria-label="Intent"] [role="option"]';
    const [opened] = render([{ hash: "#/runs", texts: ["Lone task"], press: [menu], selectors: [WHEEL] }]);
    const [held, picked] = render([
      { hash: "#/tasks", texts: ["Lone task"], press: [menu, '[role="option"][title="Goal"]'], selectors: ['[role="option"][aria-selected="true"]'] },
      { hash: "#/tasks", texts: ["Clear filters"], press: [menu], selectors: [INTENT] },
    ]);
    expect([held!.hash, held!.found['[role="option"][aria-selected="true"]']]).toEqual(["#/tasks", ["Goal"]]);
    expect(opened!.found[WHEEL]).toEqual(["Any intent", "Goal", "Past goal (Closed)", "No intent"]);
    expect(picked!.hash).toMatch(/^#\/tasks\?intent=/);
    expect(picked!.found[INTENT]).toEqual(["Goal"]);
  });
});

describe("Insights", () => {
  const runsOf = async (query: string) => (await read<InsightExplore>(`insights/explore?pivot_measure=runs&pivot_group=role&${query}`)).cells.reduce((sum, { runs }) => sum + runs, 0);

  test("the reads over runs count the intent's runs, and the parts add up to the whole", async () => {
    expect(await Promise.all([issues.goal, issues.past, NONE].map((id) => runsOf(`intent=${id}`)))).toEqual([2, 1, 2]);
    expect(await runsOf("")).toBe(5);
  });

  test("conversations count under No intent alone, and a card that leaves them out says so", async () => {
    const goal = await read<InsightTokens>(`insights/tokens?intent=${issues.goal}`);
    expect([goal.runs, goal.conversations, goal.conversationsLeftOut]).toEqual([2, 0, ["intent"]]);
    const none = await read<InsightTokens>(`insights/tokens?intent=${NONE}`);
    expect([none.runs, none.conversations, none.conversationsLeftOut]).toEqual([2, 1, []]);
  });

  test("the cards of issues and pull requests take it too, which no other filter reaches", async () => {
    const opened = async (query: string) => (await read<InsightFlow>(`insights/flow?${query}`)).backlog.issues;
    expect(await opened("role=nobody")).toBe(6);
    expect(await opened(`intent=${issues.goal}`)).toBe(3);
    expect(await opened(`intent=${NONE}`)).toBe(1);
    expect(await read<InsightThroughput>(`insights/throughput?intent=${issues.goal}`)).toBeDefined();
    expect(await read<InsightCompare>(`insights/compare?intent=${issues.goal}`)).toBeDefined();
  });

  test("every read the page makes carries the intent and answers by it, the list of reads walked so that a new one is not missed; none ignores it", async () => {
    const scope = (intent: string) => ({ period: { preset: "30" }, filters: { ...NO_FILTERS, intent: [intent] }, by: null });
    const paths = (intent: string): Array<[name: string, path: string]> => [
      ...(reads.INSIGHT_READS as readonly string[]).map((name): [string, string] => [name, reads.insightRead(name, scope(intent), 0, null)]),
      ["compare", compareRead([{ preset: "7" }, { preset: "30" }], scope(intent).filters, 0, null)],
    ];
    const answers = (intent: string) =>
      Promise.all(
        paths(intent).map(async ([name, route]) => {
          expect(route).toContain(`intent=${encodeURIComponent(intent)}`);
          return [name, JSON.stringify(await read<unknown>(route)).replaceAll(intent, "")] as const;
        }),
      );
    const [goal, past] = await Promise.all([answers(issues.goal), answers(issues.past)]);
    expect(goal.map(([name]) => name)).toEqual([...reads.INSIGHT_READS, "compare"]);
    expect(goal.filter(([, answer], i) => answer === past[i]![1]).map(([name]) => name)).toEqual([]);
  });

  test("the menu's options name every intent, with its runs, and those with none", async () => {
    const { intent, intents } = await read<InsightFilterOptions>(`insights/filters?intent=${issues.goal}`);
    expect(intent).toEqual([
      { value: null, runs: 2, conversations: 1 },
      { value: issues.goal, runs: 2, conversations: 0 },
      { value: issues.past, runs: 1, conversations: 0 },
    ]);
    expect(intents.map(({ title }) => title)).toEqual(["Goal", "Past goal"]);
  });

  test("the page keeps the choice in its address and hands it to the reads", () => {
    const [shown, flow] = render([{ hash: `#/insights/cost?intent=${issues.goal}`, texts: ["Intent: Goal", "Conversations are left out while an intent is chosen"], selectors: ["[data-filter-count]"] }, { hash: `#/insights/flow?intent=${issues.past}`, texts: ["Lead time per pull request"] }]);
    expect(shown!.found["[data-filter-count]"]).toEqual(["1 filter"]);
    expect(shown!.reads.some((url) => url.includes("insights/tokens") && url.includes(`intent=${issues.goal}`))).toBe(true);
    expect(flow!.text).not.toContain("do not apply here");
    expect(flow!.text).toContain("Filters in force: Intent: Past goal (Closed).");
  });

  test("Explore groups a measure by intent, the runs with none named No intent", async () => {
    const { cells, intents } = await read<InsightExplore>("insights/explore?pivot_measure=outputTokens&pivot_aggregate=sum&pivot_group=intent");
    expect(new Map(cells.map(({ group, value, runs }) => [group, [value, runs]]))).toEqual(new Map([[issues.goal, [300, 2]], [issues.past, [400, 1]], [null, [2400, 2]]]));
    expect(intents.map(({ title }) => title)).toEqual(["Goal", "Past goal"]);
    const narrowed = await read<InsightExplore>(`insights/explore?pivot_measure=runs&pivot_group=role&intent=${NONE}`);
    expect(narrowed.cells.map(({ group, value }) => [group, value]).sort()).toEqual([["reviewer", 1], ["worker", 1]]);
    const [page] = render([{ hash: "#/insights/explore?pivot_measure=runs&pivot_group=intent", texts: ["Run count by intent", "No intent", "Past goal (Closed)"] }]);
    expect(page!.text).toContain("Goal");
  });

  test("Explore groups amount by intent as it does tokens and run counts, an unpriced run left out of the sum and still counted", async () => {
    const { cells } = await read<InsightExplore>("insights/explore?pivot_measure=amount&pivot_aggregate=sum&pivot_group=intent");
    expect(new Map(cells.map(({ group, value, measured, runs }) => [group, [value, measured, runs]]))).toEqual(new Map([[issues.goal, [3, 2, 2]], [issues.past, [4, 1, 1]], [null, [8, 1, 2]]]));
    const [page] = render([{ hash: "#/insights/explore?pivot_measure=amount&pivot_aggregate=sum&pivot_group=intent", texts: ["Sum amount by intent", "No intent", "Past goal (Closed)"] }]);
    for (const row of ["GoalUSD 3.00", "Past goal (Closed)USD 4.00", "No intentUSD 8.00"]) expect(page!.text).toContain(row);
  });
});

test("an issue's page links to its intent, led by the circle of its status and priority with no badge, and the intent's own page names none", async () => {
  const section = '[data-sidebar-section="Intent"]';
  const circle = (name: string) => `${section} [data-issue-status][aria-label="${name}"]:has(svg)`;
  const [started, closed] = [circle("In progress, high priority"), circle("Done, no priority")];
  const [child, pastChild, goal, lone] = render([issues.grandchild, issues.pastChild, issues.goal, issues.lone].map((id) => ({ hash: `#/issues/${id}`, texts: ["Participants", id], selectors: [section, started, closed, `${section} [data-status-tone]`, `${section} a[href="#/issues/${issues.goal}"]`] })));
  expect(child!.found[section]).toEqual(["IntentGoal"]);
  expect(pastChild!.found[section]).toEqual(["IntentPast goal"]);
  expect([child, pastChild].map((page) => [started, closed, `${section} [data-status-tone]`].map((selector) => page!.found[selector]!.length))).toEqual([[1, 0, 0], [0, 1, 0]]);
  expect((await read<{ intent: Row }>(`issues/${issues.grandchild}`)).intent).toMatchObject({ id: issues.goal, status: "in_progress", priority: "high" });
  expect(child!.found[`${section} a[href="#/issues/${issues.goal}"]`]).toEqual(["Goal"]);
  expect([goal!.found[section], lone!.found[section]]).toEqual([[], []]);
});
