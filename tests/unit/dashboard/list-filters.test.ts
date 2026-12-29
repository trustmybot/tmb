// The Tasks and Runs & Gates pages' filter bars, built from the same shared pieces as the
// Issues page: one menu per categorical field of the rows, filters alone and combined, no sort control
// among the filters but a sort on every column header, the search, filters and sort kept in the
// address, a chosen value marked by a check, aria-checked and a named chip, and the links other
// pages already make into a filtered list still showing the same rows.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RUN_PAGE_SIZE } from "../../../src/dashboard/record/run-filters.ts";
import type { ListStep, ListView } from "./list-filters-render.ts";
import { textOf } from "./html-text.ts";
import { answers } from "./run-list-harness.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const RENDER = path.join(import.meta.dir, "list-filters-render.ts");
const RUN_LIST = path.relative(WEB, path.join(import.meta.dir, "run-list-harness.ts"));

const INSIGHT_FILTERS = path.relative(WEB, path.join(import.meta.dir, "insight-filters-harness.ts"));

const LIST_HEAD = path.relative(WEB, path.join(import.meta.dir, "list-head-harness.ts"));

const { RunList } = await import(path.join(WEB, "views", "runs", "RunsView.tsx"));

type Row = Record<string, unknown>;
type Field = { key: string; label: string; multi?: boolean; noneLabel?: string; name?: (v: string) => string; values: (row: Row) => string[] };
type Facets = {
  applyFilters(rows: Row[], fields: readonly Field[], choice: Record<string, string[]>): Row[];
  facetOptions(rows: Row[], fields: readonly Field[], choice: Record<string, string[]>, field: Field): Array<{ value: string; name: string; count?: number }>;
  NO_VALUE: string;
};
type Column = { key: string; header: string; title?: string; main?: boolean; hideBelow?: string; sortValue?: (row: Row) => unknown };

let facets: Facets;
beforeAll(async () => {
  facets = (await import(path.join(WEB, "shared", "filters", "facets.ts"))) as Facets;
});

