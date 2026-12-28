// The Issues page's filter bar and the shared pieces it is built from: the Open, Active and Closed tabs
// with their counts, an issue's sub-issues beside its title, each categorical field filters alone and combined, a menu counts rows under the other filters, a chosen value is marked by a check,
// aria-checked and a named chip, the sort is set from the column headers only, and the filters and
// sort live in the address so a reload or a copied link restores them.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { ISSUE_STATUS_CATEGORIES, ISSUE_STATUSES, STARTED } from "./engine-values.ts";
import type { IssueListView } from "./issue-filters-render.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const RENDER = path.join(import.meta.dir, "issue-filters-render.ts");

type Row = Record<string, unknown>;
type Field = { key: string; label: string; multi?: boolean; noneLabel?: string; defaults?: readonly string[]; order?: readonly string[]; values: (row: Row) => string[] };
type Facets = {
  applyFilters(rows: Row[], fields: readonly Field[], choice: Record<string, string[]>, except?: string): Row[];
  facetOptions(rows: Row[], fields: readonly Field[], choice: Record<string, string[]>, field: Field): Array<{ value: string; name: string; count: number }>;
  chosenValues(params: URLSearchParams, field: Field): string[];
  paramValues(field: Field, values: string[]): string[];
  chosenTab(params: URLSearchParams, tabs: Field): string;
  tabCounts(rows: Row[], fields: readonly Field[], choice: Record<string, string[]>, tabs: Field): Array<{ value: string; name: string; count: number }>;
  NO_VALUE: string;
  ANY_VALUE: string;
};
type Hash = {
  queryHref(changes: Record<string, string[] | string | null>, path?: string): string;
  readSort(params: URLSearchParams, fallback: { key: string; desc: boolean }): { key: string; desc: boolean };
  sortChanges(sort: { key: string; desc: boolean } | null, fallback: { key: string; desc: boolean }): Record<string, string | null>;
};

