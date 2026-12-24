// The filters a reader narrows together share one button in the filter bar, which opens a popover with a wheel
// picker per filter: which filters pair on each page, the wheels as dependent filters, the one change of the
// address when the popover closes, Escape, and the keyboard.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { ListStep, ListView } from "./list-filters-render.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const RENDER = path.join(import.meta.dir, "list-filters-render.ts");

type Row = Record<string, unknown>;
type Field = { key: string; label: string; chipOnly?: boolean; kind?: string; values: (row: Row) => string[] };
type Pair = readonly [string, string];

async function issues(hash: string, steps: ListStep[] = []): Promise<ListView[]> {
  const proc = Bun.spawn(["bun", RENDER, "views/issues/IssueList.tsx", "IssueList", JSON.stringify({ rows: ISSUES }), hash, JSON.stringify(steps)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`list-filters-render.ts exited ${code}: ${err}`);
  return JSON.parse(out) as ListView[];
}

const issue = (id: string, more: Row): Row => ({ id, title: id, state: "open", author: "ann", priority: null, labels: [], assignees: [], milestone: null, opened_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", ...more });

const ISSUES = [
  issue("Alpha", { type: "bug", labels: ["area/adapters"] }),
  issue("Bravo", { type: "bug", labels: ["area/adapters"], author: "bob" }),
  issue("Charlie", { type: "feature", labels: ["area/dashboard"] }),
  issue("Delta", { type: "feature", labels: ["area/adapters"], state: "closed" }),
  issue("Echo", { type: "docs", labels: ["area/docs"], state: "closed" }),
  issue("Foxtrot", { type: "feature", labels: ["area/adapters", "area/dashboard"], state: "closed" }),
];

const PAIR = "type+label";
const titles = (view: ListView) => view.rows.map((row) => row.find((cell) => ISSUES.some((r) => r["id"] === cell)));
const wheel = (view: ListView, label: string) => view.pairs[PAIR]!.wheels.find((w) => w.label === label)!;
const BUG_AND_ADAPTERS: ListStep[] = [{ pair: PAIR, open: true }, { pair: PAIR, turn: "Type", to: "bug" }, { pair: PAIR, turn: "Label", to: "area/adapters" }];

describe("which filters pair on each page", () => {
  const PAGES: Array<{ page: string; file: string; pairs: string; fields: (mod: Record<string, unknown>) => readonly Field[]; expected: Pair[]; alone: string[] }> = [
    { page: "Issues", file: "views/issues/IssueList.tsx", pairs: "ISSUE_FILTER_PAIRS", fields: (m) => m["ISSUE_FILTERS"] as Field[], expected: [["type", "label"], ["author", "assignee"], ["status", "priority"], ["milestone", "intent"]], alone: [] },
    { page: "Pull Requests", file: "views/pulls/PullRequestsView.tsx", pairs: "PULL_REQUEST_FILTER_PAIRS", fields: (m) => m["PULL_REQUEST_FILTERS"] as Field[], expected: [["state", "failed_check"], ["linked_to", "intent"]], alone: ["author"] },
    { page: "Tasks", file: "views/tasks/TasksView.tsx", pairs: "TASK_FILTER_PAIRS", fields: (m) => (m["taskFilters"] as (rows: Row[]) => Field[])([]), expected: [["state", "remote_check"], ["feature", "issue"]], alone: ["kind", "intent", "agent_runs"] },
    { page: "Runs & Gates", file: "views/runs/RunsView.tsx", pairs: "RUN_FILTER_PAIRS", fields: (m) => m["RUN_FILTERS"] as Field[], expected: [["role", "host"]], alone: ["kind", "outcome", "ended_as", "vendor", "family", "model", "effort", "intent"] },
  ];

  test.each(PAGES)("$page declares its pairs in one list, each of two filters the bar offers, and no filter twice", async ({ file, pairs, fields, expected, alone }) => {
    const mod = (await import(path.join(WEB, file))) as Record<string, unknown>;
    const declared = mod[pairs] as readonly Pair[];
    expect(declared).toEqual(expected);
    const offered = fields(mod).filter((f) => !f.chipOnly).map((f) => f.key);
    const paired = declared.flat();
    expect(paired.filter((key) => !offered.includes(key))).toEqual([]);
    expect(new Set(paired).size).toBe(paired.length);
    expect(offered.filter((key) => !paired.includes(key))).toEqual(alone);
  });

  test("on Issues the bar holds Search and four buttons, each naming its two filters, and no single filter's menu", async () => {
    const [loaded] = await issues("#/issues");
    expect(Object.entries(loaded!.pairs).map(([pair, { trigger }]) => [pair, trigger])).toEqual([
      ["status+priority", "Status · Priority"],
      ["author+assignee", "Author · Assignee"],
      ["milestone+intent", "Milestone · Intent"],
      ["type+label", "Type · Label"],
    ]);
    expect(loaded!.menus).toEqual({});
    expect(Object.values(loaded!.pairs).map(({ popover, expanded, dialog }) => [popover, expanded, dialog])).toEqual(Array(4).fill(["dialog", "false", null]));
  });
});

describe("a pair's wheel pickers are dependent filters", () => {
  let steps: ListView[];
  beforeAll(async () => {
    steps = await issues("#/issues", [...BUG_AND_ADAPTERS, { pair: PAIR, turn: "Label", to: "Any label" }, { pair: PAIR, turn: "Type", to: "Any type" }]);
  });

  test("the popover opens with a wheel picker per filter, any first, offering the values the page's other filters leave", () => {
    const opened = steps[1]!;
    expect(opened.pairs[PAIR]).toMatchObject({ expanded: "true", dialog: "Filter by type and label", buttons: ["Done"] });
    expect(opened.pairs[PAIR]!.wheels.map((w) => [w.label, w.items, w.selected])).toEqual([
      ["Type", ["Any type", "bug", "feature"], ["Any type"]],
      ["Label", ["Any label", "area/adapters", "area/dashboard"], ["Any label"]],
    ]);
  });

  test("turning one wheel leaves the other only the values that occur with it, at once", () => {
    expect(wheel(steps[2]!, "Label").items).toEqual(["Any label", "area/adapters"]);
    expect(wheel(steps[2]!, "Type").items).toEqual(["Any type", "bug", "feature"]);
    expect(wheel(steps[3]!, "Type").items).toEqual(["Any type", "bug"]);
  });

  test("turning a wheel back to any gives the other its values back", () => {
    expect(wheel(steps[4]!, "Type").items).toEqual(["Any type", "bug", "feature"]);
    expect(wheel(steps[5]!, "Label").items).toEqual(["Any label", "area/adapters", "area/dashboard"]);
  });

  test("the address and the list stay as they were while the wheels turn", () => {
    for (const turned of steps) expect([turned.step, turned.hash, turned.hashChanges, titles(turned)]).toEqual([turned.step, "#/issues", 0, ["Alpha", "Bravo", "Charlie"]]);
  });

  test("the values that occur with a choice are counted over the rows the other filters leave", async () => {
    const facets = (await import(path.join(WEB, "shared", "filters", "facets.ts"))) as { occurringOptions(rows: Row[], fields: readonly Field[], choice: Record<string, string[]>, field: Field): Array<{ value: string; count: number }> };
    const { ISSUE_FILTERS, ISSUE_TABS } = (await import(path.join(WEB, "views", "issues", "IssueList.tsx"))) as { ISSUE_FILTERS: Field[]; ISSUE_TABS: Field };
    const narrowing = [ISSUE_TABS, ...ISSUE_FILTERS];
    const label = ISSUE_FILTERS.find((f) => f.key === "label")!;
    const offered = (choice: Record<string, string[]>) => facets.occurringOptions(ISSUES, narrowing, choice, label).map((o) => [o.value, o.count]);
    expect(offered({ state: ["open"], type: ["bug"] })).toEqual([["area/adapters", 2]]);
    expect(offered({ state: ["closed"] })).toEqual([["area/adapters", 2], ["area/dashboard", 1], ["area/docs", 1]]);
    expect(offered({ state: ["open"], type: ["bug"], author: ["bob"] })).toEqual([["area/adapters", 1]]);
    expect(offered({ state: ["open"], type: ["bug"], label: ["area/dashboard"] })).toEqual([["area/adapters", 2], ["area/dashboard", 0]]);
  });
});

describe("a pair's choice is applied once, when its popover closes", () => {
  const APPLIED = "#/issues?type=bug&label=area%2Fadapters";

  test.each([
    ["Done", { pair: PAIR, close: "done" }],
    ["a click outside", { pair: PAIR, close: "outside" }],
    ["Enter", { pair: PAIR, press: "Enter", on: "Label" }],
    ["its own button", { pair: PAIR, close: "trigger" }],
  ] as Array<[string, ListStep]>)("%s applies both wheels in one change of the address, and the list follows", async (_, close) => {
    const closed = (await issues("#/issues", [...BUG_AND_ADAPTERS, close])).at(-1)!;
    expect([closed.hash, closed.hashChanges]).toEqual([APPLIED, 1]);
    expect(titles(closed)).toEqual(["Alpha", "Bravo"]);
    expect(closed.pairs[PAIR]).toMatchObject({ expanded: "false", dialog: null, trigger: "Type · Labelbug · area/adapters" });
    expect(closed.chips).toEqual(["Type: bug|Remove filter Type: bug", "Label: area/adapters|Remove filter Label: area/adapters"]);
  });

  test("Escape closes the popover and changes nothing, and it opens again on what the address holds", async () => {
    const [, , , , escaped, reopened] = await issues("#/issues?type=feature", [...BUG_AND_ADAPTERS, { pair: PAIR, press: "Escape", on: "Type" }, { pair: PAIR, open: true }]);
    expect([escaped!.hash, escaped!.hashChanges, titles(escaped!)]).toEqual(["#/issues?type=feature", 0, ["Charlie"]]);
    expect(escaped!.pairs[PAIR]).toMatchObject({ expanded: "false", dialog: null, trigger: "Type · Labelfeature · Any label" });
    expect(reopened!.pairs[PAIR]!.wheels.map((w) => w.selected)).toEqual([["feature"], ["Any label"]]);
  });

  test("closing without a turn leaves the address alone", async () => {
    const closed = (await issues("#/issues", [{ pair: PAIR, open: true }, { pair: PAIR, close: "done" }])).at(-1)!;
    expect([closed.hash, closed.hashChanges]).toEqual(["#/issues", 0]);
  });

  test("an address naming several values for one filter keeps them and their chips, its wheel resting on any until it is turned", async () => {
    const SEVERAL = "#/issues?label=area%2Fadapters&label=area%2Fdashboard&state=closed";
    const [loaded, opened, , closed] = await issues(SEVERAL, [{ pair: PAIR, open: true }, { pair: PAIR, turn: "Type", to: "feature" }, { pair: PAIR, close: "done" }]);
    expect(loaded!.chips.map((chip) => chip.split("|")[0])).toEqual(["Label: area/adapters", "Label: area/dashboard"]);
    expect(loaded!.pairs[PAIR]!.trigger).toBe("Type · LabelAny type · 2 chosen");
    expect(wheel(opened!, "Label").selected).toEqual(["Any label"]);
    expect([closed!.hash, closed!.hashChanges]).toEqual(["#/issues?label=area%2Fadapters&label=area%2Fdashboard&state=closed&type=feature", 1]);
    expect(closed!.chips.map((chip) => chip.split("|")[0])).toEqual(["Type: feature", "Label: area/adapters", "Label: area/dashboard"]);
  });
});

describe("a pair's wheel pickers by keyboard", () => {
  let steps: ListView[];
  beforeAll(async () => {
    steps = await issues("#/issues", [
      { pair: PAIR, open: true },
      { pair: PAIR, press: "ArrowDown", on: "Type" },
      { pair: PAIR, press: "ArrowDown", on: "Label" },
      { pair: PAIR, press: "End", on: "Type" },
      { pair: PAIR, press: "ArrowUp", on: "Type" },
      { pair: PAIR, press: "Home", on: "Label" },
      { pair: PAIR, press: "ArrowDown", on: "Type" },
      { pair: PAIR, press: "Enter", on: "Done" },
    ]);
  });

  test("the first wheel takes the focus when the popover opens, and each wheel and Done is a Tab stop", () => {
    const opened = steps[1]!.pairs[PAIR]!;
    expect(opened.wheels.map((w) => [w.label, w.focused, w.tabIndex])).toEqual([["Type", true, "0"], ["Label", false, "0"]]);
    expect(opened.buttons).toEqual(["Done"]);
  });

  test("the arrow keys, Home and End turn a wheel, and the other narrows with it", () => {
    expect(steps.slice(2, 8).map((s) => [wheel(s, "Type").selected, wheel(s, "Label").selected, wheel(s, "Label").items.length])).toEqual([
      [["bug"], ["Any label"], 2],
      [["bug"], ["area/adapters"], 2],
      [["bug"], ["area/adapters"], 2],
      [["Any type"], ["area/adapters"], 3],
      [["Any type"], ["Any label"], 3],
      [["bug"], ["Any label"], 2],
    ]);
  });

  test("the chosen value is one option marked selected, and said in words beside a mark", () => {
    expect(steps[1]!.pairs[PAIR]).toMatchObject({ chosen: "Type: Any type · Label: Any label", chosenMarked: true });
    expect(steps[3]!.pairs[PAIR]).toMatchObject({ chosen: "Type: bug · Label: area/adapters", chosenMarked: true });
  });

  test("Enter on Done applies the choice", () => {
    expect([steps[8]!.hash, steps[8]!.hashChanges, titles(steps[8]!)]).toEqual(["#/issues?type=bug", 1, ["Alpha", "Bravo"]]);
    expect(steps[8]!.pairs[PAIR]!.dialog).toBeNull();
  });
});