async function render(file: string, exportName: string, props: unknown, hash: string, steps: ListStep[] = []): Promise<ListView[]> {
  const proc = Bun.spawn(["bun", RENDER, file, exportName, JSON.stringify(props), hash, JSON.stringify(steps)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`list-filters-render.ts exited ${code}: ${err}`);
  return JSON.parse(out) as ListView[];
}

const agent = (role: string, host = "claude-code") => ({ kind: "agent", role, host, session: "s" });
const ids = (rows: Row[]) => rows.map((r) => r["id"]);
const column = (view: ListView, rows: string[][], header: string) => {
  const at = view.headers.findIndex((h) => h.text === header);
  return rows.map((r) => r[at]);
};
const cell = (view: ListView, header: string) => column(view, view.rows, header);
const visibleCell = (view: ListView, header: string) => column(view, view.visibleRows, header);

const TASKS: Row[] = [
  { id: "t1", title: "Alpha task", state: "in_progress", kind: "code", branch: "tmb/a", issue_id: "i1", issue_title: "Issue One", pull_request: { id: "p1", number: 11, title: null, state: "open", url: "https://github.com/o/r/pull/11", draft: false, merged: false, opened_at: "2026-01-02T00:00:00Z", merged_at: null }, last_check: "passed", remote_checks: ["may_come_from"], agent_runs: 4, tokens: { total: 9_500, runs: 4, notMeasured: 1 }, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-04T00:00:00Z" },
  { id: "t2", title: "Bravo task", state: "done", kind: "docs", branch: "tmb/b", issue_id: "i1", issue_title: "Issue One", pull_request: { id: "p2", number: 12, title: null, state: "merged", url: "https://github.com/o/r/pull/12", draft: false, merged: true, opened_at: "2026-01-02T00:00:00Z", merged_at: null }, last_check: null, remote_checks: [], agent_runs: 0, tokens: { total: null, runs: 0, notMeasured: 0 }, created_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-02T00:00:00Z" },
  { id: "t3", title: "Charlie task", state: "in_review", kind: "code", branch: "tmb/c", issue_id: "i2", issue_title: "Issue Two", pull_request: null, last_check: "failed", remote_checks: ["fixes"], agent_runs: 12, tokens: { total: 1_234_567, runs: 12, notMeasured: 0 }, created_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-03T00:00:00Z" },
  { id: "t4", title: "Delta task", state: "done", kind: "code", branch: "tmb/d", issue_id: "i2", issue_title: "Issue Two", pull_request: { id: "p2", number: 12, title: null, state: "merged", url: "https://github.com/o/r/pull/12", draft: false, merged: true, opened_at: "2026-01-02T00:00:00Z", merged_at: null }, last_check: "passed", remote_checks: ["may_come_from", "fixes"], agent_runs: 3, tokens: { total: null, runs: 3, notMeasured: 3 }, created_at: "2026-01-04T00:00:00Z", updated_at: "2026-01-05T00:00:00Z" },
];

describe("the Tasks page", () => {
  let fields: Field[];
  let columns: Column[];
  beforeAll(async () => {
    const mod = (await import(path.join(WEB, "views", "tasks", "TasksView.tsx"))) as { taskFilters(rows: Row[]): Field[]; TASK_COLUMNS: Column[] };
    fields = mod.taskFilters(TASKS);
    columns = mod.TASK_COLUMNS;
  });
  const filtered = (choice: Record<string, string[]>) => ids(facets.applyFilters(TASKS, fields, choice));

  test("filters by state, kind and issue, alone and combined", () => {
    expect(fields.map((f) => f.key)).toEqual(["state", "kind", "delivery", "issue", "intent", "billing", "remote_check", "closed", "agent_runs"]);
    expect(filtered({ state: ["done"] })).toEqual(["t2", "t4"]);
    expect(filtered({ kind: ["docs"] })).toEqual(["t2"]);
    expect(filtered({ issue: ["i2"] })).toEqual(["t3", "t4"]);
    expect(filtered({ state: ["done"], kind: ["code"], issue: ["i2"] })).toEqual(["t4"]);
  });

  test("Billing keeps a task under each billing its agent runs had, in the address and a chip, and one with no run only while nothing is chosen", async () => {
    const rows = TASKS.map((task, i) => ({ ...task, billings: [["OpenRouter API", "Subscription"], [], ["Local"], ["Not recorded"]][i] }));
    const [, chosen, cleared] = await render("views/tasks/TasksView.tsx", "TaskList", { rows }, "#/tasks", [{ menu: "billing", item: "OpenRouter API" }, { clear: true }]);
    expect(chosen!.menus["billing"]!.items.map(({ name }) => name).toSorted()).toEqual(["Local", "Not recorded", "OpenRouter API", "Subscription"]);
    expect([chosen!.hash, chosen!.chips, cell(chosen!, "Title")]).toEqual(["#/tasks?billing=OpenRouter+API", ["Billing: OpenRouter API|Remove filter Billing: OpenRouter API"], ["Alpha task"]]);
    expect(cleared!.rows).toHaveLength(4);
    const [several] = await render("views/tasks/TasksView.tsx", "TaskList", { rows }, "#/tasks?billing=Subscription&billing=Local");
    expect(cell(several!, "Title")).toEqual(["Alpha task", "Charlie task"]);
  });

  test("names an issue by its title, not its id", () => {
    expect(facets.facetOptions(TASKS, fields, {}, fields.find((f) => f.key === "issue")!).map((o) => o.name)).toEqual(["Issue One", "Issue Two"]);
  });

  test("Delivery offers its four choices with how many tasks hold each, and once the read keeps one choice's tasks the others show no count", () => {
    const delivery = fields.find((f) => f.key === "delivery")!;
    const abandoned = { ...TASKS[2]!, id: "t5", state: "abandoned" };
    expect(facets.facetOptions([...TASKS, abandoned], fields, {}, delivery).map((o) => [o.value, o.name, o.count])).toEqual([
      ["none", "Not in a pull request yet", 1],
      ["open", "In an open pull request", 1],
      ["merged", "Merged", 2],
      ["closed", "Closed without merging", 0],
    ]);
    const read = TASKS.filter((task) => ["t2", "t4"].includes(String(task["id"])));
    expect(facets.facetOptions(read, fields, { delivery: ["merged"] }, delivery).map((o) => o.count)).toEqual([undefined, undefined, 2, undefined]);
  });

  test("filters to the tasks a failed remote check may come from and to those that fix one, combined with the other filters", () => {
    const remote = fields.find((f) => f.key === "remote_check")!;
    expect(facets.facetOptions(TASKS, fields, {}, remote).map((o) => [o.name, o.count])).toEqual([["A failed remote check may come from it", 2], ["Fixes a failed remote check", 2]]);
    expect(filtered({ remote_check: ["may_come_from"] })).toEqual(["t1", "t4"]);
    expect(filtered({ remote_check: ["fixes"] })).toEqual(["t3", "t4"]);
    expect(filtered({ remote_check: ["may_come_from"], state: ["done"], issue: ["i2"] })).toEqual(["t4"]);
  });

  test("agent runs keeps the tasks with strictly more than the number, combined with the other filters", () => {
    expect(filtered({ agent_runs: ["3"] })).toEqual(["t1", "t3"]);
    expect(filtered({ agent_runs: ["0"] })).toEqual(["t1", "t3", "t4"]);
    expect(filtered({ agent_runs: ["12"] })).toEqual([]);
    expect(filtered({ agent_runs: ["2"], state: ["done"] })).toEqual(["t4"]);
    expect(facets.facetOptions(TASKS, fields, { agent_runs: ["3"] }, fields.find((f) => f.key === "kind")!).map((o) => [o.value, o.count])).toEqual([["code", 2], ["docs", 0]]);
  });

  test("the title is the main column, and state sorts by its rank", () => {
    expect(columns.filter((c) => c.main).map((c) => c.header)).toEqual(["Title"]);
    const rank = columns.find((c) => c.key === "state")!.sortValue!;
    expect([TASKS[0]!, TASKS[2]!, TASKS[1]!].map(rank)).toEqual([0, 1, 4]);
  });

  describe("in a browser", () => {
    let steps: ListView[];
    const step = (name: string) => steps.find((s) => s.step === name)!;
    beforeAll(async () => {
      steps = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?repo=shop", [
        { menu: "kind", item: "Code" },
        { menu: "state", item: "Done" },
        { header: "Title" },
        { removeChip: 0 },
      ]);
    });

    test("shows every task, most recently updated first, with menus and no sort control among the filters", () => {
      const loaded = step("loaded");
      expect(cell(loaded, "Title")).toEqual(["Delta task", "Alpha task", "Charlie task", "Bravo task"]);
      expect(Object.keys(loaded.menus)).toEqual(["kind", "delivery", "issue", "intent", "billing"]);
      expect(Object.keys(loaded.pairs)).toEqual(["state+remote_check"]);
      expect(loaded.selects).toBe(0);
      expect(loaded.sortWords).toBe(false);
      expect(loaded.headers.every((h) => h.button)).toBe(true);
      expect(loaded.headers.find((h) => h.text === "Updated")!.ariaSort).toBe("descending");
    });

    test("keeps each row's state tone for its hover highlight", () => {
      expect(step("loaded").highlightTones).toEqual(["ok", "run", "warn", "ok"]);
    });

    test("a chosen value shows a check, aria-checked and a named chip, and filters combine in the address", () => {
      const kind = step("kind Code");
      expect(kind.hash).toBe("#/tasks?repo=shop&kind=code");
      expect(kind.menus["kind"]!.items.find((i) => i.name === "Code")).toMatchObject({ role: "menuitemradio", checked: "true", checkShown: true });
      expect(kind.menus["kind"]!.items.find((i) => i.name === "Docs")).toMatchObject({ checked: "false", checkShown: false });
      expect(kind.chips).toEqual(["Kind: Code|Remove filter Kind: Code"]);
      const both = step("state Done");
      expect(both.hash).toBe("#/tasks?repo=shop&kind=code&state=done");
      expect(cell(both, "Title")).toEqual(["Delta task"]);
    });

    test("a header sorts, kept in the address; removing the first chip, State, drops only its value", () => {
      expect(step("header Title").hash).toBe("#/tasks?repo=shop&kind=code&state=done&sort=title&order=asc");
      const removed = step("chip 0 removed");
      expect(removed.hash).toBe("#/tasks?repo=shop&kind=code&sort=title&order=asc");
      expect(cell(removed, "Title")).toEqual(["Alpha task", "Charlie task", "Delta task"]);
    });

    test("a reload of a copied link restores the search, filters and sort", async () => {
      const [reloaded] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?q=task&state=done&sort=title&order=desc");
      expect(cell(reloaded!, "Title")).toEqual(["Delta task", "Bravo task"]);
      expect(reloaded!.headers.find((h) => h.text === "Title")!.ariaSort).toBe("descending");
      expect(reloaded!.chips).toEqual(["State: Done|Remove filter State: Done"]);
    });

    test("each row shows its one pull request by number and state, or that it is in none yet, and no column names a feature branch", async () => {
      const [view] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?sort=pull_request&order=asc");
      expect(Object.fromEntries(cell(view!, "Title").map((title, i) => [title, cell(view!, "Pull request")[i]]))).toEqual({ "Alpha task": "#11open", "Bravo task": "#12merged", "Charlie task": "Not in a pull request yet", "Delta task": "#12merged" });
      expect(cell(view!, "Title").slice(0, 2)).toEqual(["Charlie task", "Alpha task"]);
      expect(view!.headers.map((h) => h.text).filter((text) => /feature/i.test(text))).toEqual([]);
    });

    test("a chosen Delivery is kept in the address and named in a chip", async () => {
      const [, chosen] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?repo=shop", [{ menu: "delivery", item: "Not in a pull request yet" }]);
      expect(chosen!.hash).toBe("#/tasks?repo=shop&delivery=none");
      expect(chosen!.chips).toEqual(["Delivery: Not in a pull request yet|Remove filter Delivery: Not in a pull request yet"]);
    });

    test("an old address naming a feature branch opens the whole list, and links from an issue or the Overview still show the same tasks", async () => {
      const [feature] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?feature=f1");
      expect(feature!.rows).toHaveLength(TASKS.length);
      expect(feature!.chips).toEqual([]);
      const [issue] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?issue=i2&kind=code");
      expect(cell(issue!, "Title")).toEqual(["Delta task", "Charlie task"]);
      const [inProgress] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?state=in_progress");
      expect(cell(inProgress!, "Title")).toEqual(["Alpha task"]);
    });

    test("Tokens shows each task's total short, says what was not measured, and sorts by number with the unmeasured last", async () => {
      const [desc] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?sort=tokens&order=desc");
      const inOrder = cell(desc!, "Title").map((title, i) => [title, cell(desc!, "Tokens")[i]]);
      expect(inOrder.slice(0, 2)).toEqual([["Charlie task", "1.2M"], ["Alpha task", "9.5k1 of 4 runs not measured"]]);
      expect(Object.fromEntries(inOrder.slice(2))).toEqual({ "Delta task": "3 of 3 runs not measured", "Bravo task": "not measured" });
      const [asc] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?sort=tokens&order=asc");
      expect(cell(asc!, "Title").slice(2)).toEqual(["Alpha task", "Charlie task"]);
    });

    test("the Tokens and Amount help say what is counted, and that a review of several tasks is counted in each", () => {
      for (const key of ["tokens", "amount"]) {
        const column = columns.find((c) => c.key === key)!;
        expect(column.title).toContain("the task's own agent runs and every review that covered it");
        expect(column.title).toContain("A review covering several tasks is counted in each of them, so their totals add up to more than was used");
        expect(column.hideBelow).toBeDefined();
      }
    });

    test("Issue, then Last check, then Kind, Branch and Agent runs show only on wider cards, so the list does not scroll sideways", () => {
      const shownFrom = Object.fromEntries(columns.map((c) => [c.header, c.hideBelow]));
      expect(shownFrom).toMatchObject({ Issue: "2xl", "Last check": "monitor", Kind: "3xl", Branch: "3xl", "Agent runs": "3xl", Planner: "lg" });
      for (const always of ["State", "Title", "Pull request", "Updated"]) expect(shownFrom[always]).toBeUndefined();
    });

    // The card's width in rem at each window's width, as a browser lays it out.
    test.each([
      ["1280 px", 80, ["Kind", "Issue", "Branch", "Last check", "Agent runs"]],
      ["1512 px", 88, ["Kind", "Issue", "Branch", "Last check", "Agent runs"]],
      ["1920 px", 85, ["Kind", "Issue", "Branch", "Last check", "Agent runs"]],
      ["2560 px", 102, ["Kind", "Branch", "Agent runs"]],
      ["3000 px", 121, []],
    ])("at a %s window the table hides only the columns that do not fit, Issue last", async (_window, cardRem, hidden) => {
      const [view] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks");
      expect(view!.headers.filter((h) => h.hiddenBelow !== null && parseInt(h.hiddenBelow) > cardRem).map((h) => h.text)).toEqual(hidden);
    });

    test("at a 1512 px window the columns shown are no wider together than their card", async () => {
      // Every width is measured in Chrome at 1512 px in the widest font, JetBrains Mono, rounded up: a row was given the
      // longest usual content (tokens with 12 of 15 runs not measured, a partial amount), and the columns
      // hidden at that width were shown for the measurement. Pull request's alone is worked out, from its
      // cell's fixed width and padding.
      const LEAST_PX: Record<string, number> = { State: 137, Title: 295, Planner: 161, Kind: 76, Issue: 184, "Pull request": 148, Branch: 109, "Last check": 127, "Agent runs": 127, Tokens: 212, Amount: 151, Updated: 149 };
      const [PIN_PX, CARD_PX, CARD_REM] = [37, 1436, 88];
      const [view] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks");
      const widthOf = (headers: ListView["headers"]) => headers.reduce((sum, h) => sum + LEAST_PX[h.text]!, PIN_PX);
      const shown = view!.headers.filter((h) => h.hiddenBelow === null || parseInt(h.hiddenBelow) <= CARD_REM);
      expect(view!.compact).toBe(true);
      expect(shown.map((h) => h.text)).toEqual(["State", "Title", "Planner", "Pull request", "Tokens", "Amount", "Updated"]);
      expect(widthOf(shown)).toBeLessThanOrEqual(CARD_PX);
      expect(widthOf([...shown, view!.headers.find((h) => h.text === "Issue")!])).toBeGreaterThan(CARD_PX);
    });

    test("a task's issue is found by the search while its column is hidden", async () => {
      const [found] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?q=Issue%20Two");
      expect(cell(found!, "Title")).toEqual(["Delta task", "Charlie task"]);
    });

    test("a typed number of agent runs filters with the repo, the search and the other filters, in a chip and the address", async () => {
      const typed = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?repo=shop&q=task", [
        { type: "agent_runs", text: "3" },
        { menu: "state", item: "In review" },
        { removeChip: 1 },
        { type: "agent_runs", text: "007" },
        { clear: true },
        { type: "agent_runs", text: "0" },
        { type: "agent_runs", text: "" },
      ]);
      const at = (name: string) => typed.find((s) => s.step === name)!;
      expect(at("loaded").numbers["agent_runs"]).toEqual({ label: "Agent runs more than", text: "", invalid: "false", refusal: null, described: false });
      expect(cell(at("loaded"), "Agent runs")).toEqual(["3", "4", "12", "0"]);
      expect(at("type 3").hash).toBe("#/tasks?repo=shop&q=task&agent_runs=3");
      expect(cell(at("type 3"), "Title")).toEqual(["Alpha task", "Charlie task"]);
      expect(at("type 3").chips).toEqual(["Agent runs: more than 3|Remove filter Agent runs: more than 3"]);
      expect(at("state In review").hash).toBe("#/tasks?repo=shop&q=task&agent_runs=3&state=in_review");
      expect(cell(at("state In review"), "Title")).toEqual(["Charlie task"]);
      expect(at("chip 1 removed").hash).toBe("#/tasks?repo=shop&q=task&state=in_review");
      expect(at("chip 1 removed").numbers["agent_runs"]!.text).toBe("");
      expect(at("type 007").chips).toEqual(["State: In review|Remove filter State: In review", "Agent runs: more than 7|Remove filter Agent runs: more than 7"]);
      expect(at("cleared").hash).toBe("#/tasks?repo=shop");
      expect(at("cleared").numbers["agent_runs"]!.text).toBe("");
      expect(at("cleared").rows).toHaveLength(4);
      expect(cell(at("type 0"), "Title")).toEqual(["Delta task", "Alpha task", "Charlie task"]);
      expect(at("type ").rows).toHaveLength(4);
      expect(at("type ").hash).toBe("#/tasks?repo=shop");
    });

    test("a value that is not a whole number 0 or above is refused in words beside the field and filters nothing", async () => {
      const values = ["-1", "2.5", "many", "1e3"];
      const typed = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?agent_runs=3", values.map((text) => ({ type: "agent_runs", text })));
      expect(typed[0]!.rows).toHaveLength(2);
      for (const [i, text] of values.entries()) {
        const refused = typed[i + 1]!;
        expect(refused.numbers["agent_runs"]).toEqual({ label: "Agent runs more than", text, invalid: "true", refusal: "Type a whole number, 0 or above. This filter is not applied.", described: true });
        expect(refused.rows).toHaveLength(4);
        expect(refused.chips).toEqual([]);
      }
    });

    test("a copied link restores the agent runs filter and its sort by number, and an empty result names it", async () => {
      const [sorted] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?agent_runs=2&sort=agent_runs&order=desc");
      expect(cell(sorted!, "Agent runs")).toEqual(["12", "4", "3"]);
      expect(sorted!.numbers["agent_runs"]!.text).toBe("2");
      const [empty] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?agent_runs=12");
      expect(empty!.emptyDescription).toBe("Filters in force: Agent runs: more than 12.");
    });

    test("filters that leave no task name themselves and offer Clear filters", async () => {
      const [empty] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?state=done&kind=docs&issue=i2");
      expect(empty!.empty).toBe("No tasks match these filters");
      expect(empty!.emptyDescription).toBe("Filters in force: State: Done, Kind: Docs, Issue: Issue Two.");
      expect(empty!.emptyActions).toEqual(["Clear filters"]);
    });
  });
});