const ROWS: Row[] = [
  { id: "a", author: "human", title: "Alpha", state: "open", status: "in_progress", status_category: "started", type: "bug", priority: "high", labels: ["ui", "dashboard"], assignees: ["zax"], milestone: "M1", opened_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-05T00:00:00Z", sub_issue_count: 7, sub_issues_closed: 3 },
  { id: "b", author: "octocat", title: "Bravo", state: "open", type: "feature", priority: "low", labels: ["ui"], assignees: [], milestone: null, opened_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-03T00:00:00Z", sub_issue_count: 0, sub_issues_closed: 0 },
  { id: "c", author: "octocat", title: "Charlie", state: "closed", status: "not_planned", status_category: "not_planned", type: "bug", priority: null, labels: [], assignees: ["kim"], milestone: "M1", opened_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-04T00:00:00Z" },
  { id: "d", author: "planner", title: "Delta", state: "open", type: null, priority: "high", labels: ["dashboard"], assignees: ["zax", "kim"], milestone: "M2", opened_at: "2026-01-04T00:00:00Z", updated_at: "2026-01-06T00:00:00Z" },
];

let facets: Facets;
let hash: Hash;
let fields: readonly Field[];
let tabs: Field;
let narrowing: readonly Field[];

beforeAll(async () => {
  facets = (await import(path.join(WEB, "shared", "filters", "facets.ts"))) as Facets;
  hash = (await import(path.join(WEB, "shared", "filters", "hashQuery.ts"))) as Hash;
  const list = (await import(path.join(WEB, "views", "issues", "IssueList.tsx"))) as { ISSUE_FILTERS: readonly Field[]; ISSUE_TABS: Field };
  fields = list.ISSUE_FILTERS;
  tabs = list.ISSUE_TABS;
  narrowing = [tabs, ...fields];
});

const field = (key: string) => narrowing.find((f) => f.key === key)!;
const ids = (choice: Record<string, string[]>) => facets.applyFilters(ROWS, narrowing, choice).map((r) => r.id);

describe("the Issues page's filters", () => {
  test("the Issues page offers status, author, milestone, intent, billing, type, label, assignee, priority and sync filters, status straight after the state's tabs, and no State filter", () => {
    expect(narrowing.slice(0, 2).map((f) => f.key)).toEqual(["state", "status"]);
    expect(fields.map((f) => f.key)).toEqual(["status", "author", "milestone", "intent", "billing", "type", "label", "assignee", "priority", "sync"]);
    expect(fields.filter((f) => f.multi).map((f) => f.key)).toEqual(["intent", "billing", "label", "assignee"]);
  });

  test("the Status filter has no default, says No status for an issue without one and words statuses with spaces", () => {
    const status = field("status");
    expect(status.defaults).toBeUndefined();
    expect(status.noneLabel).toBe("No status");
    const rows: Row[] = [
      { id: "p", state: "open", status: "in_progress" },
      { id: "q", state: "closed", status: "not_planned" },
      { id: "r", state: "open", status: null },
    ];
    expect(facets.facetOptions(rows, fields, {}, status).map((o) => o.name)).toEqual(["In progress", "Not planned", "No status"]);
    expect(facets.applyFilters(rows, fields, { status: ["in_progress"] }).map((r) => r.id)).toEqual(["p"]);
    expect(facets.applyFilters(rows, fields, { status: [facets.NO_VALUE] }).map((r) => r.id)).toEqual(["r"]);
  });

  test("the Status filter lists the statuses in the engine's order", async () => {
    expect(field("status").order).toEqual([...ISSUE_STATUSES]);
  });

  test("the Sync filter offers Local, Synced, Pending and Conflict, in no pair, and narrows the list and its counts by them, a change that waits in place of Synced", async () => {
    const { ISSUE_FILTER_PAIRS } = (await import(path.join(WEB, "views", "issues", "IssueList.tsx"))) as { ISSUE_FILTER_PAIRS: readonly (readonly string[])[] };
    expect(ISSUE_FILTER_PAIRS.flat()).not.toContain("sync");
    const rows: Row[] = [
      { id: "l", state: "open", remote_url: null },
      { id: "e", state: "open", remote_url: "" },
      { id: "s", state: "open", remote_url: "https://github.com/o/shop/issues/9" },
      { id: "t", state: "closed", remote_url: "https://github.com/o/shop/issues/7" },
      { id: "p", state: "open", remote_url: "https://github.com/o/shop/issues/5", pending_change: "waiting" },
      { id: "c", state: "open", remote_url: "https://github.com/o/shop/issues/6", pending_change: "conflict" },
    ];
    const sync = field("sync");
    const options = (choice: Record<string, string[]>) => facets.facetOptions(rows, narrowing, choice, sync).map((o) => [o.value, o.name, o.count]);
    expect(options({})).toEqual([["local", "Local", 2], ["synced", "Synced", 2], ["pending", "Pending", 1], ["conflict", "Conflict", 1]]);
    expect(options({ state: ["open"], sync: ["synced"] })).toEqual([["local", "Local", 2], ["synced", "Synced", 1], ["pending", "Pending", 1], ["conflict", "Conflict", 1]]);
    const under = (choice: Record<string, string[]>) => facets.applyFilters(rows, narrowing, choice).map((r) => r.id);
    expect(under({ sync: ["local"] })).toEqual(["l", "e"]);
    expect(under({ sync: ["synced"] })).toEqual(["s", "t"]);
    expect(under({ sync: ["pending"] })).toEqual(["p"]);
    expect(under({ sync: ["conflict"] })).toEqual(["c"]);
    expect(facets.tabCounts(rows, narrowing, { state: ["open"], sync: ["synced"] }, tabs).map((t) => [t.name, t.count])).toEqual([["Open", 1], ["Active", 0], ["Closed", 1]]);
    expect(facets.tabCounts(rows, narrowing, { state: ["open"], sync: ["local"] }, tabs).map((t) => [t.name, t.count])).toEqual([["Open", 2], ["Active", 0], ["Closed", 0]]);
  });

  test("the Author filter names the user User, and an address that holds the stored value still filters", () => {
    expect(facets.facetOptions(ROWS, fields, {}, field("author")).map((o) => [o.value, o.name])).toContainEqual(["human", "User"]);
    const chosen = facets.chosenValues(new URLSearchParams("author=human"), field("author"));
    expect(chosen).toEqual(["human"]);
    expect(ids({ author: chosen })).toEqual(["a"]);
  });

  test("the Billing filter keeps an issue under each billing its agent runs had, any of those chosen, and one with no run only while nothing is chosen", () => {
    const rows: Row[] = [
      { id: "both", state: "open", billings: ["OpenRouter API", "Subscription"] },
      { id: "local", state: "open", billings: ["Local"] },
      { id: "none", state: "open", billings: [] },
    ];
    const under = (choice: Record<string, string[]>) => facets.applyFilters(rows, narrowing, choice).map((r) => r.id);
    expect(facets.facetOptions(rows, narrowing, {}, field("billing")).map((o) => [o.name, o.count])).toEqual([["Local", 1], ["OpenRouter API", 1], ["Subscription", 1]]);
    expect(["Subscription", "OpenRouter API", "Local", "Not recorded", facets.NO_VALUE].map((billing) => under({ billing: [billing] }))).toEqual([["both"], ["both"], ["local"], [], []]);
    expect(under({ billing: ["Subscription", "Local"] })).toEqual(["both", "local"]);
    expect(under({})).toEqual(["both", "local", "none"]);
  });

  test("each field filters alone", () => {
    expect(ids({ status: ["in_progress"] })).toEqual(["a"]);
    expect(ids({ state: ["closed"] })).toEqual(["c"]);
    expect(ids({ author: ["octocat"] })).toEqual(["b", "c"]);
    expect(ids({ type: ["bug"] })).toEqual(["a", "c"]);
    expect(ids({ label: ["ui"] })).toEqual(["a", "b"]);
    expect(ids({ milestone: ["M1"] })).toEqual(["a", "c"]);
    expect(ids({ assignee: ["kim"] })).toEqual(["c", "d"]);
    expect(ids({ priority: ["high"] })).toEqual(["a", "d"]);
  });

  test("fields combine, and a row must hold every label or assignee chosen", () => {
    expect(ids({ state: ["open"], type: ["bug"], priority: ["high"] })).toEqual(["a"]);
    expect(ids({ label: ["ui", "dashboard"] })).toEqual(["a"]);
    expect(ids({ assignee: ["zax", "kim"] })).toEqual(["d"]);
    expect(ids({ type: ["bug", "feature"] })).toEqual(["a", "b", "c"]);
    expect(ids({ state: ["closed"], priority: ["low"] })).toEqual([]);
    expect(ids({ author: ["octocat"], assignee: ["kim"], milestone: ["M1"] })).toEqual(["c"]);
  });

  test("the no-value choice keeps the rows that hold none", () => {
    expect(ids({ milestone: [facets.NO_VALUE] })).toEqual(["b"]);
    expect(ids({ label: [facets.NO_VALUE] })).toEqual(["c"]);
    expect(ids({ type: [facets.NO_VALUE] })).toEqual(["d"]);
    expect(ids({ assignee: [facets.NO_VALUE] })).toEqual(["b"]);
  });

  test("a menu's counts count rows under the other filters, not its own", () => {
    const choice = { state: ["open"], type: ["bug"] };
    expect(facets.facetOptions(ROWS, narrowing, choice, field("type"))).toEqual([
      { value: "bug", name: "bug", count: 1 },
      { value: "feature", name: "feature", count: 1 },
      { value: facets.NO_VALUE, name: "No type", count: 1 },
    ]);
    expect(facets.tabCounts(ROWS, narrowing, choice, tabs)).toEqual([
      { value: "open", name: "Open", count: 1 },
      { value: "active", name: "Active", count: 1 },
      { value: "closed", name: "Closed", count: 1 },
    ]);
    expect(facets.facetOptions(ROWS, narrowing, { state: ["open"] }, field("assignee")).map((o) => [o.name, o.count])).toEqual([
      ["zax", 2],
      ["kim", 1],
      ["No one", 1],
    ]);
    expect(facets.facetOptions(ROWS, narrowing, {}, field("priority")).map((o) => [o.name, o.count])).toEqual([
      ["High", 2],
      ["Low", 1],
      ["No priority", 1],
    ]);
  });

  test("open is the state chosen until the address names one; choosing every state is written as any", () => {
    expect(facets.chosenValues(new URLSearchParams(""), field("state"))).toEqual(["open"]);
    expect(facets.chosenValues(new URLSearchParams("state=closed"), field("state"))).toEqual(["closed"]);
    expect(facets.paramValues(field("state"), ["open"])).toEqual([]);
    expect(facets.paramValues(field("state"), [])).toEqual([facets.ANY_VALUE]);
    expect(facets.chosenValues(new URLSearchParams(`state=${facets.ANY_VALUE}`), field("state"))).toEqual([]);
    expect(facets.chosenValues(new URLSearchParams("label=ui&label=dashboard"), field("label"))).toEqual(["ui", "dashboard"]);
  });
});

describe("the Open, Active and Closed tabs", () => {
  test("each tab counts its rows under the other filters, 0 included, whichever tab is open", () => {
    const counts = (choice: Record<string, string[]>) => facets.tabCounts(ROWS, narrowing, choice, tabs).map((t) => [t.name, t.count]);
    expect(counts({ state: ["open"] })).toEqual([["Open", 3], ["Active", 1], ["Closed", 1]]);
    expect(counts({ state: ["closed"], author: ["octocat"] })).toEqual([["Open", 1], ["Active", 0], ["Closed", 1]]);
    expect(counts({ state: ["open"], priority: ["high"] })).toEqual([["Open", 2], ["Active", 1], ["Closed", 0]]);
  });

  test("Active holds exactly the open issues whose status category is started, whatever the status is named", async () => {
    const { STARTED_CATEGORY } = await import(path.join(WEB, "views", "issues", "IssueList.tsx"));
    expect(STARTED_CATEGORY).toBe(STARTED);
    const rows: Row[] = [
      ...ISSUE_STATUS_CATEGORIES.map((category: string) => ({ id: `open ${category}`, state: "open", status: "Any name", status_category: category })),
      { id: "open with none", state: "open", status: "in_progress", status_category: null },
      { id: "closed started", state: "closed", status: "in_progress", status_category: STARTED },
    ];
    const under = (tab: string) => facets.applyFilters(rows, narrowing, { state: [tab] }).map((r) => r.id);
    expect(under("active")).toEqual(["open started"]);
    expect(under("open")).toEqual([...ISSUE_STATUS_CATEGORIES.map((category: string) => `open ${category}`), "open with none"]);
    expect(under("closed")).toEqual(["closed started"]);
  });

  test("the address's state key opens its tab; none, any or an unknown one opens Open", () => {
    const opened = (query: string) => facets.chosenTab(new URLSearchParams(query), tabs);
    expect(opened("state=closed&label=ui")).toBe("closed");
    expect(opened("state=active")).toBe("active");
    expect(opened("state=open")).toBe("open");
    for (const query of ["", `state=${facets.ANY_VALUE}`, "state=gone"]) expect(opened(query)).toBe("open");
  });
});

describe("the address keeps the filters and the sort", () => {
  test("a link with several values of one filter and a sort reads back the same", () => {
    (globalThis as { window?: unknown }).window = { location: { hash: "#/issues?repo=shop&q=x" } };
    try {
      const href = hash.queryHref({ label: ["ui", "a b"], ...hash.sortChanges({ key: "title", desc: false }, { key: "opened_at", desc: true }) });
      expect(href).toBe("#/issues?repo=shop&q=x&label=ui&label=a+b&sort=title&order=asc");
      const params = new URLSearchParams(href.split("?")[1]);
      expect(facets.chosenValues(params, field("label"))).toEqual(["ui", "a b"]);
      expect(hash.readSort(params, { key: "opened_at", desc: true })).toEqual({ key: "title", desc: false });
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });

  test("newest first is the sort while the address names none, and choosing it drops the sort from the address", () => {
    const fallback = { key: "opened_at", desc: true };
    expect(hash.readSort(new URLSearchParams(""), fallback)).toEqual(fallback);
    expect(hash.sortChanges(fallback, fallback)).toEqual({ sort: null, order: null });
    expect(hash.sortChanges(null, fallback)).toEqual({ sort: null, order: null });
  });
});

describe("the Issues page in a browser", () => {
  let steps: IssueListView[];
  const step = (name: string) => steps.find((s) => s.step === name)!;

  beforeAll(async () => {
    const run = async (start: string) => {
      const proc = Bun.spawn(["bun", RENDER, JSON.stringify(ROWS), start], { stdout: "pipe", stderr: "pipe" });
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      if (code !== 0) throw new Error(`issue-filters-render.ts exited ${code}: ${err}`);
      return JSON.parse(out) as IssueListView[];
    };
    steps = await run("#/issues?repo=shop");
  });

  test("the Status column shows each issue's status, or its state when it has none, and sorts by that word", () => {
    expect(step("loaded").statuses).toEqual(["Open", "Open", "In progress"]);
    expect(step("sorted by status").statuses).toEqual(["In progress", "Open", "Open"]);
  });

  test("each row's hover highlight takes the tone of its status category, whatever the status is named, or of its state when it has none", async () => {
    expect(step("loaded").titles).toEqual(["Delta", "Bravo", "Alpha"]);
    expect(step("loaded").highlightTones).toEqual(["ok", "ok", "run"]);
    const { issueTone } = await import(path.join(WEB, "views", "issues", "IssueList.tsx"));
    // The state is one no issue has, so a category without a tone of its own would show.
    const tones = ISSUE_STATUS_CATEGORIES.map((category: string) => [category, issueTone({ status: "Any name", status_category: category, state: "failed" })]);
    expect(Object.fromEntries(tones)).toEqual({ backlog: "neutral", planned: "neutral", started: "run", completed: "ok", not_planned: "neutral", duplicate: "neutral" });
    expect(issueTone({ status: "in_progress", status_category: null, state: "closed" })).toBe("neutral");
  });

  test("the table's columns read Priority, Status, Title, Sync, Planner, Author, Milestone, Type, Labels, Assignees, Tasks, Opened, then Updated", () => {
    expect(step("loaded").headers.map((h) => h.text)).toEqual(["Priority", "Status", "Title", "Sync", "Planner", "Author", "Milestone", "Type", "Labels", "Assignees", "Tasks", "Opened", "Updated"]);
  });

  // The card's width in rem at each window's width, as a browser lays it out; the columns fit it only without the ones named.
  test.each([
    ["1280 px", 80, ["Author", "Milestone", "Type", "Assignees", "Opened", "Updated"]],
    ["1512 px", 88, ["Author", "Milestone", "Assignees", "Updated"]],
    ["1920 px", 85, ["Author", "Milestone", "Assignees", "Updated"]],
    ["2000 px", 83, ["Author", "Milestone", "Assignees", "Updated"]],
    ["2400 px", 96, ["Author", "Milestone", "Assignees", "Updated"]],
    ["2560 px", 102, ["Updated"]],
  ])("at a %s window the table hides only the columns that do not fit, Author, Milestone and Assignees before Type and Opened", (_window, cardRem, hidden) => {
    const below = step("loaded").headers.filter((h) => h.hiddenBelow !== null && parseInt(h.hiddenBelow) > cardRem);
    expect(below.map((h) => h.text)).toEqual(hidden);
  });

  const REMOTE_ROWS: Row[] = [
    { id: "a", title: "Nine", state: "open", remote_url: "https://github.com/o/shop/issues/9", opened_at: "2026-01-01T00:00:00Z" },
    { id: "b", title: "Local", state: "open", remote_url: null, opened_at: "2026-01-02T00:00:00Z" },
    { id: "c", title: "Large", state: "open", remote_url: "https://github.com/o/tools/issues/10896", opened_at: "2026-01-03T00:00:00Z" },
    { id: "d", title: "Hundred", state: "open", remote_url: "https://github.com/o/shop/issues/100", opened_at: "2026-01-04T00:00:00Z" },
    { id: "e", title: "Closed", state: "closed", remote_url: "https://github.com/o/shop/issues/7", opened_at: "2026-01-05T00:00:00Z" },
  ];
  const loadedAt = async (rows: Row[], start: string) => {
    const proc = Bun.spawn(["bun", RENDER, JSON.stringify(rows), start, "loaded"], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`issue-filters-render.ts exited ${code}: ${err}`);
    return (JSON.parse(out) as IssueListView[])[0]!;
  };

  test("the Sync column says Local or Synced for each issue, as a word with an icon", async () => {
    const open = await loadedAt(REMOTE_ROWS, "#/issues");
    expect(open.titles).toEqual(["Hundred", "Large", "Local", "Nine"]);
    expect(open.syncStatuses).toEqual([
      { status: "synced", word: "Synced", icons: 1 },
      { status: "synced", word: "Synced", icons: 1 },
      { status: "local", word: "Local", icons: 1 },
      { status: "synced", word: "Synced", icons: 1 },
    ]);
  });

  test("choosing Synced in the Sync filter narrows the list and the tabs' counts, with a chip, and the address keeps it", async () => {
    const proc = Bun.spawn(["bun", RENDER, JSON.stringify(REMOTE_ROWS), "#/issues", "sync"], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`issue-filters-render.ts exited ${code}: ${err}`);
    const [loaded, synced] = JSON.parse(out) as IssueListView[];
    expect(loaded!.menus["sync"]!.items.map((i) => i.name)).toEqual(["Any sync", "Local", "Synced"]);
    expect(loaded!.tabs.map((t) => t.text)).toEqual(["Open 4", "Active 0", "Closed 1"]);
    expect(synced!.hash).toBe("#/issues?sync=synced");
    expect(synced!.titles).toEqual(["Hundred", "Large", "Nine"]);
    expect(synced!.tabs.map((t) => t.text)).toEqual(["Open 3", "Active 0", "Closed 1"]);
    expect(synced!.chips).toEqual(["Sync: Synced|Remove filter Sync: Synced"]);
    const local = await loadedAt(REMOTE_ROWS, "#/issues?sync=local");
    expect(local.titles).toEqual(["Local"]);
    expect(local.tabs.map((t) => t.text)).toEqual(["Open 1", "Active 0", "Closed 0"]);
    expect(local.chips).toEqual(["Sync: Local|Remove filter Sync: Local"]);
  });

  test("the Sync column links each synced issue's number to its page on the remote in a new tab, and names no number for a local issue", async () => {
    const open = await loadedAt(REMOTE_ROWS, "#/issues");
    expect(open.titles).toEqual(["Hundred", "Large", "Local", "Nine"]);
    expect(open.remotes[1]).toEqual({
      cell: "Synced#10896",
      besideTitle: "#10896",
      href: "https://github.com/o/tools/issues/10896",
      tooltip: "o/tools#10896",
      target: "_blank",
      leaves: "opens on the remote",
    });
    expect(open.remotes[2]).toEqual({ cell: "Local", besideTitle: "", href: null, tooltip: null, target: null, leaves: null });
    expect(open.headers.find((h) => h.text === "Sync")!.tooltip).toContain("number on its remote");
    expect((await loadedAt(REMOTE_ROWS, "#/issues?state=closed")).remotes.map((r) => r.cell)).toEqual(["Synced#7"]);
  });

  test("the Sync column sorts by number, with local issues last in both directions", async () => {
    const [ascending, descending] = await Promise.all(["asc", "desc"].map((order) => loadedAt(REMOTE_ROWS, `#/issues?sort=remote_url&order=${order}`)));
    expect(ascending!.remotes.map((r) => r.cell)).toEqual(["Synced#9", "Synced#100", "Synced#10896", "Local"]);
    expect(descending!.remotes.map((r) => r.cell)).toEqual(["Synced#10896", "Synced#100", "Synced#9", "Local"]);
  });

  test("open issues show newest first, with no sort control among the filters", () => {
    const loaded = step("loaded");
    expect(loaded.titles).toEqual(["Delta", "Bravo", "Alpha"]);
    expect(loaded.selects).toBe(0);
    expect(loaded.sortWords).toBe(false);
    expect(Object.keys(loaded.menus)).toEqual(["billing", "sync"]);
    expect(Object.keys(loaded.pairs)).toEqual(["status+priority", "author+assignee", "milestone+intent", "type+label"]);
    expect(loaded.tabs).toEqual([
      { text: "Open 3", checked: "true", bold: true, outlined: true },
      { text: "Active 1", checked: "false", bold: false, outlined: false },
      { text: "Closed 1", checked: "false", bold: false, outlined: false },
    ]);
    expect(loaded.chips).toEqual([]);
    expect(loaded.clearFilters).toBe(false);
    expect(loaded.headers.find((h) => h.text === "Opened")).toMatchObject({ ariaSort: "descending", button: true });
    expect(loaded.headers.every((h) => h.button)).toBe(true);
  });

  test("a chosen value is said on its filters' button and by a chip naming it", () => {
    const s = step("label ui");
    expect(s.hash).toBe("#/issues?repo=shop&label=ui");
    expect(s.titles).toEqual(["Bravo", "Alpha"]);
    expect(s.pairs["type+label"]!.trigger).toBe("Type · LabelAny type · ui");
    expect(s.chips).toEqual(["Label: ui|Remove filter Label: ui"]);
    expect(s.clearFilters).toBe(true);
    expect(s.tabs.map((t) => t.text)).toEqual(["Open 2", "Active 1", "Closed 0"]);
  });

  test("filters combine, and a column header sorts, both kept in the address", () => {
    expect(step("priority High").titles).toEqual(["Alpha"]);
    expect(step("priority High").hash).toBe("#/issues?repo=shop&label=ui&priority=high");
    const sorted = step("sorted by title");
    expect(sorted.hash).toBe("#/issues?repo=shop&label=ui&priority=high&sort=title&order=asc");
    expect(sorted.headers.find((h) => h.text === "Title")!.ariaSort).toBe("ascending");
    expect(sorted.headers.find((h) => h.text === "Opened")!.ariaSort).toBe("none");
  });

  test("removing a chip drops that value; Clear filters drops every filter and keeps the repo, tab and sort", () => {
    expect(step("first chip removed").hash).toBe("#/issues?repo=shop&priority=high&sort=title&order=asc");
    const cleared = step("cleared");
    expect(cleared.hash).toBe("#/issues?repo=shop&sort=title&order=asc");
    expect(cleared.titles).toEqual(["Alpha", "Bravo", "Delta"]);
    expect(cleared.chips).toEqual([]);
  });

  test("Author and Assignee combine, each with a chip and its place in the address, and the tab counts follow them", () => {
    const author = step("author octocat");
    expect(author.hash).toBe("#/issues?repo=shop&sort=title&order=asc&author=octocat");
    expect(author.titles).toEqual(["Bravo"]);
    expect(author.tabs.map((t) => t.text)).toEqual(["Open 1", "Active 0", "Closed 1"]);
    const both = step("assignee No one");
    expect(both.hash).toBe("#/issues?repo=shop&sort=title&order=asc&author=octocat&assignee=%7Enone");
    expect(both.chips).toEqual(["Author: octocat|Remove filter Author: octocat", "Assignee: No one|Remove filter Assignee: No one"]);
    expect(both.tabs.map((t) => t.text)).toEqual(["Open 1", "Active 0", "Closed 0"]);
  });

  test("a tab keeps the filters and is in the address; Open, the default, is the address without one", () => {
    const closed = step("Closed tab");
    expect(closed.hash).toBe("#/issues?repo=shop&sort=title&order=asc&author=octocat&assignee=%7Enone&state=closed");
    expect(closed.tabs.map((t) => [t.checked, t.bold, t.outlined])).toEqual([["false", false, false], ["false", false, false], ["true", true, true]]);
    expect(closed.titles).toEqual([]);
    expect(step("Active tab").hash).toBe("#/issues?repo=shop&sort=title&order=asc&author=octocat&assignee=%7Enone&state=active");
    expect(step("Active tab").empty).toBe("No active issues match these filters");
    expect(step("Open tab").hash).toBe(step("assignee No one").hash);
    expect(step("Open tab").titles).toEqual(["Bravo"]);
  });

  test("only a row with sub-issues shows them, closed of total in digits, in words and as a bar", () => {
    expect(step("loaded").subIssues).toEqual([{ digits: "3/7", words: "3 of 7 sub-issues closed", now: "3", max: "7" }]);
  });

  test("a reload of a copied link restores the same filters and sort", async () => {
    const proc = Bun.spawn(["bun", RENDER, JSON.stringify(ROWS), step("sorted by title").hash, "loaded"], { stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(0);
    const reloaded = (JSON.parse(out) as IssueListView[])[0]!;
    expect(reloaded.titles).toEqual(step("sorted by title").titles);
    expect(reloaded.chips).toEqual(step("sorted by title").chips);
    expect(reloaded.headers.find((h) => h.text === "Title")!.ariaSort).toBe("ascending");
  });

  test("filters that leave no row show an empty state naming them, with a way to clear them", async () => {
    const proc = Bun.spawn(["bun", RENDER, JSON.stringify(ROWS), "#/issues?state=closed&priority=low", "loaded"], { stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(0);
    const empty = (JSON.parse(out) as IssueListView[])[0]!;
    expect(empty.titles).toEqual([]);
    expect(empty.empty).toBe("No closed issues match these filters");
    expect(empty.emptyDescription).toBe("Filters in force: Priority: Low.");
    expect(empty.emptyActions).toEqual(["Clear filters"]);
  });
});
