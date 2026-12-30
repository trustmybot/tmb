// The Issues page's list and its own header: the Open, Active and Closed tabs with their counts, each
// categorical field filters alone and combined, a menu counts rows under the other filters, a chosen
// value is marked by a check and aria-checked and said by its filter's button, filters of one value an issue holds are chosen by wheel picker and three pairs of them share a button each, one Sort menu orders the rows,
// the filters a narrow header has no room for go into More, and the filters and sort live in the
// address so a reload or a copied link restores them. Each issue is a row of two lines behind one hollow
// circle, whose shape says the status and whose colour the priority.
import { afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ISSUE_STATUS_CATEGORIES, ISSUE_STATUSES, STARTED } from "./engine-values.ts";
import { IssueOpenedIcon } from "@primer/octicons-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { IssueListView, OpenedView, SelectStep, SelectView } from "./issue-filters-render.ts";
import type { SettledLayouts } from "./list-header-render.ts";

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
  { id: "a", author: "human", title: "Alpha", state: "open", status: "in_progress", status_category: "started", type: "bug", type_spelled: "bug", priority: "high", labels: ["ui", "dashboard"], assignees: ["zax"], milestone: "M1", opened_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-05T00:00:00Z", sub_issue_count: 7, sub_issues_closed: 3 },
  { id: "b", author: "octocat", title: "Bravo", state: "open", type: "feature", type_spelled: "feature", priority: "low", labels: ["ui"], assignees: [], milestone: null, opened_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-03T00:00:00Z", sub_issue_count: 0, sub_issues_closed: 0 },
  { id: "c", author: "octocat", title: "Charlie", state: "closed", status: "not_planned", status_category: "not_planned", type: "bug", type_spelled: "bug", priority: null, labels: [], assignees: ["kim"], milestone: "M1", opened_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-04T00:00:00Z" },
  { id: "d", author: "planner", title: "Delta", state: "open", type: null, type_spelled: null, priority: "high", labels: ["dashboard"], assignees: ["zax", "kim"], milestone: "M2", opened_at: "2026-01-04T00:00:00Z", updated_at: "2026-01-06T00:00:00Z" },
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
  test("the Issues page offers status, priority, type, milestone, label, author, assignee, intent, billing and sync filters, in that order, status straight after the state's tabs, and no State filter", () => {
    expect(narrowing.slice(0, 2).map((f) => f.key)).toEqual(["state", "status"]);
    expect(fields.map((f) => f.key)).toEqual(["status", "priority", "type", "milestone", "label", "author", "assignee", "intent", "billing", "sync"]);
    expect(fields.filter((f) => f.multi).map((f) => f.key)).toEqual(["label", "assignee", "intent", "billing"]);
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

  test("the Sync filter offers Local, Synced, Pending and Conflict, and narrows the list and its counts by them, a change that waits in place of Synced", async () => {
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

  test("the Type filter offers a type held in two cases once, and an address in either case finds both", async () => {
    const rows = [{ ...ROWS[0]!, type: "bug", type_spelled: "Bug" }, { ...ROWS[1]!, type: "Bug", type_spelled: "Bug" }, ROWS[3]!];
    expect(facets.facetOptions(rows, fields, {}, field("type")).map((o) => [o.value, o.count])).toEqual([["Bug", 2], [facets.NO_VALUE, 1]]);
    const { issueFilters } = (await import(path.join(WEB, "views", "issues", "IssueList.tsx"))) as unknown as { issueFilters(rows: Row[], account: null): readonly Field[] };
    const type = issueFilters(rows, null).find(({ key }) => key === "type")!;
    for (const typed of ["bug", "Bug"]) expect(facets.applyFilters(rows, [type], { type: facets.chosenValues(new URLSearchParams({ type: typed }), type) }).map((r) => r.id)).toEqual(["a", "b"]);
    expect(facets.chosenValues(new URLSearchParams({ type: facets.NO_VALUE }), type)).toEqual([facets.NO_VALUE]);
  });

  test("the Author filter names the user User, and an address that holds the stored value still filters", () => {
    expect(facets.facetOptions(ROWS, fields, {}, field("author")).map((o) => [o.value, o.name])).toContainEqual(["human", "User"]);
    const chosen = facets.chosenValues(new URLSearchParams("author=human"), field("author"));
    expect(chosen).toEqual(["human"]);
    expect(ids({ author: chosen })).toEqual(["a"]);
  });

  test("the Author filter names the user by git's name for them, and keeps the stored value", async () => {
    const { setUserName } = await import(path.join(WEB, "shared", "index.ts"));
    setUserName("Ann Lee");
    try {
      const offered = facets.facetOptions(ROWS, fields, {}, field("author")).map((o) => [o.value, o.name]);
      expect(offered).toContainEqual(["human", "Ann Lee"]);
      expect(offered.map(([, name]) => name)).not.toContain("User");
      expect(ids({ author: facets.chosenValues(new URLSearchParams("author=human"), field("author")) })).toEqual(["a"]);
    } finally {
      setUserName(null);
    }
  });

  describe("with an author who may be the user by login", () => {
    let nameUser: (name: string | null) => void;
    beforeAll(async () => {
      nameUser = (await import(path.join(WEB, "shared", "index.ts"))).setUserName;
    });
    afterEach(() => nameUser(null));
    const choices = (lists: readonly Field[]) => facets.facetOptions(ROWS, lists, {}, authorIn(lists)).map((o) => [o.value, o.name, o.count]);
    const authorIn = (lists: readonly Field[]) => lists.find((f) => f.key === "author")!;
    const at = (address: string, lists: readonly Field[]) => {
      const author = facets.chosenValues(new URLSearchParams(address), authorIn(lists));
      return { author, ids: facets.applyFilters(ROWS, lists, { author }).map((r) => r.id) };
    };
    const ADDRESSES = ["author=human", "author=octocat", "author=octocat&author=human"];

    test("git's name that is a login in another case makes one choice of both, with the count of both, which either address selects, in Issues and Pull Requests", async () => {
      const { PULL_REQUEST_FILTERS } = (await import(path.join(WEB, "views", "pulls", "PullRequestsView.tsx"))) as { PULL_REQUEST_FILTERS: readonly Field[] };
      nameUser("OctoCat");
      for (const lists of [fields, PULL_REQUEST_FILTERS]) {
        expect(choices(lists)).toEqual([["human", "OctoCat", 3], ["planner", "planner", 1]]);
        for (const address of ADDRESSES) expect(at(address, lists)).toEqual({ author: ["human"], ids: ["a", "b", "c"] });
      }
    });

    test("another name, or none, leaves two choices, each finding its own rows", () => {
      for (const name of ["Octo Cat", null]) {
        nameUser(name);
        expect(new Set(choices(fields))).toEqual(new Set([["octocat", "octocat", 2], ["human", name ?? "User", 1], ["planner", "planner", 1]]));
        expect(ADDRESSES.map((address) => at(address, fields))).toEqual([
          { author: ["human"], ids: ["a"] },
          { author: ["octocat"], ids: ["b", "c"] },
          { author: ["octocat", "human"], ids: ["a", "b", "c"] },
        ]);
      }
    });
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
    const { STARTED_CATEGORY } = await import(path.join(WEB, "views", "issues", "issueWords.ts"));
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

async function rendered<T>(rows: Row[], start: string, ...only: string[]): Promise<T> {
  const proc = Bun.spawn(["bun", RENDER, JSON.stringify(rows), start, ...only], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`issue-filters-render.ts exited ${code}: ${err}`);
  return JSON.parse(out) as T;
}
const loadedAt = async (rows: Row[], start: string) => (await rendered<IssueListView[]>(rows, start, "loaded"))[0]!;

describe("the status circle", () => {
  const RING = "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z";
  let circle: (issue: Row) => string;
  let primer: Record<"draft" | "opened" | "closed" | "skip", string>;
  const drawing = (html: string) => /<svg[^]*<\/svg>/.exec(html)![0];
  const nameOf = (html: string) => /aria-label="([^"]*)"/.exec(html)![1];
  const colourOf = (html: string) => /class="[^"]*\btext-(\(--[\w-]+\)|fg)/.exec(html)![1];
  const open = (fields: Row) => ({ state: "open", ...fields });
  const closed = (fields: Row) => ({ state: "closed", ...fields });

  beforeAll(async () => {
    const { IssueStatusCircle } = await import(path.join(WEB, "views", "issues", "IssueStatusCircle.tsx"));
    circle = (issue) => renderToStaticMarkup(createElement(IssueStatusCircle, { issue }));
    const icons = await import("@primer/octicons-react");
    const drawn = (icon: Parameters<typeof createElement>[0]) => renderToStaticMarkup(createElement(icon, { size: 16, "aria-hidden": "true" } as object));
    primer = { draft: drawn(icons.IssueDraftIcon), opened: drawn(icons.IssueOpenedIcon), closed: drawn(icons.IssueClosedIcon), skip: drawn(icons.SkipIcon) };
  });

  test("is Primer's own icon, unchanged, for each status Primer draws", () => {
    const shapes = [open({ status: "draft" }), open({ status: "backlog" }), open({}), closed({ status: "done" }), closed({}), closed({ status: "not_planned" }), closed({ status: "duplicate" })].map((issue) => drawing(circle(issue)));
    expect(shapes).toEqual([primer.draft, primer.opened, primer.opened, primer.closed, primer.closed, primer.skip, primer.skip]);
  });

  test.each([
    ["todo", "M8 4a4 4 0 0 1 4 4"],
    ["in_progress", "M8 4a4 4 0 0 1 0 8"],
    ["in_review", "M8 4a4 4 0 1 1-4 4"],
  ])("is Primer's ring with an arc of its own in the same line for %s", (status, arc) => {
    const svg = drawing(circle(open({ status })));
    expect(svg).toContain('viewBox="0 0 16 16" width="16" height="16"');
    expect(svg).toContain(`<path fill="currentColor" d="${RING}"></path>`);
    expect(svg).toContain(`<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="${arc}"></path>`);
  });

  test("of a status the map does not know follows its category, or else its state", () => {
    expect(drawing(circle(open({ status: "Any name", status_category: STARTED })))).toBe(drawing(circle(open({ status: "in_progress" }))));
    expect(drawing(circle(open({ status: "Any name", status_category: "planned" })))).toBe(primer.opened);
    expect(drawing(circle(closed({ status: "Any name", status_category: STARTED })))).toBe(primer.closed);
  });

  test.each([
    ["todo", open({ status: "todo" })],
    ["draft", open({ status: "draft" })],
    ["done", closed({ status: "done" })],
    ["closed", closed({})],
    ["not planned", closed({ status: "not_planned" })],
    ["duplicate", closed({ status: "duplicate" })],
  ])("takes its colour from the issue's priority, grey for none, when it is %s", (_, issue) => {
    const colours = ["urgent", "high", "medium", "low", null, "someday"].map((priority) => colourOf(circle({ ...issue, priority })));
    expect(colours).toEqual(["urgent", "high", "medium", "low", "none", "none"].map((name) => `(--tmb-priority-${name})`));
  });

  test("says the status on hover and to a screen reader, and always the priority", () => {
    const names = [open({ status: "in_review", priority: "high" }), open({ status: "todo" }), closed({ status: "done", priority: "high" }), open({ status: "draft", priority: "high" }), open({ priority: "low" })].map(circle);
    expect(names.map(nameOf)).toEqual(["In review, high priority", "Todo, no priority", "Done, high priority", "Draft, high priority", "Open, low priority"]);
    for (const html of names) expect(html).toContain(`role="img" aria-label="${nameOf(html)}" title="${nameOf(html)}"`);
  });
});

describe("an issue's row", () => {
  const FULL: Row = {
    id: "full", title: "A title long enough that a table would have cut it after a few of its words", state: "open", status: "in_review", status_category: "started", type: "Bug", priority: "high", labels: ["ui", "area/dashboard", "good first issue"],
    remote_url: "https://github.com/o/shop/issues/9", author: "octocat", opened_at: "2020-01-02T00:00:00Z", updated_at: "2021-03-04T00:00:00Z", milestone: "v1", task_count: 3, tasks_done: 1, sub_issue_count: 7, sub_issues_closed: 3,
    planners: [{ host: "claude-code", name: "Checkout", told_by: "name", host_session_ids: ["s1"] }], assignees: ["zax", "kim"],
  };
  const BARE: Row = { id: "bare", title: "Bare", state: "open", labels: [], assignees: [], opened_at: "2020-01-01T00:00:00Z" };
  let full: IssueListView["rows"][number];
  let bare: IssueListView["rows"][number];
  beforeAll(async () => {
    const loaded = await loadedAt([FULL, BARE], "#/issues");
    expect(loaded.tables).toBe(0);
    [full, bare] = loaded.rows as [typeof full, typeof bare];
  });

  test("has the whole title, linked to the issue, and every label on its first line", () => {
    expect(full).toMatchObject({ title: String(FULL["title"]), href: "#/issues/full", labels: ["ui", "area/dashboard", "good first issue"], circle: { status: "in_review", name: "In review, high priority" } });
  });

  test("has type, sync and number, author, age, milestone, tasks and sub-issues on its second line, in that order", () => {
    expect(full.facts.map((fact) => fact.replace(/\s+/g, " "))).toEqual(["Bug", "Synced #9", "OCoctocat", expect.stringMatching(/^Opened on .* on .*2020$/), "v1", "1 of 3 tasks closed 1/3", "3 of 7 sub-issues closed 3/7"]);
  });

  test("writes no priority, sync state, opened or updated for the eye, and names each on hover and to a screen reader", async () => {
    const waiting = { ...FULL, priority: "urgent" };
    const { rows } = await loadedAt([BARE, { ...waiting, id: "p", pending_change: "waiting" }, { ...waiting, id: "c", pending_change: "conflict" }], "#/issues");
    expect(rows.map((row) => row.sync.words).toSorted()).toEqual(["Conflict", "Local", "Pending"]);
    expect(rows.filter((row) => row.circle.name === "In review, urgent priority")).toHaveLength(2);
    for (const row of rows) {
      expect(row.seen.join(" ")).not.toMatch(/urgent|local|pending|conflict|opened|updated/i);
      expect(row.age!.tooltip).toMatch(/^Opened on .+, .+\d:\d\d/);
      expect(row.age!.said).toBe(row.age!.tooltip);
    }
  });

  test("leaves out what the issue does not have", () => {
    expect(bare.facts).toEqual(["Local", expect.stringMatching(/^Opened on /)]);
    expect([bare.labels, bare.people]).toEqual([[], []]);
  });

  test("has the planner's tile and each assignee's at its right edge", () => {
    expect(full.people).toHaveLength(3);
    expect(full.people[0]).toContain("Checkout");
    expect(full.people.slice(1)).toEqual(["Assigned to zax", "Assigned to kim"]);
  });

  test("shows when the issue was updated while the list is sorted by that", async () => {
    const [row] = (await loadedAt([FULL], "#/issues?sort=updated_at&order=desc")).rows;
    expect(row!.facts[3]).toMatch(/^Updated on .* on .*2021$/);
    expect(row!.age!.tooltip).toMatch(/^Updated on .*2021/);
  });

  test("draws an icon of its own for each type, and one other for any type it does not know", async () => {
    const { ListRows } = await import(path.join(WEB, "shared", "rows", "index.ts"));
    const { issueRow } = await import(path.join(WEB, "views", "issues", "issueRow.tsx"));
    const iconOf = (type: string) => {
      const html = renderToStaticMarkup(createElement(ListRows, { pinned: [], listed: [{ ...BARE, type }], rowOf: (row: Row) => issueRow(row, { key: "opened_at", desc: true }), empty: null }));
      const [, name, icon] = /data-issue-type="[^"]*" role="img" aria-label="([^"]*)" title="\1"[^>]*><svg[^>]*class="octicon (octicon-[\w-]+)"/.exec(html)!;
      return { name, icon };
    };
    const known = ["bug", "feature", "improvement", "docs", "test", "chore", "research", "task"].map(iconOf);
    expect(known.map(({ name }) => name)).toEqual(["Bug", "Feature", "Improvement", "Docs", "Test", "Chore", "Research", "Task"]);
    const other = iconOf("epic");
    expect(new Set([...known, other].map(({ icon }) => icon)).size).toBe(9);
    expect(iconOf("Bug")).toEqual(known[0]!);
    expect(iconOf("spike")).toEqual({ name: "Spike", icon: other.icon });
  });
});

describe("opening an issue from its row, and the pinned rows", () => {
  const rows: Row[] = [
    { id: "one", title: "One", state: "open", remote_url: "https://github.com/o/shop/issues/9", opened_at: "2026-01-02T00:00:00Z" },
    { id: "two", title: "Two", state: "open", opened_at: "2026-01-01T00:00:00Z" },
    { id: "kept", title: "Kept", state: "closed", opened_at: "2026-01-03T00:00:00Z" },
  ];
  let opened: OpenedView;
  beforeAll(async () => {
    opened = await rendered<OpenedView>(rows, "#/issues", "open");
  });

  test("a click on the row, or Enter or Space on it, opens the issue; its links do not", () => {
    expect(opened.led).toEqual({
      click: "#/issues/one",
      Enter: "#/issues/one",
      Space: "#/issues/one",
      "another key": "#/issues",
      "Enter on the title": "#/issues",
      "click on the remote link": "#/issues",
      "click on the pinned row": "#/issues/kept",
    });
  });

  test("a pinned issue stands first whatever the filters and is not repeated below", () => {
    expect(opened.view.rows.map(({ title, pinned }) => [title, pinned])).toEqual([["Kept", true], ["One", false], ["Two", false]]);
    expect(opened.view.titles).toEqual(["One", "Two"]);
  });

  test("no row has a pin button, nor a checkbox before selecting is turned on", () => {
    expect([opened.pinButtons, opened.checkboxes]).toEqual([0, 0]);
  });

  test("the pinned rows are a list named Pinned", async () => {
    const { ListRows } = await import(path.join(WEB, "shared", "rows", "index.ts"));
    const { issueRow } = await import(path.join(WEB, "views", "issues", "issueRow.tsx"));
    const html = renderToStaticMarkup(createElement(ListRows, { pinned: rows.slice(2), listed: rows.slice(0, 2), rowOf: (row: Row) => issueRow(row, { key: "opened_at", desc: true }), empty: null }));
    const [, id] = /<p id="([^"]+)" class="tmb-pinned-label">.*?Pinned/.exec(html)!;
    expect(html).toContain(`<ul role="list" aria-labelledby="${id}" data-pinned-rows=""`);
  });
});

describe("the Issues page in a browser", () => {
  let steps: IssueListView[];
  const step = (name: string) => steps.find((s) => s.step === name)!;

  beforeAll(async () => {
    steps = await rendered<IssueListView[]>(ROWS, "#/issues?repo=shop");
  });

  test("each row's circle says the issue's status, or its state when it has none, and sort=state orders by the engine's statuses, those with none last", () => {
    expect(step("loaded").rows.map((r) => r.circle.status)).toEqual(["open", "open", "in_progress"]);
    expect(step("sorted by status").rows.map((r) => r.circle.status)).toEqual(["in_progress", "open", "open"]);
  });

  test("each row's hover highlight takes the tone of its status category, whatever the status is named, or of its state when it has none", async () => {
    expect(step("loaded").titles).toEqual(["Delta", "Bravo", "Alpha"]);
    expect(step("loaded").rows.map((r) => r.tone)).toEqual(["ok", "ok", "run"]);
    const { issueTone } = await import(path.join(WEB, "views", "issues", "issueRow.tsx"));
    // The state is one no issue has, so a category without a tone of its own would show.
    const tones = ISSUE_STATUS_CATEGORIES.map((category: string) => [category, issueTone({ status: "Any name", status_category: category, state: "failed" })]);
    expect(Object.fromEntries(tones)).toEqual({ backlog: "neutral", planned: "neutral", started: "run", completed: "ok", not_planned: "neutral", duplicate: "neutral" });
    expect(issueTone({ status: "in_progress", status_category: null, state: "closed" })).toBe("neutral");
  });

  const REMOTE_ROWS: Row[] = [
    { id: "a", title: "Nine", state: "open", remote_url: "https://github.com/o/shop/issues/9", opened_at: "2026-01-01T00:00:00Z" },
    { id: "b", title: "Local", state: "open", remote_url: null, opened_at: "2026-01-02T00:00:00Z" },
    { id: "c", title: "Large", state: "open", remote_url: "https://github.com/o/tools/issues/10896", opened_at: "2026-01-03T00:00:00Z" },
    { id: "d", title: "Hundred", state: "open", remote_url: "https://github.com/o/shop/issues/100", opened_at: "2026-01-04T00:00:00Z" },
    { id: "e", title: "Closed", state: "closed", remote_url: "https://github.com/o/shop/issues/7", opened_at: "2026-01-05T00:00:00Z" },
  ];
  test("each row's sync mark is its icon alone, beside the number when there is one, named on hover and to a screen reader", async () => {
    const waiting = { state: "open", remote_url: "https://github.com/o/shop/issues/5" };
    const open = await loadedAt([...REMOTE_ROWS, { id: "p", title: "Waits", ...waiting, pending_change: "waiting" }, { id: "q", title: "Clashes", ...waiting, pending_change: "conflict" }], "#/issues");
    const sync = Object.fromEntries(open.rows.map((r) => [r.title, [r.sync, r.facts[0]]]));
    expect(sync).toMatchObject({
      Hundred: [{ status: "synced", words: "Synced", icons: 1 }, "Synced #100"],
      Local: [{ status: "local", words: "Local", icons: 1 }, "Local"],
      Waits: [{ status: "pending", words: "Pending", icons: 1 }, "Pending #5"],
      Clashes: [{ status: "conflict", words: "Conflict", icons: 1 }, "Conflict #5"],
    });
  });

  test("choosing Synced in the Sync filter narrows the list and the tabs' counts, its button says it, and the address keeps it", async () => {
    const [loaded, synced] = await rendered<IssueListView[]>(REMOTE_ROWS, "#/issues", "sync");
    const wheels = (await rendered<IssueListView[]>(REMOTE_ROWS, "#/issues", "pairs")).find((view) => view.step === "sync")!.pairs["sync"]!.wheels;
    expect(wheels.map(({ items }) => items)).toEqual([["Any sync", "Local", "Synced"]]);
    expect(loaded!.tabs.map((t) => t.text)).toEqual(["Open 4", "Active 0", "Closed 1"]);
    expect(synced!.hash).toBe("#/issues?sync=synced");
    expect(synced!.titles).toEqual(["Hundred", "Large", "Nine"]);
    expect(synced!.tabs.map((t) => t.text)).toEqual(["Open 3", "Active 0", "Closed 1"]);
    expect(synced!.pairs["sync"]).toMatchObject({ trigger: "Synced", name: "Filter by sync: Synced" });
    const local = await loadedAt(REMOTE_ROWS, "#/issues?sync=local");
    expect(local.titles).toEqual(["Local"]);
    expect(local.tabs.map((t) => t.text)).toEqual(["Open 1", "Active 0", "Closed 0"]);
    expect(local.pairs["sync"]!.name).toBe("Filter by sync: Local");
  });

  test("a row links a synced issue's number to its page on the remote in a new tab, and names no number for a local issue", async () => {
    const open = await loadedAt(REMOTE_ROWS, "#/issues");
    expect(open.titles).toEqual(["Hundred", "Large", "Local", "Nine"]);
    expect(open.rows[1]!.remote).toEqual({ text: "#10896", href: "https://github.com/o/tools/issues/10896", tooltip: "o/tools#10896", target: "_blank", leaves: "opens on the remote" });
    expect(open.rows[2]!.remote).toBeNull();
    expect((await loadedAt(REMOTE_ROWS, "#/issues?state=closed")).rows.map((r) => r.remote!.text)).toEqual(["#7"]);
  });

  test("sort=remote_url in the address orders by number, with local issues last in both directions", async () => {
    const [ascending, descending] = await Promise.all(["asc", "desc"].map((order) => loadedAt(REMOTE_ROWS, `#/issues?sort=remote_url&order=${order}`)));
    expect(ascending!.titles).toEqual(["Nine", "Hundred", "Large", "Local"]);
    expect(descending!.titles).toEqual(["Large", "Hundred", "Nine", "Local"]);
  });

  test("a link with an old column's sort still sorts by its rule, and one that names no column shows newest first", async () => {
    const titles = async (query: string) => (await loadedAt(ROWS, `#/issues?${query}`)).titles;
    expect(await titles("sort=priority&order=asc")).toEqual(["Delta", "Alpha", "Bravo"]);
    expect(await titles("sort=updated_at&order=desc")).toEqual(["Delta", "Alpha", "Bravo"]);
    expect(await titles("sort=gone&order=asc")).toEqual(["Delta", "Bravo", "Alpha"]);
  });

  const FILTER_NAMES = ["status and priority", "milestone and type", "label", "author and assignee", "intent", "billing", "sync"].map((key) => `Filter by ${key}`);
  test("the list's own header holds the search, the tabs, a button per pair and per single filter, Sort and the page's actions in that order, and nothing stands above the list", () => {
    const loaded = step("loaded");
    expect(loaded.header).toEqual(["search", "Issues by state", ...FILTER_NAMES, "Sort: newest first", "New issue"]);
    expect([loaded.above, loaded.chips, loaded.more]).toEqual([0, 0, null]);
    expect(loaded.titles).toEqual(["Delta", "Bravo", "Alpha"]);
    expect(loaded.tabs).toEqual([
      { text: "Open 3", checked: "true", bold: true, highlighted: true },
      { text: "Active 1", checked: "false", bold: false, highlighted: false },
      { text: "Closed 1", checked: "false", bold: false, highlighted: false },
    ]);
  });

  test("the header's controls stand on glass: Search, the filters with Sort, and the page's actions, all of one height", async () => {
    const { BAR_BUTTON, BAR_GROUP, ListHeader } = (await import(path.join(WEB, "shared", "filters", "index.ts"))) as Record<string, Parameters<typeof createElement>[0]>;
    const list = { search: "", setSearch() {}, setValues() {}, setSort() {}, choice: { type: ["Bug"] }, narrowing: [], active: false };
    const newest = { key: "opened_at", desc: true };
    const sort = { choices: [{ name: "Newest first", sort: newest }], sort: newest, columns: [] };
    const bar = renderToStaticMarkup(createElement(ListHeader!, { list, filters: fields, rows: [], searchLabel: "Search", searchPlaceholder: "", tabs: null, actions: createElement("button", { className: BAR_BUTTON as string }), sort } as object));
    const group = (BAR_GROUP as string).split(" ");
    expect(group).toEqual(expect.arrayContaining(["tmb-control", "min-h-(--tmb-bar-control)", "p-0.5"]));
    const groups = [...bar.matchAll(/class="([^"]*)"/g)].map(([, classes]) => classes!.split(" ")).filter((classes) => classes.includes("tmb-control"));
    expect(groups).toHaveLength(2);
    for (const classes of groups) expect(classes).toEqual(expect.arrayContaining(group));
    const buttons = [...bar.matchAll(/<button[^>]*? class="([^"]*)"/g)].map(([, classes]) => classes!).filter((classes) => classes.includes("--tmb-bar-"));
    expect(buttons.length).toBeGreaterThan(3);
    for (const classes of buttons) expect(classes.split(" ")).toEqual(expect.arrayContaining(["h-(--tmb-bar-button)", "min-w-(--tmb-bar-button)", "rounded-inner"]));
    expect(buttons.filter((classes) => classes.includes("tmb-selected"))).toHaveLength(1);
    const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
    expect(/\[data-list-header\] \.tmb-search \{([^}]*)\}/.exec(css)![1]!.trim()).toBe("height: var(--tmb-bar-control);");
  });

  test("the header's tabs are the button group of every other page, as high as the header's controls, with the open one highlighted, plain counts and nothing underlined", async () => {
    const { ListHeader, FilterMenu } = (await import(path.join(WEB, "shared", "filters", "index.ts"))) as Record<string, Parameters<typeof createElement>[0]>;
    const { SegmentedControl } = await import(path.join(WEB, "views", "code", "index.ts"));
    const tabs = createElement(SegmentedControl, { label: "Tabs", segments: [{ value: "open", label: "Open", count: 3 }, { value: "closed", label: "Closed", count: 61 }], value: "open", onChange() {} });
    const list = { search: "", setSearch() {}, setValues() {}, setSort() {}, choice: {}, narrowing: [], active: false };
    const newest = { key: "opened_at", desc: true };
    const sort = { choices: [{ name: "Newest first", sort: newest }], sort: newest, columns: [] };
    const bar = renderToStaticMarkup(createElement(ListHeader!, { list, filters: fields, rows: [], searchLabel: "Search", searchPlaceholder: "", tabs, sort } as object));
    expect(bar).toMatch(/^<header class="[^"]*bg-canvas-muted/);
    expect(bar).toContain(renderToStaticMarkup(tabs));
    expect(bar).toMatch(/<div role="radiogroup"[^>]*class="tmb-control /);
    const buttons = [...bar.matchAll(/<button[^>]*role="radio"[^>]*class="([^"]*)"[^>]*>([^]*?)<\/button>/g)];
    expect(buttons.map(([, classes, inside]) => [inside, classes!.split(" ").includes("tmb-selected")])).toEqual([["Open 3", true], ["Closed 61", false]]);
    for (const [, classes] of buttons) expect(classes).toContain("in-[[data-list-header]]:min-h-[calc(var(--tmb-bar-control)-0.25rem-2px)]");
    expect(bar).not.toMatch(/(?<!no-)underline/);
    expect(bar).toMatch(/<div role="radiogroup"[^>]*class="[^"]*\bmax-w-full\b[^"]*"><div class="tmb-segments">/);
    expect(renderToStaticMarkup(createElement(FilterMenu!, { field: field("type"), options: [], chosen: [], onChange() {} } as object))).toContain("tmb-control");
  });

  test("Clear filters in the header is the interface's small button, as high as the controls beside it and never underlined", async () => {
    const { ListHeader } = (await import(path.join(WEB, "shared", "filters", "index.ts"))) as Record<string, Parameters<typeof createElement>[0]>;
    const { buttonClass } = (await import(path.join(WEB, "ui", "Button.tsx"))) as { buttonClass(variant: string, size: string): string };
    const list = { search: "", setSearch() {}, setValues() {}, setSort() {}, choice: {}, narrowing: [], active: true, clearChanges: {} };
    const newest = { key: "opened_at", desc: true };
    const sort = { choices: [{ name: "Newest first", sort: newest }], sort: newest, columns: [] };
    const bar = renderToStaticMarkup(createElement(ListHeader!, { list, filters: [], rows: [], searchLabel: "Search", searchPlaceholder: "", tabs: null, sort } as object));
    const [link] = bar.match(/<a [^]*?<\/a>/)!;
    const classes = /class="([^"]*)"/.exec(link)![1]!.split(" ");
    expect(classes).toEqual(expect.arrayContaining([...buttonClass("default", "small").split(" "), "h-(--tmb-bar-control)", "no-underline"]));
    expect(link).not.toMatch(/(?<!no-)underline/);
    expect(link).toMatch(/octicon-x[^]*<span>Clear filters<\/span>/);
  });

  test("the header stays while no row is shown", () => {
    expect(step("Active tab").rows).toEqual([]);
    expect(step("Active tab").header.slice(0, 2)).toEqual(["search", "Issues by state"]);
  });

  test("a filter not in force is an icon alone, named by its tooltip and accessible name, and keeps its tour target", () => {
    for (const [key, menu] of Object.entries(step("loaded").menus)) expect(menu).toMatchObject({ trigger: "", mark: null, name: `Filter by ${key}`, tooltip: `Filter by ${key}`, tour: `filter-${key}` });
    for (const [pair, button] of Object.entries(step("loaded").pairs)) {
      const [first, second] = pair.split("+");
      const name = second ? `Filter by ${first} and ${second}` : `Filter by ${first}`;
      expect(button).toMatchObject({ trigger: "", shown: [], name, tooltip: name, tours: [`filter-${first}`, second ? `filter-${second}` : null] });
      expect(button.icon.match(/<svg/g)).toHaveLength(1);
    }
    expect(step("loaded").clearFilters).toBe(0);
  });

  test("a filter in force says its value on its button, 2 chosen for several, and in full in its name and tooltip", () => {
    const one = step("label ui");
    expect(one.hash).toBe("#/issues?repo=shop&label=ui");
    expect(one.titles).toEqual(["Bravo", "Alpha"]);
    const uiName = "Filter by label: ui";
    expect(one.menus["label"]).toMatchObject({ trigger: "ui", mark: null, name: uiName, tooltip: uiName });
    expect(one.clearFilters).toBe(1);
    expect(one.tabs.map((t) => t.text)).toEqual(["Open 2", "Active 1", "Closed 0"]);
    const both = step("label ui and dashboard");
    const bothName = "Filter by label: 2 chosen (ui, dashboard)";
    expect(both.menus["label"]).toMatchObject({ trigger: "2 chosen", mark: null, name: bothName, tooltip: bothName });
    expect(both.titles).toEqual(["Alpha"]);
  });

  test("filters combine, and keep beside a sort in the address", () => {
    expect(step("priority High").titles).toEqual(["Alpha"]);
    expect(step("priority High").hash).toBe("#/issues?repo=shop&label=ui&priority=high");
    const sorted = step("sorted by title");
    expect(sorted.hash).toBe("#/issues?repo=shop&label=ui&priority=high&sort=title&order=asc");
    expect(sorted.titles).toEqual(["Alpha"]);
  });

  test("turning a wheel back to any, or a list's value unticked, drops the value; Clear filters drops every filter and keeps the repo, tab and sort", () => {
    expect(step("label unticked").hash).toBe("#/issues?repo=shop&priority=high&sort=title&order=asc");
    expect(step("priority any").hash).toBe("#/issues?repo=shop&sort=title&order=asc");
    const cleared = step("cleared");
    expect(cleared.hash).toBe("#/issues?repo=shop&sort=title&order=asc");
    expect(cleared.titles).toEqual(["Alpha", "Bravo", "Delta"]);
    expect(cleared.clearFilters).toBe(0);
  });

  test("Author and Assignee combine, both on their one button and each in its place in the address, and the tab counts follow them", () => {
    const author = step("author octocat");
    expect(author.hash).toBe("#/issues?repo=shop&sort=title&order=asc&author=octocat");
    expect(author.titles).toEqual(["Bravo"]);
    expect(author.tabs.map((t) => t.text)).toEqual(["Open 1", "Active 0", "Closed 1"]);
    const both = step("assignee No one");
    expect(both.hash).toBe("#/issues?repo=shop&sort=title&order=asc&author=octocat&assignee=%7Enone");
    expect([both.pairs["author+assignee"]!.name, both.pairs["author+assignee"]!.shown.map(({ text }) => text)]).toEqual(["Filter by author and assignee. Author: octocat, Assignee: No one", ["octocat", "No one"]]);
    expect(both.tabs.map((t) => t.text)).toEqual(["Open 1", "Active 0", "Closed 0"]);
  });

  test("a tab keeps the filters and is in the address; Open, the default, is the address without one", () => {
    const closed = step("Closed tab");
    expect(closed.hash).toBe("#/issues?repo=shop&sort=title&order=asc&author=octocat&assignee=%7Enone&state=closed");
    expect(closed.tabs.map((t) => [t.checked, t.bold, t.highlighted])).toEqual([["false", false, false], ["false", false, false], ["true", true, true]]);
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
    const reloaded = await loadedAt(ROWS, step("sorted by title").hash);
    expect(reloaded.titles).toEqual(step("sorted by title").titles);
    expect(reloaded.menus).toEqual(step("sorted by title").menus);
    expect(reloaded.pairs).toEqual(step("sorted by title").pairs);
    expect((await loadedAt(ROWS, step("cleared").hash)).titles).toEqual(["Alpha", "Bravo", "Delta"]);
  });

  test("filters that leave no row show an empty state naming them, with a way to clear them", async () => {
    const empty = await loadedAt(ROWS, "#/issues?state=closed&priority=low");
    expect(empty.titles).toEqual([]);
    expect(empty.empty).toBe("No closed issues match these filters");
    expect(empty.emptyDescription).toBe("Filters in force: Priority: Low.");
    expect(empty.emptyActions).toEqual(["Clear filters"]);
  });
});

describe("the marks in the filters' menus and on their wheels", () => {
  const issue = (id: string, more: Row): Row => ({ id, title: id, state: "open", labels: ["ui"], assignees: [], opened_at: "2026-01-01T00:00:00Z", billings: [], ...more });
  const remote_url = "https://github.com/o/shop/issues/9";
  const STATUSED: Row[] = [
    ...ISSUE_STATUSES.map((status: string) => issue(status, { status, author: "octocat", billings: ["OpenRouter API", "Subscription"] })),
    issue("own started", { status: "Pairing", status_category: STARTED, author: "human", billings: ["Local"] }),
  ];
  const MARKED: Row[] = [
    ...STATUSED,
    ...["urgent", "high", "medium", "low"].map((priority) => issue(priority, { priority, remote_url, author: "octocat" })),
    ...["bug", "feature", "epic"].map((type) => issue(type, { type, type_spelled: type, remote_url, pending_change: "waiting" })),
    issue("rest", { assignees: ["zax"], milestone: "M1", remote_url, pending_change: "conflict" }),
  ];
  let loaded: IssueListView;
  /** A component's markup without its inline style, which the DOM under test writes another way. */
  const draw = (component: Parameters<typeof createElement>[0], props: object) => plain(renderToStaticMarkup(createElement(component, props)));
  const plain = (html: string) => html.replaceAll(/ style="[^"]*"/g, "");
  const svgs = (html: string | null) => plain(html ?? "").match(/<svg[^]*?<\/svg>/g) ?? [];
  let steps: IssueListView[];
  const wheelOf = (key: string) => {
    const pair = Object.keys(loaded.pairs).find((keys) => keys.split("+").includes(key))!;
    return steps.find(({ step }) => step === pair)!.pairs[pair]!.wheels[pair.split("+").indexOf(key)]!;
  };
  const choices = (key: string) => loaded.menus[key]?.items ?? wheelOf(key).items.map((name, i) => ({ name, mark: wheelOf(key).marks[i]! }));
  const marks = (key: string) => Object.fromEntries(choices(key).map(({ name, mark }) => [name, mark === null ? null : plain(mark)]));
  const view = (name: string) => import(path.join(WEB, "views", "issues", name));

  beforeAll(async () => {
    steps = await rendered<IssueListView[]>(MARKED, "#/issues?state=open", "pairs");
    loaded = steps[0]!;
  });

  test("a status has the circle's shape its rows draw, in the text's colour, and No status Primer's opened circle in grey", async () => {
    const [{ IssueStatusCircle }, { words }] = await Promise.all([view("IssueStatusCircle.tsx"), view("issueWords.ts")]);
    const { "Any status": any, "No status": none, ...held } = marks("status");
    expect(any).toBe("");
    expect(none).toContain("text-(--tmb-priority-none)");
    expect(svgs(none!)).toEqual(svgs(draw(IssueStatusCircle, { issue: { state: "open" } })));
    expect(Object.keys(held)).toEqual(STATUSED.map((row) => words(row["status"])));
    for (const row of STATUSED) {
      const mark = held[words(row["status"])]!;
      expect(mark).toContain("text-fg");
      expect(svgs(mark)).toEqual(svgs(draw(IssueStatusCircle, { issue: row })));
    }
  });

  test("a priority has a circle in its colour, and No priority a grey one", () => {
    const colours = Object.entries(marks("priority")).map(([name, mark]) => [name, /--tmb-priority-\w+/.exec(mark!)?.[0] ?? mark, svgs(mark).length]);
    expect(colours).toEqual([["Any priority", "", 0], ["Urgent", "--tmb-priority-urgent", 1], ["High", "--tmb-priority-high", 1], ["Medium", "--tmb-priority-medium", 1], ["Low", "--tmb-priority-low", 1], ["No priority", "--tmb-priority-none", 1]]);
  });

  test("a type, a sync state, a milestone and an account have what their rows draw, and a choice with none an empty slot", async () => {
    const [{ TypeIcon }, { SyncStatusLook, syncStatusName }, { AuthorChip, Avatar, namedAuthor }, { MilestoneIcon }] = await Promise.all([view("TypeIcon.tsx"), view("remote.tsx"), import(path.join(WEB, "shared", "index.ts")), import("@primer/octicons-react")]);
    const type = marks("type");
    expect([type["Any type"], type["No type"]]).toEqual(["", ""]);
    for (const name of ["bug", "feature", "epic"]) expect(svgs(type[name]!)).toEqual(svgs(draw(TypeIcon, { type: name })));
    const sync = marks("sync");
    for (const status of ["local", "synced", "pending", "conflict"]) expect(svgs(sync[syncStatusName(status)]!)).toEqual(svgs(draw(SyncStatusLook, { status })));
    expect(marks("milestone")).toEqual({ "Any milestone": "", M1: draw(MilestoneIcon, { size: 14, "aria-hidden": "true" }), "No milestone": "" });
    expect(marks("assignee")).toEqual({ "Any assignee": "", zax: draw(Avatar, { author: "zax", size: "small" }), "No one": "" });
    expect(marks("author")).toEqual({ "Any author": "", octocat: draw(AuthorChip, { author: namedAuthor("octocat") }), User: draw(AuthorChip, { author: namedAuthor("human") }) });
  });

  test("a billing has the cloud or the computer a chip draws, a subscription none, and a field with no mark keeps no slot", () => {
    const billing = marks("billing");
    expect([svgs(billing["OpenRouter API"]!).length, svgs(billing["Local"]!).length, billing["Subscription"]]).toEqual([1, 1, ""]);
    expect(billing["OpenRouter API"]).not.toBe(billing["Local"]);
    expect(marks("label")).toEqual({ ui: null });
  });

  test("a value's own mark and name stand in place of its button's icon, and one with no mark, or several, keep the icon before the name", async () => {
    const { menus, pairs } = await loadedAt(MARKED, "#/issues?status=todo&priority=high&billing=Local&billing=Subscription");
    const markOf = (key: string, value: string) => choices(key).find(({ name }) => name === value)!.mark;
    expect(pairs["status+priority"]).toMatchObject({ name: "Filter by status and priority. Status: Todo, Priority: High", trigger: "Todo·High", shown: [{ text: "Todo", mark: markOf("status", "Todo")!.replace("text-fg", "text-(--tmb-priority-high)") }, { text: "High", mark: null }] });
    expect(pairs["status+priority"]!.icon).toBe("");
    expect(menus["billing"]).toMatchObject({ trigger: "2 chosen", mark: null, fieldIcon: loaded.menus["billing"]!.fieldIcon });
    const single = await loadedAt(MARKED, "#/issues?billing=Local&sync=synced&type=bug&milestone=~none&assignee=~none&author=octocat");
    expect(single.menus["billing"]).toMatchObject({ trigger: "Local", mark: markOf("billing", "Local"), fieldIcon: "" });
    expect(single.pairs["sync"]).toMatchObject({ shown: [{ text: "Synced", mark: markOf("sync", "Synced") }], icon: "" });
    expect(single.pairs["milestone+type"]).toMatchObject({ shown: [{ text: "No milestone", mark: null }, { text: "bug", mark: markOf("type", "bug") }], icon: loaded.pairs["milestone+type"]!.icon });
    expect(single.pairs["author+assignee"]).toMatchObject({ shown: [{ text: "octocat", mark: markOf("author", "octocat") }, { text: "No one", mark: null }], icon: loaded.pairs["author+assignee"]!.icon });
  });

  test("with a status or a priority alone in force the button keeps that value's own mark, and with no priority chosen as a value one grey circle", async () => {
    const shownAt = async (hash: string) => (await loadedAt(MARKED, hash)).pairs["status+priority"]!.shown;
    const markOf = (key: string, value: string) => choices(key).find(({ name }) => name === value)!.mark!;
    expect(await shownAt("#/issues?status=todo")).toEqual([{ text: "Todo", mark: markOf("status", "Todo") }]);
    expect(await shownAt("#/issues?priority=high")).toEqual([{ text: "High", mark: markOf("priority", "High") }]);
    expect(await shownAt("#/issues?status=todo&priority=~none")).toEqual([{ text: "Todo", mark: markOf("status", "Todo").replace("text-fg", "text-(--tmb-priority-none)") }, { text: "No priority", mark: null }]);
  });

  test("a link that names several values of a wheel's field says 2 chosen, keeps the rows of either, and its wheel rests on any", async () => {
    const { pairs, titles } = await loadedAt(MARKED, "#/issues?status=todo&status=draft&sync=local&sync=synced");
    expect([pairs["status+priority"]!.shown.map(({ text }) => text), pairs["sync"]!.shown.map(({ text }) => text)]).toEqual([["2 chosen"], ["2 chosen"]]);
    expect(titles.toSorted()).toEqual(["draft", "todo"]);
  });

  test("each button has one icon: a ring in the four priority colours with the opened circle's dot in it, the milestone's, the people, and each single filter's own", () => {
    const ringed = loaded.pairs["status+priority"]!.icon;
    expect(ringed.match(/<svg/g)).toHaveLength(1);
    expect(renderToStaticMarkup(createElement(IssueOpenedIcon))).toContain(/fill="currentColor" d="([^"]+)"/.exec(ringed)![1]!);
    expect([...ringed.matchAll(/stroke="var\((--tmb-priority-\w+)\)"/g)].map((m) => m[1])).toEqual(["urgent", "high", "medium", "low"].map((name) => `--tmb-priority-${name}`));
    const icons = [...["milestone+type", "author+assignee", "intent", "sync"].map((key) => loaded.pairs[key]!.icon), ...["label", "billing"].map((key) => loaded.menus[key]!.fieldIcon)];
    expect(icons.map((icon) => [...icon.matchAll(/octicon (octicon-[\w-]+)/g)].map((m) => m[1]))).toEqual([["octicon-milestone"], ["octicon-people"], ["octicon-goal"], ["octicon-sync"], ["octicon-tag"], ["octicon-credit-card"]]);
  });
});

describe("the Sort menu", () => {
  const issue = (title: string, day: number, more: Row): Row => ({ id: title, title, state: "open", labels: [], assignees: [], opened_at: `2026-01-0${day}T00:00:00Z`, updated_at: `2026-02-0${7 - day}T00:00:00Z`, ...more });
  const SORTED: Row[] = [
    issue("Low review", 1, { priority: "low", status: "in_review" }),
    issue("Urgent draft", 2, { priority: "urgent", status: "draft" }),
    issue("None todo", 3, { priority: null, status: "todo" }),
    issue("Low backlog", 4, { priority: "low", status: "backlog" }),
    issue("High none", 5, { priority: "high", status: null }),
    issue("None todo later", 6, { priority: null, status: "todo" }),
  ];
  const NEWEST = ["None todo later", "High none", "Low backlog", "None todo", "Urgent draft", "Low review"];
  let steps: IssueListView[];
  beforeAll(async () => {
    steps = await rendered<IssueListView[]>(SORTED, "#/issues?label=~any", "sort");
  });

  test.each([
    ["Newest first", "", NEWEST],
    ["Oldest first", "&sort=opened_at&order=asc", NEWEST.toReversed()],
    ["Recently updated", "&sort=updated_at&order=desc", NEWEST.toReversed()],
    ["Least recently updated", "&sort=updated_at&order=asc", NEWEST],
    ["Highest priority", "&sort=priority&order=asc", ["Urgent draft", "High none", "Low backlog", "Low review", "None todo later", "None todo"]],
    ["Lowest priority", "&sort=priority&order=desc", ["Low backlog", "Low review", "High none", "Urgent draft", "None todo later", "None todo"]],
    ["Status", "&sort=state&order=asc", ["Urgent draft", "Low backlog", "None todo later", "None todo", "Low review", "High none"]],
  ])("%s orders the rows, equal ones newest first, is the one choice checked, and is in the address", (name, address, titles) => {
    const s = steps.find((view) => view.step === name)!;
    expect(s.titles).toEqual(titles);
    expect(decodeURIComponent(s.hash)).toBe(`#/issues?label=~any${address}`);
    expect(s.sort.items.filter((item) => item.checked === "true").map((item) => item.name)).toEqual([name]);
    expect([s.sort.name, s.sort.value]).toEqual([`Sort: ${name.charAt(0).toLowerCase()}${name.slice(1)}`, name === "Newest first" ? "" : name]);
  });

  test("offers the seven orders, the default first", () => {
    expect(steps[0]!.sort.items.map((item) => item.name)).toEqual(steps.slice(1).map((view) => view.step));
    expect(steps).toHaveLength(8);
  });

  test("names the column and the direction of a sort an old link holds, with no choice checked", async () => {
    const { sort } = await loadedAt(SORTED, "#/issues?sort=title&order=asc");
    expect([sort.name, sort.value, sort.items.filter((item) => item.checked === "true")]).toEqual(["Sort: title, ascending", "Title, ascending", []]);
    expect((await loadedAt(SORTED, "#/issues?sort=state&order=desc")).sort.name).toBe("Sort: status, descending");
    expect((await loadedAt(SORTED, "#/issues?sort=gone&order=asc")).sort.name).toBe("Sort: newest first");
  });
});

describe("the header where it is too narrow for every filter", () => {
  const narrow = (width: number, hash = "#/issues") => rendered<IssueListView[]>(ROWS, hash, "narrow", String(width));

  test("puts the filters that do not fit, from the end of the order, into More, and keeps one in force outside", async () => {
    const outside = (view: IssueListView | undefined) => [Object.keys(view!.pairs), Object.keys(view!.menus), view!.more];
    expect(outside((await narrow(720))[0])).toEqual([["status+priority", "milestone+type", "author+assignee", "intent"], ["label"], ["Billing", "Sync"]]);
    expect(outside((await narrow(720, "#/issues?sync=local"))[0])).toEqual([["sync"], [], ["Status and priority", "Milestone and type", "Label", "Author and assignee", "Intent", "Billing"]]);
    expect(outside((await narrow(720, "#/issues?assignee=kim"))[0])).toEqual([["author+assignee"], [], ["Status and priority", "Milestone and type", "Label", "Intent", "Billing", "Sync"]]);
    expect((await narrow(836, "#/issues?state=open"))[0]!.more).toBeNull();
  });

  test("a filter opens from More by keyboard with the same choices, goes back when left unused, and stays out once a value is chosen", async () => {
    const steps = await narrow(720);
    const [more, opened, closed, left] = ["More open", "sync open", "sync closed", "sync left"].map((name) => steps.find((s) => s.step === name)!);
    expect([more!.openMenu, more!.focused]).toEqual(["More filters", "Sync"]);
    expect([opened!.pairs["sync"]!.dialog, opened!.focused]).toEqual(["Filter by sync", "Sync"]);
    expect(opened!.pairs["sync"]!.wheels.map(({ label, items }) => [label, items])).toEqual([["Sync", ["Any sync", "Local"]]]);
    expect(opened!.more).not.toContain("Sync");
    expect([closed!.pairs["sync"]!.dialog, closed!.focused]).toEqual([null, "Filter by sync"]);
    expect(left!.more).toEqual(steps[0]!.more);
    const chosen = steps.at(-1)!;
    expect([chosen.hash, chosen.pairs["sync"]!.name, chosen.focused]).toEqual(["#/issues?sync=local", "Filter by sync: Local", "Filter by sync: Local"]);
    expect(chosen.more).not.toContain("Sync");
  });

  test("a pair opens from More with its first wheel in focus, goes back when left unused, and stays out once a value is chosen", async () => {
    const PAIR = "author+assignee";
    const [loaded, opened, closed, left, leftByRow, moreOpen, moreLeft, chosen] = await rendered<IssueListView[]>(ROWS, "#/issues", "narrow-pair", "640");
    expect(loaded!.more).toEqual(["Author and assignee", "Intent", "Billing", "Sync"]);
    expect(opened!.pairs[PAIR]).toMatchObject({ dialog: "Filter by author and assignee", expanded: "true" });
    expect(opened!.pairs[PAIR]!.wheels.map(({ label, focused }) => [label, focused])).toEqual([["Author", true], ["Assignee", false]]);
    expect([closed!.pairs[PAIR]!.dialog, closed!.focused]).toEqual([null, "Filter by author and assignee"]);
    expect(left!.more).toEqual(loaded!.more);
    expect([leftByRow!.hash, leftByRow!.more]).toEqual(["#/issues", loaded!.more]);
    expect([moreOpen!.openMenu, moreLeft!.openMenu, moreLeft!.hash]).toEqual(["More filters", null, "#/issues"]);
    expect([chosen!.hash, chosen!.pairs[PAIR]!.name]).toEqual(["#/issues?author=octocat", "Filter by author and assignee. Author: octocat"]);
    expect(chosen!.more ?? []).not.toContain("Author and assignee");
  });

  test("settles on one layout for a width, whichever layout it had before", async () => {
    const EARLIER = { oneRow: 1400, twoRows: 560, compactOneRow: 490, compactTwoRows: 390 };
    const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, "list-header-render.ts"), "380", "640", JSON.stringify(Object.values(EARLIER))], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(err);
    const settled = JSON.parse(out) as SettledLayouts;
    expect(Object.entries(settled).filter(([, layouts]) => new Set(layouts).size > 1 || !/ filters$/.test(layouts[0]!))).toEqual([]);
    const kinds = new Set(Object.values(settled).map(([layout]) => layout!.replace(/, \d.*/, "")));
    expect([...kinds].sort()).toEqual(["compact, one row", "compact, two rows", "wide, one row", "wide, two rows"]);
  });

  test("takes one row while the least it must show fits, then two, and never puts one filter alone into More", async () => {
    const { headerLayout } = (await import(path.join(WEB, "shared", "filters", "headerLayout.ts"))) as { headerLayout(widths: object, loose: readonly number[]): { compact: boolean; stacked: boolean; shown: number } };
    const at = (header: number, loose = 10, kept: number[] = [], width = 36, glass: object = {}) => headerLayout({ header, gap: 6, search: 90, searchStacked: 30, tabs: 270, kept, after: [36], buttonGap: 6, frame: 0, beside: [], actions: 78, button: 36, ...glass }, Array<number>(loose).fill(width));
    const ALL = 90 + 270 + 12 + 11 * 6 + 10 * 36 + 36 + 78;
    expect(at(ALL)).toEqual({ compact: false, stacked: false, shown: 10 });
    expect(at(ALL - 1)).toEqual({ compact: false, stacked: false, shown: 8 });
    const LEAST = 90 + 270 + 12 + 12 + 36 + 36 + 78;
    expect(at(LEAST)).toEqual({ compact: false, stacked: false, shown: 0 });
    expect(at(LEAST - 1)).toMatchObject({ stacked: true, shown: 10 });
    expect(at(330)).toMatchObject({ compact: true, stacked: true, shown: 5 });
    expect(at(330, 9, [300])).toMatchObject({ stacked: true, shown: 0 });
    expect(at(100, 0)).toMatchObject({ stacked: true, shown: 0 });
    // Wider buttons than More's: fewer of them fit.
    expect(at(330, 10, [], 50)).toMatchObject({ stacked: true, shown: 3 });
    // The group's border, padding and own gap count, and so does what stands beside it.
    const GLASS = { buttonGap: 2, frame: 6 };
    const IN_GROUP = 90 + 270 + 78 + 18 + 6 + 11 * 36 + 10 * 2;
    expect([at(IN_GROUP, 10, [], 36, GLASS).shown, at(IN_GROUP - 1, 10, [], 36, GLASS).shown]).toEqual([10, 8]);
    expect([at(IN_GROUP + 106, 10, [], 36, { ...GLASS, beside: [100] }).shown, at(IN_GROUP + 105, 10, [], 36, { ...GLASS, beside: [100] }).shown]).toEqual([10, 8]);
  });
});