const RUNS: Row[] = [
  { id: 1, task_id: "t1", task_title: "Alpha task", feature_id: "f1", feature_name: "feat/one", role: "worker", host: "claude-code", model: "opus", outcome: "finished", started_at: "2026-01-01T10:00:00Z", ended_at: "2026-01-01T10:05:00Z", created_by: agent("worker"), usage: { total: 15, kinds: [{ kind: "input", tokens: 10 }, { kind: "output", tokens: 5 }] } },
  { id: 2, task_id: "t2", task_title: "Bravo task", role: "reviewer", host: "codex", model: "gpt", outcome: null, started_at: "2026-01-03T10:00:00Z", ended_at: null, created_by: agent("reviewer", "codex"), usage: null },
  { id: 3, task_id: "t1", task_title: "Alpha task", role: "worker", host: "claude-code", model: null, outcome: "stopped", stop_cause: "max_turns", started_at: "2026-01-02T10:00:00Z", ended_at: "2026-01-02T11:00:00Z", created_by: agent("worker"), usage: null },
];
const CHECKS: Row[] = [
  { id: 1, task_id: "t1", task_title: "Alpha task", feature_id: "f1", feature_name: "feat/one", commit_sha: "abc1234", result: "failed", commands: [{ status: "failed" }, { status: "passed" }], started_at: "2026-01-04T10:00:00Z", ended_at: "2026-01-04T10:01:00Z", created_by: agent("worker") },
];

const remoteCheck = (id: string, name: string, ending: string | null, ended_at: string | null, url: string | null = `https://ci.example/${id}`): Row => ({
  id, name, url, ending, ended_at, ran_on: "pull_request", branch: null, pull_request_id: "p12", pull_request_url: "https://github.com/o/r/pull/12", pull_requests: [{ id: "p12", url: "https://github.com/o/r/pull/12", head_commit: "abc" }], head_commit: "abc", commit_url: null, recorded_at: "2026-01-06T00:00:00Z", may_come_from: [], fixed_by: [],
});
const REMOTE_CHECKS: Row[] = [
  remoteCheck("c1", "test", "fixed", "2026-01-05T10:00:00Z"),
  remoteCheck("c2", "lint", "merged_red", "2026-01-01T09:00:00Z"),
  remoteCheck("c3", "build", null, null, null),
];

