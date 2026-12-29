// The filters a reader narrows together share one button in the filter bar, which opens a popover with a wheel
// picker per filter: which filters pair on each page, which are wheels and which lists on the Issues page, the
// wheels as dependent filters, the choice held in an open menu and applied in one change of the address as it
// closes, the keyboard, and the wheels' looping past both ends.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ListStep, ListView } from "./list-filters-render.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const RENDER = path.join(import.meta.dir, "list-filters-render.ts");

/** The list the pairs are tried on, by its path from the web folder. */
const LIST = path.relative(WEB, path.join(import.meta.dir, "filter-pair-list.ts"));

type Row = Record<string, unknown>;
type Field = { key: string; label: string; chipOnly?: boolean; kind?: string; values: (row: Row) => string[] };
type Pair = readonly string[];

async function render(file: string, component: string, hash: string, steps: ListStep[] = [], rows: Row[] = ISSUES): Promise<ListView[]> {
  const proc = Bun.spawn(["bun", RENDER, file, component, JSON.stringify({ rows }), hash, JSON.stringify(steps)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`list-filters-render.ts exited ${code}: ${err}`);
  return JSON.parse(out) as ListView[];
}
const paired = (hash: string, steps: ListStep[] = [], rows: Row[] = ISSUES) => render(LIST, "PairedList", hash, steps, rows);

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
    { page: "Pull Requests", file: "views/pulls/PullRequestsView.tsx", pairs: "PULL_REQUEST_FILTER_WHEELS", fields: (m) => m["PULL_REQUEST_FILTERS"] as Field[], expected: [["failed_check", "linked_to"], ["intent"]], alone: ["author", "billing"] },
    { page: "Issues", file: "views/issues/IssueList.tsx", pairs: "ISSUE_FILTER_WHEELS", fields: (m) => m["ISSUE_FILTERS"] as Field[], expected: [["status", "priority"], ["milestone", "type"], ["author", "assignee"], ["intent"], ["sync"]], alone: ["label", "billing"] },
    { page: "Tasks", file: "views/tasks/TasksView.tsx", pairs: "TASK_FILTER_WHEELS", fields: (m) => (m["taskFilters"] as (rows: Row[]) => Field[])([]), expected: [["state", "remote_check"], ["kind", "delivery"], ["issue"], ["intent"]], alone: ["billing", "agent_runs"] },
    { page: "Runs & Gates", file: "views/runs/RunsView.tsx", pairs: "RUN_FILTER_WHEELS", fields: (m) => m["RUN_FILTERS"] as Field[], expected: [["role", "host"], ["outcome", "ended_as"], ["intent"]], alone: ["vendor", "family", "model", "effort", "billing"] },
  ];

  test.each(PAGES)("$page declares its pairs, and their single wheels, in one list of filters the bar offers, and no filter twice", async ({ file, pairs, fields, expected, alone }) => {
    const mod = (await import(path.join(WEB, file))) as Record<string, unknown>;
    const declared = (mod[pairs] as ReadonlyArray<Pair | { keys: Pair }>).map((each) => (Array.isArray(each) ? each : (each as { keys: Pair }).keys)) as readonly Pair[];
    expect(declared).toEqual(expected);
    const offered = fields(mod).filter((f) => !f.chipOnly).map((f) => f.key);
    const paired = declared.flat();
    expect(paired.filter((key) => !offered.includes(key))).toEqual([]);
    expect(new Set(paired).size).toBe(paired.length);
    expect(offered.filter((key) => !paired.includes(key))).toEqual(alone);
  });

  test("the Issues page chooses by wheel picker each field an issue holds one value of, and by a drop-down list label and billing", async () => {
    const steps = await render("views/issues/IssueList.tsx", "IssueList", "#/issues", ["status+priority", "milestone+type", "author+assignee", "intent", "sync"].flatMap((pair): ListStep[] => [{ pair, open: true }, { pair, close: "trigger" }]));
    const [loaded, ...acts] = steps;
    expect(Object.keys(loaded!.menus)).toEqual(["label", "billing"]);
    const opened = acts.flatMap((view) => Object.values(view.pairs).filter(({ dialog }) => dialog !== null));
    expect(opened.map(({ dialog, popover, wheels }) => [dialog, popover, wheels.map(({ label }) => label)])).toEqual([
      ["Filter by status and priority", "dialog", ["Status", "Priority"]],
      ["Filter by milestone and type", "dialog", ["Milestone", "Type"]],
      ["Filter by author and assignee", "dialog", ["Author", "Assignee"]],
      ["Filter by intent", "dialog", ["Intent"]],
      ["Filter by sync", "dialog", ["Sync"]],
    ]);
  });

  test("a pair with no icon of its own keeps its words on its button and draws no mark on the wheel of a filter that has none", async () => {
    const [loaded, opened] = await paired("#/issues", [{ pair: PAIR, open: true }]);
    expect(loaded!.pairs[PAIR]).toMatchObject({ name: null, tooltip: null, icon: "", trigger: expect.stringContaining(" · ") });
    const { items, marks } = wheel(opened!, "Label");
    expect(marks).toEqual(items.map(() => null));
    expect(items.length).toBeGreaterThan(1);
  });

  test("a pair is one button naming its two filters, in the place of the first, and the others keep their menus", async () => {
    const [loaded] = await paired("#/issues");
    expect(loaded!.pairs[PAIR]).toMatchObject({ trigger: "Type · Label", popover: "dialog", expanded: "false", dialog: null });
    expect(Object.keys(loaded!.menus)).toEqual(["status", "priority", "milestone", "author", "assignee", "intent", "billing", "sync"]);
  });
});