describe("collecting changes for the selected issues", () => {
  const issue = (title: string, fields: Row = {}): Row => ({ id: title, title, state: "open", status: "todo", status_category: "planned", priority: "low", type: "Bug", milestone: null, labels: ["ui"], assignees: [], repo: "shop", remote_url: null, opened_at: `2026-01-0${title.length}T00:00:00.000Z`, updated_at: "2026-01-09T00:00:00.000Z", ...fields });
  const THREE = [issue("A"), issue("BB"), issue("CCC", { repo: "tools", labels: [] })];
  const OLDEST_FIRST = "#/issues?sort=opened_at&order=asc";
  const steps = async (...taken: SelectStep[]) => (await rendered<SelectView[]>(THREE, OLDEST_FIRST, "select", JSON.stringify(taken)));
  const changes = (view: SelectView) => Object.fromEntries(view.rows.map(({ title, changes }) => [title, changes]));
  const selected = (view: SelectView) => view.rows.filter((row) => row.selected).map((row) => row.title);

  test("each issue holds its own changes, shown on its row and in the menus, and nothing is sent or read again", async () => {
    const views = await steps({ box: true }, { row: "A" }, { menu: "Set priority", items: ["High"] }, { menu: "Mark as", items: ["Done"] }, { row: "A" }, { row: "BB" }, { menu: "Set priority", items: ["Urgent"] }, { menu: "Change labels", items: ["ui", "api"] }, { outside: true }, { row: "A" }, { menu: "Set priority", items: [] });
    const last = views.at(-1)!;
    expect(changes(last)).toEqual({ A: ["Low → High", "Todo → Done"], BB: ["Low → Urgent", "+api", "−ui"], CCC: [] });
    expect(last.rows[0]).toMatchObject({ status: "done", circle: "Done, high priority" });
    expect(last.rows[1]!.labels).toEqual(["api"]);
    expect(views[2]!.count).toBe("1 selected · 1 to save");
    expect(last.menu.filter(([, checked]) => checked !== "false")).toEqual([["Different values", "true"]]);
    expect(last.apply).toEqual({ name: "Apply changes to 2 issues", words: "", dimmed: false });
    expect(last.sent).toEqual([]);
    expect(last.reads.filter((read) => !/^(graph\/repos|issues\/new\?repo=shop$)/.test(read))).toEqual([]);
    expect(views[3]!.reads).toEqual(views[1]!.reads);
  });

  test("a change back to what the issue holds drops out, and Apply then stays, dimmed, and does nothing", async () => {
    const [on, , , back, pinned, unpinned, pressed] = await steps({ box: true }, { row: "A" }, { menu: "Set priority", items: ["High"] }, { menu: "Set priority", items: ["Low"] }, { press: "Pin" }, { press: "Unpin" }, { press: "No changes to apply" });
    const NOTHING = { name: "No changes to apply", words: "", dimmed: true };
    expect([on!.lead.slice(0, 3), on!.apply]).toEqual([["Select all issues shown", "No changes to apply", "Cancel"], NOTHING]);
    expect([changes(back!)["A"], back!.apply]).toEqual([[], NOTHING]);
    expect([changes(pinned!)["A"], pinned!.apply!.name]).toEqual([["Pin"], "Apply changes to 1 issue"]);
    expect(unpinned!.apply).toEqual(NOTHING);
    expect([pressed!.sent, pressed!.count]).toEqual([[], "1 selected"]);
  });

  test("changes and the rows' places hold through a background read, and changes through another tab and a search", async () => {
    const moved = [issue("DDDD"), issue("CCC", { repo: "tools" }), issue("BB", { state: "closed", status: "done" }), issue("A", { opened_at: "2026-02-01T00:00:00.000Z", priority: "medium" })];
    const [, , , reread, closed, found, back] = await steps({ box: true }, { row: "A" }, { menu: "Set priority", items: ["High"] }, { reread: moved }, { goTo: `${OLDEST_FIRST}&state=closed` }, { goTo: `${OLDEST_FIRST}&q=ccc` }, { goTo: OLDEST_FIRST });
    expect(reread!.rows.map(({ title }) => title)).toEqual(["A", "BB", "CCC", "DDDD"]);
    expect([changes(reread!)["A"], selected(reread!)]).toEqual([["Low → High"], ["A"]]);
    expect([closed!.rows.map(({ title }) => title), closed!.apply!.name]).toEqual([["BB"], "Apply changes to 1 issue"]);
    expect([found!.rows.map(({ title }) => title), found!.apply!.name]).toEqual([["CCC"], "Apply changes to 1 issue"]);
    expect(changes(back!)["A"]).toEqual(["Low → High"]);
  });

  test("Apply sends all in one go and ends the mode; an issue that fails stays selected with its change, named, and can be sent again", async () => {
    const [, , , , , , failed, , again] = await steps({ box: true }, { box: true }, { menu: "Set priority", items: ["High"] }, { box: true }, { row: "BB" }, { refuse: ["BB"] }, { press: "Apply changes to 3 issues" }, { refuse: [] }, { press: "Apply changes to 1 issue" });
    const HIGH = { kind: "value", field: "priority", value: "high" };
    expect(failed!.sent).toEqual([["A", "BB", "CCC"].map((title) => ({ title, changes: [HIGH] }))]);
    expect([failed!.report, failed!.failures, selected(failed!), changes(failed!)]).toEqual(["Changed 2 issues, 1 not changed", ["BB: Not now."], ["BB"], { A: [], BB: ["Low → High"], CCC: [] }]);
    expect(again!.sent[1]).toEqual([{ title: "BB", changes: [HIGH] }]);
    expect([again!.report, again!.count, again!.apply, again!.focused]).toEqual(["Changed 1 issue", null, null, "Select issues"]);
  });

  test("Cancel, and Escape once no menu is open, drop every change and end the mode", async () => {
    const chosen: SelectStep[] = [{ box: true }, { row: "A" }, { menu: "Set priority", items: ["High"] }];
    const [cancelled, begun] = (await steps(...chosen, { press: "Cancel" }, { box: true })).slice(3);
    expect([cancelled!.count, changes(cancelled!)["A"], cancelled!.focused]).toEqual([null, [], "Select issues"]);
    expect(begun!.apply!.dimmed).toBe(true);
    const [closed, ended] = (await steps(...chosen, { menu: "Mark as", items: [] }, { key: "Escape" }, { key: "Escape" })).slice(4);
    expect([closed!.menu, closed!.apply!.name]).toEqual([[], "Apply changes to 1 issue"]);
    expect([ended!.count, changes(ended!)["A"], ended!.sent]).toEqual([null, [], []]);
  });
});
