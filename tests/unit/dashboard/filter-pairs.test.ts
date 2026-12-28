// The filters a reader narrows together share one button in the filter bar, which opens a popover with a wheel
// picker per filter: which filters pair on each page, the wheels as dependent filters, the one change of the
// address once the wheels rest or as the popover closes before that, and the keyboard.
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
type Pair = readonly [string, string];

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
    { page: "Pull Requests", file: "views/pulls/PullRequestsView.tsx", pairs: "PULL_REQUEST_FILTER_PAIRS", fields: (m) => m["PULL_REQUEST_FILTERS"] as Field[], expected: [["state", "failed_check"], ["linked_to", "intent"]], alone: ["author", "billing"] },
    { page: "Issues", file: "views/issues/IssueList.tsx", pairs: "ISSUE_FILTER_PAIRS", fields: (m) => m["ISSUE_FILTERS"] as Field[], expected: [["status", "priority"], ["type", "label"], ["author", "assignee"]], alone: ["milestone", "intent", "billing", "sync"] },
    { page: "Tasks", file: "views/tasks/TasksView.tsx", pairs: "TASK_FILTER_PAIRS", fields: (m) => (m["taskFilters"] as (rows: Row[]) => Field[])([]), expected: [["state", "remote_check"]], alone: ["kind", "delivery", "issue", "intent", "billing", "agent_runs"] },
    { page: "Runs & Gates", file: "views/runs/RunsView.tsx", pairs: "RUN_FILTER_PAIRS", fields: (m) => m["RUN_FILTERS"] as Field[], expected: [["role", "host"]], alone: ["kind", "outcome", "ended_as", "vendor", "family", "model", "effort", "billing", "intent"] },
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

  test("the Issues page's pairs are icon buttons that open the same two wheels, and its other filters keep a menu of their own", async () => {
    const ISSUE_PAIR = "type+label";
    const steps = await render("views/issues/IssueList.tsx", "IssueList", "#/issues", [{ pair: ISSUE_PAIR, open: true }, { pair: ISSUE_PAIR, turn: "Type", to: "bug" }, { pair: ISSUE_PAIR, turn: "Label", to: "area/adapters" }, { pair: ISSUE_PAIR, rest: true }, { pair: ISSUE_PAIR, press: "Escape", on: "Type" }]);
    const [loaded, opened, turned, , rested, closed] = steps;
    expect(Object.keys(loaded!.pairs)).toEqual(["status+priority", "type+label", "author+assignee"]);
    expect(Object.keys(loaded!.menus)).toEqual(["milestone", "intent", "billing", "sync"]);
    expect(opened!.pairs[ISSUE_PAIR]).toMatchObject({ popover: "dialog", expanded: "true", dialog: "Filter by type and label" });
    expect(opened!.pairs[ISSUE_PAIR]!.wheels.map((w) => [w.label, w.items, w.focused])).toEqual([["Type", ["Any type", "bug", "feature"], true], ["Label", ["Any label", "area/adapters", "area/dashboard"], false]]);
    expect([wheel(turned!, "Label").items, turned!.hash]).toEqual([["Any label", "area/adapters"], "#/issues"]);
    expect([rested!.hash, rested!.hashChanges, rested!.pairs[ISSUE_PAIR]!.expanded]).toEqual(["#/issues?type=bug&label=area%2Fadapters", 1, "true"]);
    expect([closed!.pairs[ISSUE_PAIR]!.dialog, closed!.hashChanges, titles(closed!)]).toEqual([null, 1, ["Alpha", "Bravo"]]);
  });

  test("another page's pair keeps its words on its button and draws no mark on its wheels", async () => {
    const pull = (state: string): Row => ({ id: state, repo: "o/r", number: 1, title: state, state, labels: [], opened_at: "2026-01-01T00:00:00Z" });
    const [loaded, opened] = await render("views/pulls/PullRequestsView.tsx", "PullRequestList", "#/pulls", [{ pair: "state+failed_check", open: true }], [pull("open"), pull("merged")]);
    expect(loaded!.pairs["state+failed_check"]).toMatchObject({ name: null, tooltip: null, icons: "", trigger: expect.stringContaining(" · ") });
    expect(opened!.pairs["state+failed_check"]!.wheels.flatMap((w) => w.marks).filter((mark) => mark !== null)).toEqual([]);
  });

  test("a pair is one button naming its two filters, in the place of the first, and the others keep their menus", async () => {
    const [loaded] = await paired("#/issues");
    expect(loaded!.pairs[PAIR]).toMatchObject({ trigger: "Type · Label", popover: "dialog", expanded: "false", dialog: null });
    expect(Object.keys(loaded!.menus)).toEqual(["status", "priority", "milestone", "assignee", "author", "intent", "billing", "sync"]);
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

describe("a pair's choice is applied once, when its wheel pickers rest or its popover closes", () => {
  const APPLIED = "#/issues?type=bug&label=area%2Fadapters";
  const REST: ListStep = { pair: PAIR, rest: true };

  test("the wheel pickers count as rested 250 ms after their last turn", async () => {
    const { SETTLE_MS } = (await import(path.join(WEB, "ui", "MonthYearWheelPicker.tsx"))) as { SETTLE_MS: number };
    expect(SETTLE_MS).toBe(250);
  });

  test("the popover has no button of its own, Done or any other", async () => {
    const opened = (await paired("#/issues", [{ pair: PAIR, open: true }])).at(-1)!;
    expect(opened.pairs[PAIR]!.buttons).toEqual([]);
  });

  test("once the wheels rest, both are applied in one change of the address, the list follows and the popover stays open", async () => {
    const [, , , turned, rested, restedAgain] = await paired("#/issues", [...BUG_AND_ADAPTERS, REST, REST]);
    expect([turned!.hash, turned!.hashChanges, titles(turned!)]).toEqual(["#/issues", 0, ["Alpha", "Bravo", "Charlie"]]);
    expect([rested!.hash, rested!.hashChanges, titles(rested!)]).toEqual([APPLIED, 1, ["Alpha", "Bravo"]]);
    expect(rested!.pairs[PAIR]).toMatchObject({ expanded: "true", dialog: "Filter by type and label", chosen: "Type: bug · Label: area/adapters", trigger: "Type · Labelbug · area/adapters" });
    expect(rested!.pairs[PAIR]!.wheels.map((w) => w.selected)).toEqual([["bug"], ["area/adapters"]]);
    expect([restedAgain!.hash, restedAgain!.hashChanges]).toEqual([APPLIED, 1]);
  });

  test("a turn after a rest is applied by the next rest, as one more change", async () => {
    const steps = await paired("#/issues", [...BUG_AND_ADAPTERS, REST, { pair: PAIR, turn: "Label", to: "Any label" }, REST]);
    const [turned, rested] = steps.slice(-2);
    expect([turned!.hash, turned!.hashChanges]).toEqual([APPLIED, 1]);
    expect([rested!.hash, rested!.hashChanges, titles(rested!)]).toEqual(["#/issues?type=bug", 2, ["Alpha", "Bravo"]]);
    expect(rested!.pairs[PAIR]!.dialog).toBe("Filter by type and label");
  });

  test("a rest with nothing changed writes nothing", async () => {
    const steps = await paired("#/issues?type=feature", [{ pair: PAIR, open: true }, REST, { pair: PAIR, turn: "Type", to: "bug" }, { pair: PAIR, turn: "Type", to: "feature" }, REST]);
    for (const step of steps) expect([step.step, step.hash, step.hashChanges, titles(step)]).toEqual([step.step, "#/issues?type=feature", 0, ["Charlie"]]);
    expect(steps.at(-1)!.pairs[PAIR]!.dialog).toBe("Filter by type and label");
  });

  test.each([
    ["a click outside", { pair: PAIR, close: "outside" }],
    ["Enter", { pair: PAIR, press: "Enter", on: "Label" }],
    ["Escape", { pair: PAIR, press: "Escape", on: "Type" }],
    ["its own button", { pair: PAIR, close: "trigger" }],
  ] as Array<[string, ListStep]>)("%s closes the popover and applies a choice still pending, in one change of the address", async (_, close) => {
    const [closed, later] = (await paired("#/issues", [...BUG_AND_ADAPTERS, close, REST])).slice(-2);
    expect([closed!.hash, closed!.hashChanges]).toEqual([APPLIED, 1]);
    expect(titles(closed!)).toEqual(["Alpha", "Bravo"]);
    expect(closed!.pairs[PAIR]).toMatchObject({ expanded: "false", dialog: null, trigger: "Type · Labelbug · area/adapters" });
    expect(closed!.chips).toEqual(["Type: bug|Remove filter Type: bug", "Label: area/adapters|Remove filter Label: area/adapters"]);
    expect([later!.hash, later!.hashChanges]).toEqual([APPLIED, 1]);
  });

  test("Escape after a rest closes the popover and keeps the choice applied, and it opens again on what the address holds", async () => {
    const [escaped, reopened] = (await paired("#/issues?type=feature", [...BUG_AND_ADAPTERS, REST, { pair: PAIR, press: "Escape", on: "Type" }, { pair: PAIR, open: true }])).slice(-2);
    expect([escaped!.hash, escaped!.hashChanges, titles(escaped!)]).toEqual(["#/issues?type=bug&label=area%2Fadapters", 1, ["Alpha", "Bravo"]]);
    expect(escaped!.pairs[PAIR]).toMatchObject({ expanded: "false", dialog: null });
    expect(reopened!.pairs[PAIR]!.wheels.map((w) => w.selected)).toEqual([["bug"], ["area/adapters"]]);
  });

  test("closing without a turn leaves the address alone", async () => {
    const closed = (await paired("#/issues", [{ pair: PAIR, open: true }, { pair: PAIR, close: "outside" }])).at(-1)!;
    expect([closed.hash, closed.hashChanges]).toEqual(["#/issues", 0]);
    expect(closed.pairs[PAIR]!.dialog).toBeNull();
  });

  test("an address naming several values for one filter keeps them and their chips, its wheel resting on any until it is turned", async () => {
    const SEVERAL = "#/issues?label=area%2Fadapters&label=area%2Fdashboard&state=closed";
    const [loaded, opened, , rested] = await paired(SEVERAL, [{ pair: PAIR, open: true }, { pair: PAIR, turn: "Type", to: "feature" }, REST]);
    expect(loaded!.chips.map((chip) => chip.split("|")[0])).toEqual(["Label: area/adapters", "Label: area/dashboard"]);
    expect(loaded!.pairs[PAIR]!.trigger).toBe("Type · LabelAny type · 2 chosen");
    expect(wheel(opened!, "Label").selected).toEqual(["Any label"]);
    expect([rested!.hash, rested!.hashChanges]).toEqual(["#/issues?label=area%2Fadapters&label=area%2Fdashboard&state=closed&type=feature", 1]);
    expect(rested!.chips.map((chip) => chip.split("|")[0])).toEqual(["Type: feature", "Label: area/adapters", "Label: area/dashboard"]);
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