describe("the Pull Requests page", () => {
  const pull = (number: number, more: Row): Row => ({ id: `p${number}`, url: `https://github.com/o/r/pull/${number}`, state: "open", draft: false, checks: null, failed_checks: 0, linked_to: "nothing", labels: null, opened_at: `2026-01-0${number}T00:00:00Z`, ...more });
  const PULLS = [pull(1, { linked_to: "feature", linked_issues: [{ id: "i1", title: "Issue One" }] }), pull(2, { state: "merged", checks: "success" }), pull(3, { checks: "failure", failed_checks: 2 })];

  const PAIR = "failed_check+linked_to";
  const list = (rows: Row[], hash = "#/pulls", steps: ListStep[] = [], account: string | null = null) => render("views/pulls/PullRequestsView.tsx", "PullRequestList", { rows, account }, hash, steps);
  const titles = (view: ListView) => view.rows.map(([title]) => title);
  const shownAt = (hashes: string[], rows = PULLS) => Promise.all(hashes.map(async (hash) => titles((await list(rows, hash))[0]!)));
  const [ONE, TWO, THREE] = ["o/r#1", "o/r#2", "o/r#3"];

  test("lists newest first as rows of no table, each choice of a wheel kept in the address", async () => {
    const [loaded, failed, cleared, linked] = await list(PULLS, "#/pulls", [{ menu: "failed_check", item: "Yes" }, { clear: true }, { menu: "linked_to", item: "Issue" }]);
    expect(loaded!.headers).toEqual([]);
    expect(titles(loaded!)).toEqual([THREE, TWO, ONE]);
    expect(Object.keys(loaded!.menus)).toEqual(["author", "billing"]);
    expect(Object.keys(loaded!.pairs)).toEqual([PAIR, "intent"]);
    expect(loaded!.pairs[PAIR]).toMatchObject({ name: "Filter by has a failed check and linked to", icon: expect.stringContaining("octicon-checklist") });
    expect([failed!.hash, titles(failed!)]).toEqual(["#/pulls?failed_check=yes", [THREE]]);
    expect(cleared!.rows).toEqual(loaded!.rows);
    expect([linked!.hash, titles(linked!)]).toEqual(["#/pulls?linked_to=issue", [ONE]]);
  });

  test("the wheels show the icons the rows use, and none for a choice the rows do not draw", async () => {
    const rows = [...PULLS, pull(4, { linked_to: "task", task_id: "t1", task_title: "Task One" }), pull(5, { linked_to: "unread", closes: null })];
    const [, opened] = await list(rows, "#/pulls", [{ pair: PAIR, open: true }]);
    const drawn = opened!.pairs[PAIR]!.wheels.map(({ label, items, marks }) => [label, items.map((item, i) => [item, /octicon-([\w-]+)/.exec(marks[i] ?? "")?.[1] ?? null])]);
    expect(drawn).toEqual([
      ["Has a failed check", [["Any has a failed check", null], ["Yes", "x-circle-fill"], ["No", null]]],
      ["Linked to", [["Any linked to", null], ["Task", "tasklist"], ["Issue", "issue-opened"], ["Not read yet", "link"], ["Nothing", null]]],
    ]);
  });

  test("an address naming a state opens its tab, one naming several the first of them, and Clear filters keeps the tab", async () => {
    expect(await shownAt(["#/pulls?state=merged", "#/pulls?state=merged&state=open", "#/pulls?state=%7Eany", "#/pulls?state=gone"])).toEqual([[TWO], [THREE, ONE], [THREE, TWO, ONE], [THREE, TWO, ONE]]);
    const [narrowed, cleared] = await list(PULLS, "#/pulls?state=open&failed_check=yes", [{ clear: true }]);
    expect([titles(narrowed!), cleared!.hash, titles(cleared!)]).toEqual([[THREE], "#/pulls?state=open", [THREE, ONE]]);
  });

  test("a tab is kept in the address, and All leaves it without one", async () => {
    const [, closed, all] = await list(PULLS, "#/pulls", [{ clickOn: '[role="radio"]:nth-child(5)' }, { clickOn: '[role="radio"]:nth-child(1)' }]);
    expect([closed!.hash, closed!.empty]).toEqual(["#/pulls?state=closed", "No closed pull requests yet"]);
    expect([all!.hash, titles(all!)]).toEqual(["#/pulls", [THREE, TWO, ONE]]);
  });

  test("the address's search, sort and order still work, and a sort by nothing the list has shows newest first", async () => {
    const sorted = { "sort=opened_at&order=asc": [ONE, TWO, THREE], "sort=title&order=asc": [ONE, TWO, THREE], "sort=url": [THREE, TWO, ONE], "sort=checks&order=asc": [THREE, TWO, ONE], "sort=checks&order=desc": [TWO, THREE, ONE], "sort=state&order=desc": [TWO, THREE, ONE], "sort=gone&order=asc": [THREE, TWO, ONE], "q=r%232": [TWO] };
    expect(await shownAt(Object.keys(sorted).map((query) => `#/pulls?${query}`))).toEqual(Object.values(sorted));
  });

  test("the Sort menu keeps its choice in the address", async () => {
    const chosen = (await list(PULLS, "#/pulls", [{ clickOn: "[data-sort-menu] button" }, { clickOn: "[data-sort-menu] [role=menuitemradio]:nth-child(2)" }])).at(-1)!;
    expect([chosen.hash, titles(chosen)]).toEqual(["#/pulls?sort=opened_at&order=asc", [ONE, TWO, THREE]]);
  });

  test("Billing keeps a pull request under each billing of its tasks' runs, and one with no run only while nothing is chosen", async () => {
    const rows = [pull(1, { billings: ["Local", "Subscription"] }), pull(2, { billings: [] }), pull(3, { billings: ["Custom endpoint"] })];
    expect(await shownAt(["#/pulls", "#/pulls?billing=Subscription", "#/pulls?billing=Local&billing=Custom+endpoint"], rows)).toEqual([[THREE, TWO, ONE], [ONE], [THREE, ONE]]);
  });

  describe("with the project's account set", () => {
    const AUTHORED = [pull(1, { author: "Octo-Cat" }), pull(2, { author: "ann" }), pull(3, { author: null })];
    const authored = (hash: string, steps: ListStep[] = [], account = "octo-cat") => list(AUTHORED, hash, steps, account);
    const author = (view: ListView) => view.menus["author"]!.name;

    test("starts on that account's pull requests, in any case of letters, and those with no author, both said by the filter's button, and clearing lists all and keeps that in the address", async () => {
      const [loaded, cleared] = await authored("#/pulls", [{ clear: true }]);
      expect([titles(loaded!), author(loaded!)]).toEqual([[THREE, ONE], "Filter by author: 2 chosen (Octo-Cat, No author)"]);
      expect([cleared!.hash, author(cleared!), titles(cleared!)]).toEqual(["#/pulls?author=%7Eany", "Filter by author", [THREE, TWO, ONE]]);
      const [reloaded] = await authored(cleared!.hash);
      expect(titles(reloaded!)).toEqual([THREE, TWO, ONE]);
    });

    test("each starting author can be unticked, and an author the address names wins", async () => {
      const [, own, all] = await authored("#/pulls", [{ menu: "author", item: "No author" }, { menu: "author", item: "Octo-Cat" }]);
      expect([titles(own!), titles(all!)]).toEqual([[ONE], [THREE, TWO, ONE]]);
      const [named] = await authored("#/pulls?author=ann");
      expect(titles(named!)).toEqual([TWO]);
    });

    test("an account that opened none is still named by the filter", async () => {
      const [loaded] = await authored("#/pulls", [], "bob");
      expect([author(loaded!), titles(loaded!)]).toEqual(["Filter by author: 2 chosen (bob, No author)", [THREE]]);
    });

    test("another selected account starts on its own pull requests, unless the address names an author", async () => {
      const [loaded] = await authored("#/pulls", [], "ANN");
      expect([titles(loaded!), author(loaded!)]).toEqual([[THREE, TWO], "Filter by author: 2 chosen (ann, No author)"]);
      const [named] = await authored("#/pulls?author=Octo-Cat", [], "ANN");
      expect(titles(named!)).toEqual([ONE]);
      const [all] = await authored("#/pulls?author=%7Eany", [], "ANN");
      expect(titles(all!)).toEqual([THREE, TWO, ONE]);
    });
  });
});

describe("pressing a chip's × while its field's menu holds a new tick", () => {
  const pressed = async (file: string, exportName: string, props: unknown, hash: string, field: string, tick: string, chip: string) => {
    const views = await render(file, exportName, props, hash, [{ list: field, open: true }, { list: field, tick }, { clickOn: `[aria-label="Remove filter ${chip}"]` }]);
    expect(views[2]!.hash).toBe(hash);
    const { hash: address, chips } = views.at(-1)!;
    return [address, chips.map((words) => words.split("|")[0])];
  };
  test("keeps the tick and drops the chip's value on Tasks", async () => {
    const rows = TASKS.map((task, i) => ({ ...task, billings: [i % 2 === 0 ? "API" : "Local"] }));
    expect(await pressed("views/tasks/TasksView.tsx", "TaskList", { rows }, "#/tasks?billing=API", "billing", "Local", "Billing: API")).toEqual(["#/tasks?billing=Local", ["Billing: Local"]]);
  });

  test("keeps the tick and drops the chip's value on Insights", async () => {
    expect(await pressed(INSIGHT_FILTERS, "ServedInsightFilters", { billings: ["API", "Local"] }, "#/insights?billing=API", "billing", "Local", "Billing: API")).toEqual(["#/insights?billing=Local", ["Billing: Local"]]);
  });
});

describe("the Issues list and the selected account", () => {
  const issue = (number: number, assignees: string[] | null): Row => ({ id: `i${number}`, title: `Issue ${number}`, state: "open", status: "todo", status_category: "unstarted", labels: [], assignees, opened_at: `2026-01-0${number}T00:00:00Z` });
  const ISSUES = [issue(1, ["Octo-Cat"]), issue(2, ["ann"]), issue(3, null), issue(4, ["ann", "Octo-Cat"])];
  const list = (hash: string, steps: ListStep[] = [], account: string | null = "octo-cat") => render("views/issues/IssueList.tsx", "IssueList", { rows: ISSUES, account }, hash, steps);
  const people = (view: ListView) => view.pairs["author+assignee"]!;
  const assignee = (view: ListView) => people(view).name;
  const UNFILTERED = "Filter by author and assignee";
  const titles = (view: ListView) => view.rows.map(([title]) => title);

  test("starts on the issues assigned to that account, in any case of letters, which its filter's button says", async () => {
    const [loaded] = await list("#/issues");
    expect(titles(loaded!)).toEqual(["Issue 4", "Issue 1"]);
    expect([people(loaded!).shown.map(({ text }) => text), assignee(loaded!)]).toEqual([["Octo-Cat"], `${UNFILTERED}. Assignee: Octo-Cat`]);
  });

  test("turning the account back to any lists every issue, and a reload of that address stays unfiltered", async () => {
    const [, removed] = await list("#/issues", [{ menu: "assignee", item: "Any assignee" }]);
    expect([removed!.hash, assignee(removed!), titles(removed!)]).toEqual(["#/issues?assignee=%7Eany", UNFILTERED, ["Issue 4", "Issue 3", "Issue 2", "Issue 1"]]);
    const [reloaded] = await list(removed!.hash);
    expect(titles(reloaded!)).toEqual(["Issue 4", "Issue 3", "Issue 2", "Issue 1"]);
  });

  test("an assignee the address names wins over the starting filter", async () => {
    const [named] = await list("#/issues?assignee=ann");
    expect(titles(named!)).toEqual(["Issue 4", "Issue 2"]);
    expect(assignee(named!)).toBe(`${UNFILTERED}. Assignee: ann`);
  });

  test("another selected account starts on its own issues", async () => {
    const [loaded] = await list("#/issues", [], "ANN");
    expect(titles(loaded!)).toEqual(["Issue 4", "Issue 2"]);
    expect(assignee(loaded!)).toBe(`${UNFILTERED}. Assignee: ann`);
  });

  test("an account with no issue assigned says which filter leaves the list empty", async () => {
    const [loaded] = await list("#/issues", [], "bob");
    expect(loaded!.rows).toEqual([]);
    expect([loaded!.empty, loaded!.emptyDescription, loaded!.emptyActions]).toEqual(["No open issues match these filters", "Filters in force: Assignee: bob.", ["Clear filters"]]);
  });

  test("with no account set the list is unfiltered", async () => {
    const [loaded] = await list("#/issues", [], null);
    expect([assignee(loaded!), titles(loaded!)]).toEqual([UNFILTERED, ["Issue 4", "Issue 3", "Issue 2", "Issue 1"]]);
  });
});