describe("a pair's wheel pickers are dependent filters", () => {
  let steps: ListView[];
  beforeAll(async () => {
    steps = await paired("#/issues", [...BUG_AND_ADAPTERS, { pair: PAIR, turn: "Label", to: "Any label" }, { pair: PAIR, turn: "Type", to: "Any type" }]);
  });

  test("the popover opens with a wheel picker per filter, any first, offering the values the page's other filters leave", () => {
    const opened = steps[1]!;
    expect(opened.pairs[PAIR]).toMatchObject({ expanded: "true", dialog: "Filter by type and label", buttons: [] });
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

describe("a pair's choice is held until its popover closes, and applied once", () => {
  const APPLIED = "#/issues?type=bug&label=area%2Fadapters";

  test("the popover has no button of its own, Done or any other", async () => {
    const opened = (await paired("#/issues", [{ pair: PAIR, open: true }])).at(-1)!;
    expect(opened.pairs[PAIR]!.buttons).toEqual([]);
  });

  test.each([
    ["a click outside", { pair: PAIR, close: "outside" }],
    ["Enter", { pair: PAIR, press: "Enter", on: "Label" }],
    ["the focus leaving it", { pair: PAIR, close: "focus" }],
    ["its own button", { pair: PAIR, close: "trigger" }],
    ["opening another menu", { list: "milestone", open: true }],
  ] as Array<[string, ListStep]>)("%s closes the popover and applies the choice, in one change of the address", async (_, close) => {
    const [turned, closed, later] = (await paired("#/issues", [...BUG_AND_ADAPTERS, close, { pair: PAIR, close: "outside" }])).slice(-3);
    expect([turned!.hash, turned!.hashChanges, titles(turned!), turned!.pairs[PAIR]!.trigger]).toEqual(["#/issues", 0, ["Alpha", "Bravo", "Charlie"], "Type · Label"]);
    expect([closed!.hash, closed!.hashChanges]).toEqual([APPLIED, 1]);
    expect(titles(closed!)).toEqual(["Alpha", "Bravo"]);
    expect(closed!.pairs[PAIR]).toMatchObject({ expanded: "false", dialog: null, trigger: "Type · Labelbug · area/adapters" });
    expect(closed!.chips).toEqual(["Type: bug|Remove filter Type: bug", "Label: area/adapters|Remove filter Label: area/adapters"]);
    expect([later!.hash, later!.hashChanges]).toEqual([APPLIED, 1]);
  });

  test("Escape drops the choice, and the popover opens again on what the address holds", async () => {
    const [escaped, reopened, closed] = (await paired("#/issues?type=feature", [...BUG_AND_ADAPTERS, { pair: PAIR, press: "Escape", on: "Type" }, { pair: PAIR, open: true }, { pair: PAIR, close: "outside" }])).slice(-3);
    for (const view of [escaped!, reopened!, closed!]) expect([view.hash, view.hashChanges, titles(view)]).toEqual(["#/issues?type=feature", 0, ["Charlie"]]);
    expect(escaped!.pairs[PAIR]).toMatchObject({ expanded: "false", dialog: null });
    expect(reopened!.pairs[PAIR]!.wheels.map((w) => w.selected)).toEqual([["feature"], ["Any label"]]);
  });

  test("closing without a turn, or with each wheel turned back, leaves the address alone", async () => {
    const steps = await paired("#/issues?type=feature", [{ pair: PAIR, open: true }, { pair: PAIR, close: "outside" }, { pair: PAIR, open: true }, { pair: PAIR, turn: "Type", to: "bug" }, { pair: PAIR, turn: "Type", to: "feature" }, { pair: PAIR, close: "outside" }]);
    for (const step of steps) expect([step.step, step.hash, step.hashChanges, titles(step)]).toEqual([step.step, "#/issues?type=feature", 0, ["Charlie"]]);
    expect(steps.at(-1)!.pairs[PAIR]!.dialog).toBeNull();
  });

  test("an address naming several values for one filter keeps them and their chips, its wheel resting on any until it is turned", async () => {
    const SEVERAL = "#/issues?label=area%2Fadapters&label=area%2Fdashboard&state=closed";
    const [loaded, opened, , closed] = await paired(SEVERAL, [{ pair: PAIR, open: true }, { pair: PAIR, turn: "Type", to: "feature" }, { pair: PAIR, close: "outside" }]);
    expect(loaded!.chips.map((chip) => chip.split("|")[0])).toEqual(["Label: area/adapters", "Label: area/dashboard"]);
    expect(loaded!.pairs[PAIR]!.trigger).toBe("Type · LabelAny type · 2 chosen");
    expect(wheel(opened!, "Label").selected).toEqual(["Any label"]);
    expect([closed!.hash, closed!.hashChanges]).toEqual(["#/issues?label=area%2Fadapters&label=area%2Fdashboard&state=closed&type=feature", 1]);
    expect(closed!.chips.map((chip) => chip.split("|")[0])).toEqual(["Type: feature", "Label: area/adapters", "Label: area/dashboard"]);
  });
});

describe("the Issues page's intent wheel", () => {
  const LONG = "An intent whose title is far longer than the one width every filter's menu is cut to, so that it ends in an ellipsis";
  const under = (id: string, intent: string | null, more: Row = {}) => issue(id, { intents: intent === null ? [] : [{ id: intent, title: intent === "long" ? LONG : `Intent ${intent}`, state: "open" }], ...more });
  const INTENDED = [under("1", "few"), under("2", "many"), under("3", "many"), under("4", null), under("5", null), under("6", null), under("7", "long"), under("8", "long"), under("9", "long"), under("10", "shut", { state: "closed" })];
  const opened = async (hash: string) => (await render("views/issues/IssueList.tsx", "IssueList", hash, [{ pair: "intent", open: true }], INTENDED)).at(-1)!.pairs["intent"]!.wheels[0]!;

  test("lists the intents with matching issues, most first, then No intent, each with its whole title on hover", async () => {
    const names = [LONG, "Intent many", "Intent few", "No intent"];
    expect(await opened("#/issues")).toMatchObject({ label: "Intent", items: ["Any intent", ...names], titles: [null, ...names], selected: ["Any intent"], focused: true });
  });

  test("keeps a chosen intent that no issue matches", async () => {
    expect(await opened("#/issues?intent=shut")).toMatchObject({ items: ["Any intent", LONG, "Intent many", "Intent few", "Intent shut", "No intent"], selected: ["Intent shut"] });
  });

  test("changes neither the address nor the rows while it is open, and applies its one value as it closes", async () => {
    const pair = "intent";
    const steps = await render("views/issues/IssueList.tsx", "IssueList", "#/issues", [{ pair, open: true }, { pair, turn: "Intent", to: "Intent many" }, { pair, press: "Enter", on: "Intent" }], INTENDED);
    expect(steps.map((view) => [view.hash, view.hashChanges, view.rows.length])).toEqual([["#/issues", 0, 9], ["#/issues", 0, 9], ["#/issues", 0, 9], ["#/issues?intent=many", 1, 2]]);
    expect(steps[2]!.pairs[pair]!.chosen).toBe("Intent: Intent many");
    expect(steps[3]!.pairs[pair]).toMatchObject({ name: "Filter by intent: Intent many", shown: [{ text: "Intent many", mark: null }] });
  });
});

describe("an address naming several values for a wheel of a list's head", () => {
  const SEVERAL = "#/issues?priority=high&priority=low";
  const pair = "status+priority";

  test("keeps them all in force, its button saying how many and naming them, until the wheel is turned", async () => {
    const rows = ["high", "low", "none"].map((priority) => issue(priority, { priority }));
    const steps: ListStep[] = [{ pair, open: true }, { pair, close: "outside" }, { pair, open: true }, { pair, turn: "Priority", to: "Low" }, { pair, close: "outside" }];
    const [loaded, opened, closed, , , turned] = await render("views/issues/IssueList.tsx", "IssueList", SEVERAL, steps, rows);
    expect(loaded!.pairs[pair]!.shown.map(({ text }) => text)).toEqual(["2 chosen"]);
    expect(loaded!.pairs[pair]!.name).toBe("Filter by status and priority. Priority: 2 chosen (High, Low)");
    expect(opened!.pairs[pair]!.chosen).toBe("Status: Any status · Priority: 2 chosen");
    for (const view of [loaded!, opened!, closed!]) expect([view.hash, view.hashChanges, view.rows.length]).toEqual([SEVERAL, 0, 2]);
    expect([turned!.hash, turned!.hashChanges, turned!.rows.length]).toEqual(["#/issues?priority=low", 1, 1]);
  });
});

describe("a drop-down list holds its ticks until it closes", () => {
  const LIST_MENU = "label";
  const issues = (hash: string, acts: Array<Omit<Extract<ListStep, { list: string }>, "list">>) => render("views/issues/IssueList.tsx", "IssueList", hash, acts.map((act) => ({ list: LIST_MENU, ...act }) as ListStep));
  const ticked = (view: ListView) => view.menus[LIST_MENU]!.items.filter(({ checked }) => checked === "true").map(({ name }) => name);
  const TWO = [{ open: true }, { tick: "area/adapters" }, { tick: "area/dashboard" }] as const;
  const SHUT = "#/issues?state=closed";
  const APPLIED = `${SHUT}&label=area%2Fadapters&label=area%2Fdashboard`;

  test.each([
    ["a click outside", { close: "outside" }],
    ["Enter", { press: "Enter" }],
    ["Tab", { press: "Tab" }],
    ["the focus leaving it", { close: "focus" }],
    ["its own button", { close: "trigger" }],
  ] as const)("%s applies several values in one change of the address", async (_, close) => {
    const steps = await issues(SHUT, [...TWO, close, { close: "outside" }]);
    for (const view of steps.slice(0, 4)) expect([view.hash, view.hashChanges, view.rows.length]).toEqual([SHUT, 0, 3]);
    expect([ticked(steps[3]!), steps[3]!.menus[LIST_MENU]!.name]).toEqual([["area/adapters", "area/dashboard"], "Filter by label"]);
    for (const view of steps.slice(4)) expect([view.hash, view.hashChanges, view.rows.length, view.menus[LIST_MENU]!.expanded]).toEqual([APPLIED, 1, 1, "false"]);
  });

  test("Escape drops the ticks, and a value ticked and unticked again changes nothing", async () => {
    const steps = await issues(SHUT, [...TWO, { press: "Escape" }, { open: true }, { tick: "area/docs" }, { tick: "area/docs" }, { close: "outside" }]);
    for (const view of steps) expect([view.hash, view.hashChanges, view.rows.length]).toEqual([SHUT, 0, 3]);
    expect([steps[4]!.menus[LIST_MENU]!.expanded, ticked(steps[5]!)]).toEqual(["false", []]);
  });

  test("Escape closes a list with no value, which leaves the focus on its button", async () => {
    const [, opened, escaped] = await render("views/issues/IssueList.tsx", "IssueList", "#/issues", [{ list: "billing", open: true }, { list: "billing", press: "Escape" }]);
    expect([opened!.menus["billing"]!.items, opened!.menus["billing"]!.expanded, escaped!.menus["billing"]!.expanded]).toEqual([[], "true", "false"]);
  });

  test("each value has its whole name on hover", async () => {
    const [loaded] = await issues("#/issues", []);
    for (const { name, title } of loaded!.menus[LIST_MENU]!.items) expect(title).toBe(name);
  });
});

describe("a click outside what the Issues list's head has open only closes it", () => {
  const ROW = "li[data-hover-highlight-row]";
  const SORT = "[data-sort-menu] > button";
  const issues = (steps: ListStep[]) => render("views/issues/IssueList.tsx", "IssueList", "#/issues", steps);
  const LIST_OPEN: ListStep[] = [{ list: "label", open: true }, { list: "label", tick: "area/adapters" }];
  const WHEEL_OPEN: ListStep[] = [{ pair: "milestone+type", open: true }, { pair: "milestone+type", turn: "Type", to: "bug" }];
  const TARGETS = [["a row", ROW], ["a row's link", `${ROW} [data-row-title] > a`], ["Sort", SORT], ["another filter", '[data-filter-pair="status+priority"] > button']] as const;

  test.each(TARGETS)("on %s: a list and a wheel apply their choice, once", async (_, clickOn) => {
    for (const [open, applied] of [[LIST_OPEN, "#/issues?label=area%2Fadapters"], [WHEEL_OPEN, "#/issues?type=bug"]] as const) {
      const [before, after] = (await issues([...open, { clickOn }])).slice(-2);
      expect([before!.hash, before!.opened.length]).toEqual(["#/issues", 1]);
      expect([after!.hash, after!.hashChanges, after!.opened, after!.clickPrevented]).toEqual([applied, 1, [], true]);
    }
  });

  test("Sort closes with no other effect, and the next click acts again", async () => {
    const [, opened, closed, next] = await issues([{ clickOn: SORT }, { clickOn: ROW }, { clickOn: ROW }]);
    expect([opened!.opened, opened!.hash]).toEqual([["Sort: newest first"], "#/issues"]);
    expect([closed!.opened, closed!.hash]).toEqual([[], "#/issues"]);
    expect(next!.hash).toBe("#/issues/Alpha");
  });

  test("Escape drops the choice, and the next click acts", async () => {
    for (const [open, escape] of [[LIST_OPEN, { list: "label", press: "Escape" }], [WHEEL_OPEN, { pair: "milestone+type", press: "Escape", on: "Type" }]] as const) {
      const [escaped, next] = (await issues([...open, escape, { clickOn: ROW }])).slice(-2);
      expect([escaped!.hash, escaped!.hashChanges, escaped!.opened]).toEqual(["#/issues", 0, []]);
      expect(next!.hash).toBe("#/issues/Alpha");
    }
  });

  test("a filter bar's popover still lets the click through", async () => {
    const closed = (await paired("#/issues", [...BUG_AND_ADAPTERS, { clickOn: "tbody tr" }])).at(-1)!;
    expect([closed.pairs[PAIR]!.dialog, closed.hashChanges, closed.clickPrevented]).toEqual([null, 1, false]);
  });
});

describe("a pair's wheel pickers by keyboard", () => {
  let steps: ListView[];
  beforeAll(async () => {
    steps = await paired("#/issues", [
      { pair: PAIR, open: true },
      { pair: PAIR, press: "ArrowDown", on: "Type" },
      { pair: PAIR, press: "ArrowDown", on: "Label" },
      { pair: PAIR, press: "End", on: "Type" },
      { pair: PAIR, press: "ArrowUp", on: "Type" },
      { pair: PAIR, press: "Home", on: "Label" },
      { pair: PAIR, press: "ArrowDown", on: "Type" },
      { pair: PAIR, press: "Enter", on: "Type" },
    ]);
  });

  test("the first wheel takes the focus when the popover opens, and each wheel is a Tab stop", () => {
    const opened = steps[1]!.pairs[PAIR]!;
    expect(opened.wheels.map((w) => [w.label, w.focused, w.tabIndex])).toEqual([["Type", true, "0"], ["Label", false, "0"]]);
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

  test("Enter closes the popover and applies the choice", () => {
    expect([steps[8]!.hash, steps[8]!.hashChanges, titles(steps[8]!)]).toEqual(["#/issues?type=bug", 1, ["Alpha", "Bravo"]]);
    expect(steps[8]!.pairs[PAIR]!.dialog).toBeNull();
  });
});

describe("a filter's wheel pickers loop past both ends", () => {
  const range = (name: string, count: number) => Array.from({ length: count }, (_, i) => `${name}${i + 1}`);
  /** Issues whose Type wheel has `types` options and whose Label wheel has `labels`, any included, each value occurring with every other. */
  const offering = (types: number, labels: number) => range("type", types - 1).map((type) => issue(type, { type, labels: range("label", labels - 1) }));
  const turned = async (types: number, labels: number, steps: ListStep[] = []) =>
    (await paired("#/issues", [{ pair: PAIR, rowHeight: 30 }, { pair: PAIR, open: true }, ...steps], offering(types, labels))).slice(2);
  const press = (key: string): ListStep => ({ pair: PAIR, press: key, on: "Type" });
  const scroll = (by: number, moving?: true): ListStep => ({ pair: PAIR, scroll: "Type", by, ...(moving && { moving }) });
  const CLOSE: ListStep = { pair: PAIR, close: "outside" };

  test("two options leave one row empty, and three fill the same three rows beside them", async () => {
    const [opened, down] = await turned(3, 2, [{ pair: PAIR, press: "ArrowDown", on: "Label" }]);
    expect(wheel(opened!, "Type").inWindow).toEqual(["type2", "Any type", "type1"]);
    expect(wheel(opened!, "Label").inWindow).toEqual(["", "Any label", "label1"]);
    expect(wheel(down!, "Label").inWindow).toEqual(["Any label", "label1", ""]);
  });

  test("nine options fill five rows, and three rows beside a wheel of four", async () => {
    const [five] = await turned(9, 5);
    expect(wheel(five!, "Type").inWindow).toEqual(["type7", "type8", "Any type", "type1", "type2"]);
    expect(wheel(five!, "Label").inWindow).toEqual(["label3", "label4", "Any label", "label1", "label2"]);
    const [three] = await turned(9, 4);
    expect(wheel(three!, "Type").inWindow).toEqual(["type8", "Any type", "type1"]);
  });

  test.each([3, 4, 5, 9])("whichever of %i options is chosen, every row holds an option and none twice", async (count) => {
    const steps = await turned(count, 9, Array.from({ length: count }, () => press("ArrowDown")));
    expect(steps.map((step) => wheel(step, "Type").selected[0])).toEqual(["Any type", ...range("type", count - 1), "Any type"]);
    for (const step of steps) {
      const { inWindow, selected } = wheel(step, "Type");
      expect(inWindow).not.toContain("");
      expect(new Set(inWindow).size).toBe(inWindow!.length);
      expect(inWindow![(inWindow!.length - 1) / 2]).toBe(selected[0]!);
    }
  });

  test("the window keeps the rows it opened with while the wheels narrow each other, and settles them anew when it opens again", async () => {
    const wide = range("type", 5).flatMap((type) => range("label", 5).map((label) => issue(`${type} ${label}`, { type, labels: [label] })));
    const rows = [...wide, issue("lone", { type: "alone", labels: ["label1"] })];
    const steps = (await paired("#/issues", [{ pair: PAIR, rowHeight: 30 }, { pair: PAIR, open: true }, { pair: PAIR, turn: "Type", to: "alone" }, { pair: PAIR, press: "ArrowDown", on: "Label" }, { pair: PAIR, press: "Home", on: "Type" }, { pair: PAIR, press: "Home", on: "Label" }, CLOSE], rows)).slice(2);
    const [opened, narrowed, down, ...widened] = steps;
    expect(steps.slice(0, 5).map((step) => wheel(step, "Label").inWindow!.length)).toEqual([5, 5, 5, 5, 5]);
    expect(wheel(opened!, "Label").inWindow).not.toContain("");
    expect(wheel(narrowed!, "Label").inWindow).toEqual(["", "", "Any label", "label1", ""]);
    expect(wheel(down!, "Label").inWindow).toEqual(["", "Any label", "label1", "", ""]);
    expect(wheel(widened[1]!, "Label").inWindow).not.toContain("");
    const reopened = (await paired("#/issues?type=alone", [{ pair: PAIR, rowHeight: 30 }, { pair: PAIR, open: true }], rows)).at(-1)!;
    expect(wheel(reopened, "Label").inWindow).toEqual(["", "Any label", "label1"]);
  });

  test("the arrow keys go on past each end, and Home and End go to the first and the last option", async () => {
    const steps = await turned(9, 9, ["ArrowUp", "ArrowDown", "ArrowDown", "End", "ArrowDown", "End", "Home"].map(press));
    expect(steps.map((step) => wheel(step, "Type").selected)).toEqual([["Any type"], ["type8"], ["Any type"], ["type1"], ["type8"], ["Any type"], ["type8"], ["Any type"]]);
  });

  test("a wheel of two options stops at its ends", async () => {
    const steps = await turned(2, 9, ["ArrowUp", "ArrowDown", "ArrowDown"].map(press));
    expect(steps.map((step) => wheel(step, "Type").selected)).toEqual([["Any type"], ["Any type"], ["type1"], ["type1"]]);
  });

  test("scrolling goes on past each end, at rest or in one long turn, and the choice is applied once as the popover closes", async () => {
    const steps = await turned(9, 9, [scroll(-1), scroll(2), scroll(-29, true), scroll(-29, true), scroll(-29, true), CLOSE]);
    expect(steps.slice(0, 6).map((step) => [wheel(step, "Type").selected, wheel(step, "Type").inWindow])).toEqual([
      [["Any type"], ["type7", "type8", "Any type", "type1", "type2"]],
      [["type8"], ["type6", "type7", "type8", "Any type", "type1"]],
      [["type1"], ["type8", "Any type", "type1", "type2", "type3"]],
      [["type8"], ["type6", "type7", "type8", "Any type", "type1"]],
      [["type6"], ["type4", "type5", "type6", "type7", "type8"]],
      [["type4"], ["type2", "type3", "type4", "type5", "type6"]],
    ]);
    for (const step of steps.slice(0, 6)) expect(step.hashChanges).toBe(0);
    expect([steps[6]!.hash, steps[6]!.hashChanges]).toEqual(["#/issues?type=type4", 1]);
  });

  test("the listbox counts each option once and names the one in the band", async () => {
    const steps = await turned(9, 9, [scroll(-1), press("ArrowDown"), scroll(20)]);
    for (const step of steps) {
      const { items, selected, active } = wheel(step, "Type");
      expect(items).toEqual(["Any type", ...range("type", 8)]);
      expect([active]).toEqual(selected);
    }
  });

  test("opening on a choice puts it in the band and tells no turn", async () => {
    const [opened, closed] = (await paired("#/issues?type=type8", [{ pair: PAIR, rowHeight: 30 }, { pair: PAIR, open: true }, scroll(0), CLOSE], offering(9, 9))).slice(3);
    expect(wheel(opened!, "Type").inWindow).toEqual(["type6", "type7", "type8", "Any type", "type1"]);
    expect([closed!.hash, closed!.hashChanges]).toEqual(["#/issues?type=type8", 0]);
  });
});

describe("a pair's popover stays inside the window", () => {
  const BUTTON = { left: 1000, width: 160 };
  const POPOVER = 384;

  test("it stands under its button's left edge when that fits, under the right edge when not, and inside the window when neither does", async () => {
    const { popoverLeft } = (await import(path.join(WEB, "ui", "popoverAlign.ts"))) as { popoverLeft: (button: { left: number; width: number }, popoverWidth: number, windowWidth: number) => number };
    const { POPOVER_EDGE } = (await import(path.join(WEB, "ui", "tourPlacement.ts"))) as { POPOVER_EDGE: number };
    expect(popoverLeft(BUTTON, POPOVER, 1440)).toBe(0);
    expect(popoverLeft(BUTTON, POPOVER, BUTTON.left + POPOVER + POPOVER_EDGE)).toBe(0);
    expect(popoverLeft(BUTTON, POPOVER, BUTTON.left + POPOVER + POPOVER_EDGE - 1)).toBe(BUTTON.width - POPOVER);
    expect(popoverLeft(BUTTON, POPOVER, 1280)).toBe(BUTTON.width - POPOVER);
    const narrow = popoverLeft({ left: 150, width: 160 }, POPOVER, 400);
    expect(150 + narrow).toBe(POPOVER_EDGE);
    expect(popoverLeft({ left: 0, width: 160 }, 0, 1280)).toBe(0);
  });

  test("the popover is placed as it opens and again when the window is resized", async () => {
    const at = (windowWidth: number) => ({ pair: PAIR, layout: { buttonLeft: BUTTON.left, buttonWidth: BUTTON.width, popoverWidth: POPOVER, windowWidth } });
    const steps = await paired("#/issues", [at(1280), { pair: PAIR, open: true }, at(1440), at(1280)]);
    expect(steps.slice(2).map((s) => s.pairs[PAIR]!.left)).toEqual([`${BUTTON.width - POPOVER}px`, "0px", `${BUTTON.width - POPOVER}px`]);
  });
});

describe("a long value in a pair's wheel picker", () => {
  const LONG = "area/a-label-far-longer-than-half-of-the-popover-is-wide";

  test("carries its whole name as its tooltip, and any carries none", async () => {
    const [, opened] = await paired("#/issues", [{ pair: PAIR, open: true }], [issue("Golf", { type: "bug", labels: [LONG] })]);
    const label = opened!.pairs[PAIR]!.wheels.find((w) => w.label === "Label")!;
    expect([label.items, label.titles]).toEqual([["Any label", LONG], [null, LONG]]);
  });

  test("is cut with an ellipsis on one line", () => {
    const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
    const rule = /\.tmb-filter-pair \.tmb-wheel-picker-item \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toContain("text-overflow: ellipsis");
    expect(rule).toContain("white-space: nowrap");
    expect(rule).toContain("overflow: hidden");
  });
});