describe("the Runs & Gates page", () => {
  let fields: Field[];
  let rows: Row[];
  let columns: { key: string; cell?: (r: Row) => unknown }[];
  let runsAndChecks: (runs: Row[], checks: Row[], remoteChecks?: Row[]) => Row[];
  beforeAll(async () => {
    const mod = (await import(path.join(WEB, "views", "runs", "RunsView.tsx"))) as { RUN_FILTERS: Field[]; RUN_LIST_COLUMNS: typeof columns; runsAndChecks(runs: Row[], checks: Row[], remoteChecks?: Row[]): Row[] };
    runsAndChecks = mod.runsAndChecks;
    fields = mod.RUN_FILTERS;
    columns = mod.RUN_LIST_COLUMNS;
    rows = mod.runsAndChecks(RUNS, CHECKS);
  });
  const filtered = (choice: Record<string, string[]>) => ids(facets.applyFilters(rows, fields, choice));

  test("lists agent runs and check runs together, each with its kind, role, host and status", () => {
    expect(rows.map((r) => [r["id"], r["kind"], r["role"], r["host"], r["status"]])).toEqual([
      ["run:1", "run", "worker", "claude-code", "finished"],
      ["run:2", "run", "reviewer", "codex", "running"],
      ["run:3", "run", "worker", "claude-code", "stopped"],
      ["check:1", "check", "worker", "claude-code", "failed"],
    ]);
  });

  test("a run's Model cell shows the requested model while none is reported", () => {
    const cell = columns.find((c) => c.key === "model")!.cell!;
    const unresolved = { ...rows[2]!, requested_model: "sonnet" };
    expect(renderToStaticMarkup(cell(unresolved) as ReactElement)).toContain(">sonnet<");
    expect(renderToStaticMarkup(cell(rows[2]!) as ReactElement)).toContain("—");
  });

  test("filters by kind, role, status and host, alone and combined", () => {
    expect(fields.map((f) => f.key)).toEqual(["kind", "role", "outcome", "ended_as", "vendor", "family", "model", "effort", "host", "billing", "intent", "stop_cause", "started"]);
    expect(filtered({ kind: ["check"] })).toEqual(["check:1"]);
    expect(filtered({ kind: ["run", "check"] })).toEqual(["run:1", "run:2", "run:3", "check:1"]);
    expect(filtered({ role: ["reviewer"] })).toEqual(["run:2"]);
    expect(filtered({ outcome: ["running"] })).toEqual(["run:2"]);
    expect(filtered({ host: ["claude-code"] })).toEqual(["run:1", "run:3", "check:1"]);
    expect(filtered({ kind: ["run"], role: ["worker"], outcome: ["stopped"] })).toEqual(["run:3"]);
    expect(filtered({ kind: ["check"], host: ["codex"] })).toEqual([]);
  });

  test("the Role filter names the user User, and the stored value still filters", () => {
    const withUsers = runsAndChecks(RUNS, [...CHECKS, { ...CHECKS[0]!, id: "2", created_by: { kind: "human" } }]);
    expect(facets.facetOptions(withUsers, fields, {}, fields.find((f) => f.key === "role")!).map((o) => [o.value, o.name])).toContainEqual(["human", "User"]);
    expect(ids(facets.applyFilters(withUsers, fields, { role: ["human"] }))).toEqual(["check:2"]);
  });

  test("a vendor, family, model or effort keeps every run its read answered and leaves out the checks, which have no model", () => {
    const all = runsAndChecks(RUNS, CHECKS, REMOTE_CHECKS);
    for (const key of ["vendor", "family", "model", "effort"]) {
      expect(ids(facets.applyFilters(all, fields, { [key]: ["one", "two"] }))).toEqual(["run:1", "run:2", "run:3"]);
      expect(facets.applyFilters(all, fields, { [key]: [facets.NO_VALUE], kind: ["check"] })).toEqual([]);
    }
  });

  describe("the columns by the kinds shown", () => {
    const CHECK_COLUMNS = ["Kind", "Status", "Task", "Planner", "Host", "Duration", "Started"];
    const EVERY_COLUMN = ["Kind", "Role", "Status", "Task", "Planner", "Model", "Host", "Tokens", "Amount", "Duration", "Started"];
    const show = async (hash: string, steps: ListStep[] = [], props: object = { runs: RUNS, checks: CHECKS, remoteChecks: REMOTE_CHECKS }) => render(RUN_LIST, "ServedRunList", props, hash, steps);
    const headers = (view: ListView) => view.headers.map((h) => h.text);

    test("checks and remote checks hide what they can never fill, and a kind that fills it brings it back", async () => {
      const [loaded, checks, both, remote, runs] = await show("#/runs", [{ menu: "kind", item: "Check" }, { menu: "kind", item: "Remote check" }, { menu: "kind", item: "Check" }, { menu: "kind", item: "Agent run" }]);
      expect(headers(loaded!)).toEqual(EVERY_COLUMN);
      expect(headers(checks!)).toEqual(CHECK_COLUMNS);
      expect(headers(both!)).toEqual(CHECK_COLUMNS);
      expect(headers(remote!)).toEqual(["Kind", "Status", "Task", "Started"]);
      expect(headers(runs!)).toEqual(EVERY_COLUMN);
      expect(headers((await show("#/runs?kind=check&kind=remote_check"))[0]!)).toEqual(CHECK_COLUMNS);
      expect(headers((await show("#/runs?kind=check&kind=run"))[0]!)).toEqual(EVERY_COLUMN);
    });

    test("several kinds are chosen from the menu, each with a check mark and a chip that removes it alone, and none chosen shows every kind", async () => {
      const [loaded, , both, one, none] = await show("#/runs", [{ menu: "kind", item: "Check" }, { menu: "kind", item: "Remote check" }, { removeChip: 0 }, { removeChip: 0 }]);
      const marks = (view: ListView) => view.menus["kind"]!.items.map((i) => [i.name, i.role, i.checked, i.checkShown]);
      expect(both!.hash).toBe("#/runs?kind=check&kind=remote_check");
      expect(marks(both!)).toEqual([["Agent run", "menuitemcheckbox", "false", false], ["Check", "menuitemcheckbox", "true", true], ["Remote check", "menuitemcheckbox", "true", true]]);
      expect(both!.chips).toEqual(["Kind: Check|Remove filter Kind: Check", "Kind: Remote check|Remove filter Kind: Remote check"]);
      expect(new Set(cell(both!, "Kind"))).toEqual(new Set(["Check", "Remote check"]));
      expect(one!.hash).toBe("#/runs?kind=remote_check");
      expect(none!.hash).toBe("#/runs");
      expect(none!.rows).toEqual(loaded!.rows);
    });

    test("the rows never decide them: an empty search or an empty list keeps the columns of its kinds", async () => {
      expect(headers((await show("#/runs?q=nothing-holds-this"))[0]!)).toEqual(EVERY_COLUMN);
      expect(headers((await show("#/runs?kind=run", [], { runs: [], checks: CHECKS }))[0]!)).toEqual(EVERY_COLUMN);
      expect(headers((await show("#/runs", [], { runs: [], checks: CHECKS }))[0]!)).toEqual(EVERY_COLUMN);
    });

    test("a sort on a column that is hidden falls back to newest first", async () => {
      const [byTokens, checks] = await show("#/runs?sort=tokens&order=asc", [{ menu: "kind", item: "Remote check" }]);
      expect(byTokens!.headers.find((h) => h.text === "Tokens")!.ariaSort).toBe("ascending");
      expect(checks!.headers.find((h) => h.text === "Started")!.ariaSort).toBe("descending");
      expect(cell(checks!, "Task")).toEqual(["test on #12", "lint on #12", "build on #12"]);
    });

    test("the Model menu is off, with the reason as its tooltip, only while no kind shown has a model", async () => {
      const [loaded, checks, pressed, , remote] = await show("#/runs", [{ menu: "kind", item: "Check" }, { modelMenu: true }, { menu: "kind", item: "Remote check" }, { menu: "kind", item: "Check" }]);
      expect(loaded!.modelMenu).toEqual({ text: "Model: All models", disabled: null, tooltip: null, open: "false" });
      expect(checks!.modelMenu).toMatchObject({ disabled: "true", tooltip: "Check runs have no model" });
      expect(pressed!.modelMenu!.open).toBe("false");
      expect(remote!.modelMenu!.tooltip).toBe("Remote checks have no model");
      const [both, open] = await show("#/runs?kind=check&kind=remote_check").then(async ([first]) => [first, (await show("#/runs", [{ modelMenu: true }]))[1]]);
      expect(both!.modelMenu!.tooltip).toBe("Check runs and remote checks have no model");
      expect(open!.modelMenu!.open).toBe("true");
    });

    test("each value chosen in the Model menu has a chip that removes it alone, and Clear filters drops them all", async () => {
      const [loaded, removed, cleared] = await show("#/runs?vendor=OpenAI&vendor=Anthropic&model=~none&effort=high", [{ removeChip: 0 }, { clear: true }]);
      expect(loaded!.chips.map((chip) => chip.split("|")[0])).toEqual(["Vendor: OpenAI", "Vendor: Anthropic", "Model: No model recorded", "Effort: high"]);
      expect(loaded!.modelMenu!.text).toBe("Model: 2 vendors · No model recorded · high");
      expect(removed!.hash).toBe("#/runs?model=%7Enone&effort=high&vendor=Anthropic");
      expect(cleared!.hash).toBe("#/runs");
    });
  });

  test("Ended as offers each ending in words and keeps only remote checks, which the run filters never count", () => {
    const all = runsAndChecks(RUNS, CHECKS, REMOTE_CHECKS);
    const options = (key: string) => facets.facetOptions(all, fields, {}, fields.find((f) => f.key === key)!).map((o) => [o.name, o.count]);
    const kept = (choice: Record<string, string[]>) => ids(facets.applyFilters(all, fields, choice));
    expect(options("kind")).toEqual([["Agent run", 3], ["Check", 1], ["Remote check", 3]]);
    expect(options("ended_as")).toEqual([["Merged while failing", 1], ["Fixed", 1], ["Not known yet", 1]]);
    expect(options("role").map(([name]) => name)).not.toContain("No role");
    expect(options("host").map(([name]) => name)).not.toContain("No host");
    expect(options("outcome").map(([name]) => name)).not.toContain("Fixed");
    expect(kept({ kind: ["remote_check"] })).toEqual(["remote_check:c1", "remote_check:c2", "remote_check:c3"]);
    expect(kept({ ended_as: ["merged_red"] })).toEqual(["remote_check:c2"]);
    expect(kept({ ended_as: [facets.NO_VALUE] })).toEqual(["remote_check:c3"]);
    expect(kept({ kind: ["check"], ended_as: ["fixed"] })).toEqual([]);
    expect(kept({ role: ["worker"], ended_as: ["fixed"] })).toEqual([]);
  });

  test("a remote check fills only the columns that say something of it, by its end, with links to the remote, its pull request's page and the tasks it may come from", async () => {
    const [view] = await render(RUN_LIST, "ServedRunList", { runs: RUNS, checks: CHECKS, remoteChecks: REMOTE_CHECKS }, "#/runs");
    expect(cell(view!, "Kind")).toEqual(["Remote check", "Check", "Agent run", "Agent run", "Agent run", "Remote check", "Remote check"]);
    const [first] = view!.rows;
    const shown = Object.fromEntries(view!.headers.map((h, i) => [h.text, first![i]]));
    expect(shown).toMatchObject({ Kind: "Remote check", Status: "fixed", Task: "test on #12", Role: "", Model: "", Host: "", Tokens: "", Amount: "", Duration: "" });
    expect(shown["Started"]).not.toBe("");
    const noTime = view!.rows.at(-1)!;
    expect(noTime.filter((text) => text !== "")).toEqual(["Remote check", "not known yet", "build on #12"]);
    const task = columns.find((c) => c.key === "task_title")!.cell!;
    const links = (row: Row) => [...renderToStaticMarkup(task(row) as ReactElement).matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    const CANDIDATES = [{ id: "t1", title: "Alpha task" }, { id: "t2", title: "Bravo task" }];
    const [linked, , unlinked] = runsAndChecks([], [], [{ ...REMOTE_CHECKS[0]!, may_come_from: CANDIDATES }, ...REMOTE_CHECKS.slice(1)]);
    expect(links(linked!)).toEqual(["https://ci.example/c1", "#/pulls/p12", "#/tasks/t1", "#/tasks/t2"]);
    expect(links(unlinked!)).toEqual(["#/pulls/p12"]);
    expect(renderToStaticMarkup(task(linked!) as ReactElement)).toContain("It may come from any of 2 tasks");
    const [searched] = await render(RUN_LIST, "ServedRunList", { runs: RUNS, checks: CHECKS, remoteChecks: REMOTE_CHECKS }, "#/runs?q=lint&ended_as=merged_red");
    expect(cell(searched!, "Task")).toEqual(["lint on #12"]);
    expect(searched!.chips).toEqual(["Ended as: Merged while failing|Remove filter Ended as: Merged while failing"]);
  });

  // The card's width in rem at each window's width, as a browser lays it out; the columns fit it only without the ones named.
  test.each([
    ["1280 px", 80, ["Model", "Host", "Amount", "Duration"]],
    ["1512 px", 88, ["Model", "Host", "Duration"]],
    ["1920 px", 85, ["Model", "Host", "Duration"]],
    ["2560 px", 102, ["Host", "Duration"]],
  ])("at a %s window the table hides only the columns that do not fit, Duration before Model, and Model before Amount and Tokens", async (_window, cardRem, hidden) => {
    const [view] = await render(RUN_LIST, "ServedRunList", { runs: RUNS, checks: CHECKS }, "#/runs");
    expect(view!.headers.filter((h) => h.hiddenBelow !== null && parseInt(h.hiddenBelow) > cardRem).map((h) => h.text)).toEqual(hidden);
  });

  test("at a 1512 px window the columns shown are no wider together than their card", async () => {
    // Every width is measured in Chrome at 1512 px in the widest font, JetBrains Mono, rounded up: rows were given the
    // longest usual content (a remote check, a run that stopped before it started, a start in an earlier year), and the
    // columns hidden at that width were shown for the measurement. None is worked out.
    const LEAST_PX: Record<string, number> = { Kind: 144, Role: 168, Status: 213, Task: 295, Planner: 161, Model: 217, Host: 115, Tokens: 124, Amount: 106, Duration: 115, Started: 149 };
    const [PIN_PX, CARD_PX, CARD_REM] = [37, 1436, 88];
    const [view] = await render(RUN_LIST, "ServedRunList", { runs: RUNS, checks: CHECKS }, "#/runs");
    const shown = view!.headers.filter((h) => h.hiddenBelow === null || parseInt(h.hiddenBelow) <= CARD_REM);
    expect(shown.length).toBe(8);
    expect(shown.reduce((sum, h) => sum + LEAST_PX[h.text]!, PIN_PX)).toBeLessThanOrEqual(CARD_PX);
  });

  describe("a list longer than one page", () => {
    const EXTRA = 5;
    const checks = Array.from({ length: RUN_PAGE_SIZE + EXTRA }, (_, at) => ({ ...CHECKS[0]!, id: at + 1, task_title: `Task ${at + 1}`, result: at === 0 ? "failed" : "passed", started_at: new Date(Date.UTC(2026, 0, 1, 0, at)).toISOString() }));

    test("says how many rows it shows, how many match and how many there are, and Show more reaches the oldest", async () => {
      const [first, whole] = await render(RUN_LIST, "ServedRunList", { runs: RUNS, checks }, "#/runs?kind=check", [{ more: true }]);
      expect(first!.rows).toHaveLength(RUN_PAGE_SIZE);
      expect(first!.listCount).toBe(`Showing ${RUN_PAGE_SIZE} of ${checks.length} matching, ${checks.length + RUNS.length} in all`);
      expect(cell(first!, "Task")).not.toContain("Task 1");
      expect(first!.more).toBe(true);
      expect(cell(whole!, "Task")).toEqual(checks.map((check) => check.task_title).reverse());
      expect(whole!.listCount).toBe(`Showing ${checks.length} of ${checks.length} matching, ${checks.length + RUNS.length} in all`);
      expect(whole!.more).toBe(false);
    });

    test("a filter finds a row older than the first page", async () => {
      const [failed] = await render(RUN_LIST, "ServedRunList", { checks }, "#/runs?outcome=failed");
      expect(cell(failed!, "Task")).toEqual(["Task 1"]);
      expect(failed!.chips).toEqual(["Status: Failed|Remove filter Status: Failed"]);
      expect(failed!.listCount).toBe(`Showing 1 of 1 matching, ${checks.length} in all`);
      expect(failed!.more).toBe(false);
    });

    test("a row that two pages hold, as when a run starts between two reads, is listed once", () => {
      const [page] = answers({ checks: checks.slice(0, 2) }, new URLSearchParams());
      const html = renderToStaticMarkup(createElement(RunList, { pages: [page, page] }));
      expect(html.match(/data-hover-highlight-row/g)).toHaveLength(2);
    });

    test("a list its filters leave empty says that none match", async () => {
      const [none] = await render(RUN_LIST, "ServedRunList", { checks: CHECKS }, "#/runs?q=nothing-holds-this");
      expect(none!.listCount).toBe("Showing 0 of 0 matching, 1 in all");
      expect(none!.empty).toBe("No runs match these filters");
    });
  });

  test("Per Day says how many days its limit cuts, and nothing while they are whole or their total is not read yet", async () => {
    const rows = [{ day: "2026-01-02", runs: 1, unmeasured: 0, tokens: [], duration_ms: 1000 }];
    const ofDays = async (total?: number) => (await render("views/runs/RunsView.tsx", "DayList", { rows, total }, "#/runs", []))[0]!.cutLists;
    expect(await ofDays(1001)).toEqual(["Shown: the newest 1,000 of 1,001 days. The filters narrow the list and reach the older ones too."]);
    expect(await ofDays(1000)).toEqual([]);
    expect(await ofDays()).toEqual([]);
  });

  test("a run's amount opens the price of each token kind with what the kind comes to and since when; Escape closes it", async () => {
    const price = (kind: string, amount: number, conditions = "") => ({ model: "opus", kind, conditions, amount, currency: "USD", validFrom: "22 Dec 2026" });
    const priced = {
      ...RUNS[0]!,
      cost: [{ model: "opus", inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 50_000 }],
      amount: { totals: [{ currency: "USD", low: 6.4, high: 6.4 }], partial: false, source: "estimate", billing: null, vendorReported: null, prices: [price("input", 4), price("output", 20), price("cache write", 8, "kept 1h")], gaps: [] },
    };
    const [loaded, open, closed] = await render(RUN_LIST, "ServedRunList", { runs: [priced], checks: CHECKS }, "#/runs", [{ openAmount: 0 }, { key: "Escape" }]);
    expect(loaded!.amountPanel).toBeNull();
    expect(open!.amountPanel).toEqual([
      ["Model", "Token kind", "Amount", "Price per million tokens", "Valid from"],
      ["opus", "input", "USD 4.00", "USD 4.00", "22 Dec 2026"],
      ["opus", "output", "USD 2.00", "USD 20.00", "22 Dec 2026"],
      ["opus", "cache write, kept 1h", "USD 0.40", "USD 8.00", "22 Dec 2026"],
    ]);
    expect(closed!.amountPanel).toBeNull();
  });

  describe("in a browser", () => {
    let steps: ListView[];
    const step = (name: string) => steps.find((s) => s.step === name)!;
    beforeAll(async () => {
      steps = await render(RUN_LIST, "ServedRunList", { runs: RUNS, checks: CHECKS }, "#/runs", [{ menu: "kind", item: "Agent run" }, { menu: "role", item: "worker" }, { header: "Duration" }]);
    });

    test("shows newest first, with the status's reason in words, and no sort control among the filters", () => {
      const loaded = step("loaded");
      expect(cell(loaded, "Kind")).toEqual(["Check", "Agent run", "Agent run", "Agent run"]);
      expect(cell(loaded, "Status").map((o) => o!.replace("runningrunning", "running"))).toEqual(["failed1 of 2 failed", "running", "stoppedmax turns", "finished"]);
      expect(Object.keys(loaded.menus)).toEqual(["kind", "outcome", "ended_as", "billing", "intent"]);
      expect(Object.keys(loaded.pairs)).toEqual(["role+host"]);
      expect(loaded.modelMenu!.text).toBe("Model: All models");
      expect(loaded.selects).toBe(0);
      expect(loaded.sortWords).toBe(false);
      expect(loaded.headers.every((h) => h.button)).toBe(true);
      expect(loaded.headers.find((h) => h.text === "Started")!.ariaSort).toBe("descending");
    });

    test("a check run's Model and Tokens show nothing, and an agent run missing them says so", () => {
      expect(visibleCell(step("loaded"), "Model")).toEqual(["", "gpt", "—", "opus"]);
      expect(visibleCell(step("loaded"), "Tokens")).toEqual(["", "not measured", "not measured", "15"]);
      expect(visibleCell(step("loaded"), "Amount")).toEqual(["", "not priced", "not priced", "not priced"]);
    });

    test("a screen reader is told a check run's blank Model, Tokens and Amount do not apply", () => {
      const NOT_APPLICABLE = "not applicable to a check run";
      expect(cell(step("loaded"), "Model")).toEqual([NOT_APPLICABLE, "gpt", "—The model was not recorded for this run", "opus"]);
      expect(cell(step("loaded"), "Tokens")).toEqual([NOT_APPLICABLE, "not measured", "not measured", "15"]);
      expect(cell(step("loaded"), "Amount")[0]).toBe(NOT_APPLICABLE);
    });

    test("no column, search or placeholder names the feature branch, and an old address that sorts by it shows newest first", async () => {
      const [found] = await render(RUN_LIST, "ServedRunList", { runs: RUNS, checks: CHECKS }, "#/runs?q=feat/one");
      expect(found!.empty).toBe("No runs match these filters");
      const [sorted] = await render(RUN_LIST, "ServedRunList", { runs: RUNS, checks: CHECKS }, "#/runs?sort=feature_name&order=desc");
      expect(sorted!.rows).toEqual(step("loaded").rows);
      const [page] = answers({ runs: RUNS, checks: CHECKS }, new URLSearchParams());
      expect(renderToStaticMarkup(createElement(RunList, { pages: [page] }))).not.toMatch(/feat\/one|feature/i);
    });

    test("a review of a whole branch says how many tasks it covers and links to their pull request, or to their issues while they are in none", () => {
      const review = { ...RUNS[1]!, task_id: null, task_title: null, feature_id: "f1", feature_name: "feat/one" };
      const cellOf = (delivery: object) => renderToStaticMarkup(createElement("p", null, columns.find((c) => c.key === "task_title")!.cell!({ ...review, delivery }) as ReactElement));
      const delivered = cellOf({ pull_request: { id: "p1", title: "Round 21", url: "https://github.com/o/r/pull/21" }, issues: [], tasks: 3 });
      expect(textOf(delivered)).toBe("review covering 3 tasks in Round 21");
      expect(delivered).toContain('href="#/pulls/p1"');
      const waiting = cellOf({ pull_request: null, issues: [{ id: "i1", title: "The goal" }, { id: "i2", title: "Another" }], tasks: 1 });
      expect(textOf(waiting)).toBe("review covering 1 task for The goal and 1 more · Not in a pull request yet");
      expect(waiting).toContain('href="#/issues/i1"');
    });

    test("filters combine and a header sorts, all kept in the address and restored on reload", async () => {
      expect(step("role worker").hash).toBe("#/runs?kind=run&role=worker");
      expect(step("role worker").chips).toEqual(["Kind: Agent run|Remove filter Kind: Agent run", "Role: worker|Remove filter Role: worker"]);
      const sorted = step("header Duration");
      expect(sorted.hash).toBe("#/runs?kind=run&role=worker&sort=duration&order=desc");
      expect(cell(sorted, "Started").length).toBe(2);
      expect(cell(sorted, "Task")).toEqual(["Alpha task", "Alpha task"]);
      const [reloaded] = await render(RUN_LIST, "ServedRunList", { runs: RUNS, checks: CHECKS }, sorted.hash);
      expect(reloaded!.rows).toEqual(sorted.rows);
      expect(reloaded!.chips).toEqual(sorted.chips);
      expect(reloaded!.headers.find((h) => h.text === "Duration")!.ariaSort).toBe("descending");
    });
  });
});

const MODEL_TRIGGER = '[aria-haspopup="dialog"][data-tour="menu-Model"]';
const openModel: ListStep = { clickOn: MODEL_TRIGGER };

describe("a list's head holds every kind of filter", () => {
  const head = (hash: string, steps: ListStep[] = [], props: object = {}) => render(LIST_HEAD, "ListUnderHead", props, hash, steps);
  const at = ({ hash, hashChanges, listCount }: ListView) => [hash, hashChanges, listCount];
  const NUMBER = "agent_runs";
  const typing = (text: string): ListStep[] => [{ list: NUMBER, open: true }, { type: NUMBER, text }];

  test("each is an icon that names itself, and a field only a link sets has none until it is in force", async () => {
    const [loaded] = await head("#/runs");
    expect([loaded!.menus["kind"]!.name, ...["status", "model", NUMBER].map((key) => loaded!.pairs[key]!.name)]).toEqual(["Filter by kind", "Filter by status", "Filter by model", "Filter by agent runs"]);
    for (const key of ["status", "model", NUMBER]) expect([key, loaded!.pairs[key]!.trigger, loaded!.pairs[key]!.tooltip]).toEqual([key, "", loaded!.pairs[key]!.name]);
    expect([Object.keys(loaded!.menus), Object.keys(loaded!.pairs)]).toEqual([["kind"], ["status", "model", NUMBER]]);
  });

  test("each says its value in words while in force", async () => {
    const [loaded] = await head("#/runs?agent_runs=1&vendor=Anthropic&stop_cause=timeout&started=2026-01-02");
    expect(loaded!.pairs[NUMBER]).toMatchObject({ trigger: "more than 1", name: "Filter by agent runs: more than 1" });
    expect(loaded!.pairs["model"]).toMatchObject({ trigger: "Anthropic", name: "Filter by model. Vendor: Anthropic" });
    expect(loaded!.menus["stop_cause"]).toMatchObject({ trigger: "timeout", name: "Filter by stop cause: timeout" });
    expect(loaded!.menus["started"]!.trigger).not.toBe("");
  });

  test.each([
    ["a click outside", { list: NUMBER, close: "outside" }],
    ["Enter", { list: NUMBER, press: "Enter" }],
    ["its own button", { list: NUMBER, close: "trigger" }],
    ["the focus leaving it", { list: NUMBER, close: "focus" }],
  ] as Array<[string, ListStep]>)("a number typed filters nothing until %s applies it, in one change", async (_, close) => {
    const [, opened, typed, closed] = await head("#/runs", [...typing("4"), close]);
    expect([opened!.opened, opened!.numbers[NUMBER]!.label]).toEqual([["Filter by agent runs"], "Agent runs more than"]);
    expect([at(typed!), typed!.numbers[NUMBER]!.text]).toEqual([["#/runs", 0, "3"], "4"]);
    expect([at(closed!), closed!.opened]).toEqual([["#/runs?agent_runs=4", 1, "2"], []]);
  });

  test("Escape drops the text typed", async () => {
    const [escaped, reopened] = (await head("#/runs?agent_runs=1", [...typing("4"), { list: NUMBER, press: "Escape" }, { list: NUMBER, open: true }])).slice(-2);
    expect([at(escaped!), escaped!.opened, escaped!.focused]).toEqual([["#/runs?agent_runs=1", 0, "3"], [], "Filter by agent runs: more than 1"]);
    expect(reopened!.numbers[NUMBER]!.text).toBe("1");
  });

  test("a refused text says why in words, stays in the address and on the button, and emptying the box removes it", async () => {
    const REFUSAL = "Type a whole number, 0 or above. This filter is not applied.";
    const [, , typed, closed, , , emptied] = await head("#/runs", [...typing("abc"), { list: NUMBER, press: "Enter" }, ...typing(""), { list: NUMBER, press: "Enter" }]);
    expect(typed!.numbers[NUMBER]).toMatchObject({ invalid: "true", refusal: REFUSAL, described: true });
    expect(at(closed!)).toEqual(["#/runs?agent_runs=abc", 1, "3"]);
    expect(closed!.pairs[NUMBER]).toMatchObject({ trigger: "abc", name: `Filter by agent runs: abc. ${REFUSAL}` });
    expect([at(emptied!), emptied!.pairs[NUMBER]!.trigger]).toEqual([["#/runs", 2, "3"], ""]);
  });

  test("a field only a link sets lists what is chosen alone, ticked and with no count, and unticking it removes the filter as the menu closes", async () => {
    const [loaded, , unticked, closed] = await head("#/runs?stop_cause=timeout", [{ list: "stop_cause", open: true }, { list: "stop_cause", tick: "timeout" }, { list: "stop_cause", close: "outside" }]);
    expect(loaded!.menus["stop_cause"]!.items).toEqual([{ name: "timeout", title: "timeout", role: "menuitemcheckbox", checked: "true", checkShown: true }]);
    expect([at(loaded!), at(unticked!), unticked!.menus["stop_cause"]!.items[0]!.checked]).toEqual([["#/runs?stop_cause=timeout", 0, "1"], ["#/runs?stop_cause=timeout", 0, "1"], "false"]);
    expect([at(closed!), closed!.menus["stop_cause"]]).toEqual([["#/runs", 1, "3"], undefined]);
  });

  test("the Model menu holds its choice, offers the held vendor's families, and a click outside applies it in one change and does nothing else", async () => {
    const [, vendor, family, closed] = await head("#/runs", [openModel, { inModel: "vendor", tick: "OpenAI" }, { inModel: "family", tick: "GPT" }, { clickOn: "[data-list-count]" }]).then(([loaded, , ...rest]) => [loaded, ...rest]);
    expect(at(vendor!)).toEqual(["#/runs", 0, "3"]);
    expect([at(family!), family!.modelChoices]).toEqual([["#/runs", 0, "3"], [{ name: "All families", chosen: false }, { name: "GPT", chosen: true }]]);
    expect([at(closed!), closed!.opened, closed!.clickPrevented]).toEqual([["#/runs?vendor=OpenAI&family=GPT", 1, "2"], [], true]);
    expect(closed!.pairs["model"]).toMatchObject({ trigger: "OpenAI · GPT", name: "Filter by model. Vendor: OpenAI, Family: GPT" });
  });

  test("in the Model menu Enter applies, and Escape drops, with the focus back on its button", async () => {
    const ticked: ListStep[] = [openModel, { inModel: "vendor", tick: "Anthropic" }];
    const [entered, escaped] = await Promise.all(["Enter", "Escape"].map(async (key) => (await head("#/runs", [...ticked, { key }])).at(-1)!));
    expect([at(entered!), entered!.opened, entered!.focused]).toEqual([["#/runs?vendor=Anthropic", 1, "1"], [], "Filter by model. Vendor: Anthropic"]);
    expect([at(escaped!), escaped!.opened, escaped!.focused]).toEqual([["#/runs", 0, "3"], [], "Filter by model"]);
  });

  test("the Model menu that cannot open says why", async () => {
    const [loaded, pressed] = await head("#/runs", [openModel], { disabledReason: "Check runs have no model" });
    expect([loaded!.pairs["model"]!.name, loaded!.pairs["model"]!.tooltip, pressed!.opened]).toEqual(["Filter by model", "Check runs have no model", []]);
  });

  test("with no room the filters not in force fold into More, from where each opens in the head and goes back once left", async () => {
    const [loaded, number, left, model, ticked, escaped, beside, reopened, leftModel] = await head(
      "#/runs",
      [{ pickInMore: "Agent runs" }, { clickOn: "[data-list-count]" }, { pickInMore: "Model" }, { inModel: "vendor", tick: "OpenAI" }, { key: "Escape" }, { clickOn: "[data-list-count]" }, { clickOn: MODEL_TRIGGER }, { clickOn: "[data-list-count]" }],
      { headerWidth: 80 },
    );
    expect(loaded!.inMore).toEqual(["Kind", "Status", "Model", "Agent runs"]);
    expect([number!.opened, number!.inMore]).toEqual([["Filter by agent runs"], ["Kind", "Status", "Model"]]);
    expect([left!.opened, left!.inMore]).toEqual([[], loaded!.inMore]);
    expect([model!.opened, model!.focused]).toEqual([["Filter by model"], "Model settings"]);
    expect([ticked!.opened, ticked!.modelChoices.find(({ chosen }) => chosen)?.name]).toEqual([["Filter by model"], "OpenAI"]);
    expect([escaped!.opened, escaped!.inMore]).toEqual([[], ["Kind", "Status", "Agent runs"]]);
    expect([beside!.opened, reopened!.opened, leftModel!.opened, leftModel!.inMore]).toEqual([[], ["Filter by model"], [], loaded!.inMore]);
    const [inForce] = await head("#/runs?agent_runs=4&vendor=OpenAI", [], { headerWidth: 80 });
    expect([inForce!.inMore, Object.keys(inForce!.pairs)]).toEqual([["Kind", "Status"], ["model", NUMBER]]);
  });
});

describe("the Model menu on Insights", () => {
  const families = { Anthropic: ["Claude Opus"], OpenAI: ["GPT"] };
  const insights = (hash: string, steps: ListStep[]) => render(INSIGHT_FILTERS, "ServedInsightFilters", { families }, hash, steps);
  const charts = (view: ListView) => view.reads.filter((url) => url.includes("insights/tokens"));
  const HELD: ListStep[] = [openModel, { inModel: "vendor", tick: "OpenAI" }, { inModel: "family", tick: "GPT" }];

  test("while it is open only its own options are read again, and a click outside applies the choice in one change", async () => {
    const [loaded, , vendor, family, closed] = await insights("#/insights", [...HELD, { clickOn: "[data-filter-count]" }]);
    expect(charts(loaded!)).toHaveLength(1);
    expect([vendor!.hash, family!.hash, family!.hashChanges, charts(family!)]).toEqual(["#/insights", "#/insights", 0, charts(loaded!)]);
    expect(family!.modelChoices).toEqual([{ name: "All families", chosen: false }, { name: "GPT", chosen: true }]);
    expect([closed!.hash, closed!.hashChanges, closed!.modelMenu!.open, closed!.modelMenu!.text]).toEqual(["#/insights?vendor=OpenAI&family=GPT", 1, "false", "Model: OpenAI · GPT"]);
    expect(charts(closed!)).toHaveLength(2);
  });

  test("a family the held vendor excludes is dropped before the choice is applied, in the same change", async () => {
    const closed = (await insights("#/insights?family=GPT", [openModel, { inModel: "vendor", tick: "Anthropic" }, { key: "Enter" }])).at(-1)!;
    expect([closed.hash, closed.hashChanges]).toEqual(["#/insights?vendor=Anthropic", 1]);
  });

  test("Escape drops the choice", async () => {
    const escaped = (await insights("#/insights", [...HELD, { key: "Escape" }])).at(-1)!;
    expect([escaped.hash, escaped.hashChanges, charts(escaped).length, escaped.modelMenu!.text]).toEqual(["#/insights", 0, 1, "Model: All models"]);
  });
});

test("in the Runs bar the Model menu holds its choice until a click outside applies it, and Escape drops it", async () => {
  const held: ListStep[] = [openModel, { inModel: "effort", tick: "high" }];
  const runs = (end: ListStep) => render(RUN_LIST, "ServedRunList", { runs: [{ id: "r1", created_by: agent("worker"), started_at: "2026-01-01T00:00:00Z" }] }, "#/runs", [...held, end]);
  const [[, , ticked, applied], escaped] = await Promise.all([runs({ clickOn: "[data-list-count]" }), runs({ key: "Escape" })]);
  expect([ticked!.hash, ticked!.hashChanges, ticked!.listCount]).toEqual(["#/runs", 0, "Showing 1 of 1 matching, 1 in all"]);
  expect([applied!.hash, applied!.hashChanges, applied!.modelMenu!.text]).toEqual(["#/runs?effort=high", 1, "Model: high"]);
  expect([escaped.at(-1)!.hash, escaped.at(-1)!.hashChanges, escaped.at(-1)!.modelMenu!.open]).toEqual(["#/runs", 0, "false"]);
});
