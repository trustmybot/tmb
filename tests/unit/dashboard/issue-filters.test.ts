// The Issues page's filter bar and the shared pieces it is built from: each categorical field filters
// alone and combined, a menu counts rows under the other filters, a chosen value is marked by a check,
// aria-checked and a named chip, the sort is set from the column headers only, and the filters and
// sort live in the address so a reload or a copied link restores them.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { IssueListView } from "./issue-filters-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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
  NO_VALUE: string;
  ANY_VALUE: string;
};
type Hash = {
  queryHref(changes: Record<string, string[] | string | null>, path?: string): string;
  readSort(params: URLSearchParams, fallback: { key: string; desc: boolean }): { key: string; desc: boolean };
  sortChanges(sort: { key: string; desc: boolean } | null, fallback: { key: string; desc: boolean }): Record<string, string | null>;
};

const ROWS: Row[] = [
  { id: "a", title: "Alpha", state: "open", status: "in_progress", type: "bug", priority: "high", labels: ["ui", "dashboard"], assignees: ["zax"], milestone: "M1", opened_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-05T00:00:00Z" },
  { id: "b", title: "Bravo", state: "open", type: "feature", priority: "low", labels: ["ui"], assignees: [], milestone: null, opened_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-03T00:00:00Z" },
  { id: "c", title: "Charlie", state: "closed", status: "not_planned", type: "bug", priority: null, labels: [], assignees: ["kim"], milestone: "M1", opened_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-04T00:00:00Z" },
  { id: "d", title: "Delta", state: "open", type: null, priority: "high", labels: ["dashboard"], assignees: ["zax", "kim"], milestone: "M2", opened_at: "2026-01-04T00:00:00Z", updated_at: "2026-01-06T00:00:00Z" },
];

let facets: Facets;
let hash: Hash;
let fields: readonly Field[];

beforeAll(async () => {
  facets = (await import(path.join(WEB, "shared", "filters", "facets.ts"))) as Facets;
  hash = (await import(path.join(WEB, "shared", "filters", "hashQuery.ts"))) as Hash;
  fields = ((await import(path.join(WEB, "views", "issues", "IssueList.tsx"))) as { ISSUE_FILTERS: readonly Field[] }).ISSUE_FILTERS;
});

const field = (key: string) => fields.find((f) => f.key === key)!;
const ids = (choice: Record<string, string[]>) => facets.applyFilters(ROWS, fields, choice).map((r) => r.id);

describe("the Issues page's filters", () => {
  test("the Issues page offers state, status, milestone, type, label, assignee and priority filters, status straight after state", () => {
    expect(fields.map((f) => f.key)).toEqual(["state", "status", "milestone", "type", "label", "assignee", "priority"]);
    expect(fields.filter((f) => f.multi).map((f) => f.key)).toEqual(["label", "assignee"]);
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
    const { ISSUE_STATUSES } = await import(path.join(WEB, "..", "..", "engine", "record", "values.ts"));
    expect(field("status").order).toEqual([...ISSUE_STATUSES]);
  });

  test("each field filters alone", () => {
    expect(ids({ status: ["in_progress"] })).toEqual(["a"]);
    expect(ids({ state: ["closed"] })).toEqual(["c"]);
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
  });

  test("the no-value choice keeps the rows that hold none", () => {
    expect(ids({ milestone: [facets.NO_VALUE] })).toEqual(["b"]);
    expect(ids({ label: [facets.NO_VALUE] })).toEqual(["c"]);
    expect(ids({ type: [facets.NO_VALUE] })).toEqual(["d"]);
  });

  test("a menu's counts count rows under the other filters, not its own", () => {
    const choice = { state: ["open"], type: ["bug"] };
    expect(facets.facetOptions(ROWS, fields, choice, field("type"))).toEqual([
      { value: "bug", name: "bug", count: 1 },
      { value: "feature", name: "feature", count: 1 },
      { value: facets.NO_VALUE, name: "No type", count: 1 },
    ]);
    expect(facets.facetOptions(ROWS, fields, choice, field("state"))).toEqual([
      { value: "open", name: "Open", count: 1 },
      { value: "closed", name: "Closed", count: 1 },
    ]);
    expect(facets.facetOptions(ROWS, fields, {}, field("priority")).map((o) => [o.name, o.count])).toEqual([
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

  test("the table's columns read Priority, Status, Title, Milestone, Type, Labels, Assignees, Tasks, Opened, then Updated", () => {
    expect(step("loaded").headers.map((h) => h.text)).toEqual(["Priority", "Status", "Title", "Milestone", "Type", "Labels", "Assignees", "Tasks", "Opened", "Updated"]);
  });

  test("open issues show newest first, with no sort control among the filters", () => {
    const loaded = step("loaded");
    expect(loaded.titles).toEqual(["Delta", "Bravo", "Alpha"]);
    expect(loaded.selects).toBe(0);
    expect(loaded.sortWords).toBe(false);
    expect(Object.keys(loaded.menus)).toEqual(["state", "status", "milestone", "type", "label", "assignee", "priority"]);
    expect(loaded.headers.find((h) => h.text === "Opened")).toMatchObject({ ariaSort: "descending", button: true });
    expect(loaded.headers.every((h) => h.button)).toBe(true);
  });

  test("a chosen value is marked by a check, aria-checked and a chip naming it", () => {
    const s = step("label ui");
    expect(s.hash).toBe("#/issues?repo=shop&label=ui");
    expect(s.titles).toEqual(["Bravo", "Alpha"]);
    const ui = s.menus["label"]!.items.find((i) => i.name === "ui")!;
    expect(ui).toMatchObject({ role: "menuitemcheckbox", checked: "true", checkShown: true });
    expect(s.menus["label"]!.items.find((i) => i.name === "dashboard")).toMatchObject({ checked: "false", checkShown: false });
    expect(s.menus["label"]!.trigger).toContain("ui");
    expect(s.chips).toEqual(["State: Open|Remove filter State: Open", "Label: ui|Remove filter Label: ui"]);
    expect(s.clearFilters).toBe(true);
    expect(s.menus["state"]!.items.find((i) => i.name === "Open")).toMatchObject({ role: "menuitemradio", checked: "true", checkShown: true });
  });

  test("filters combine, and a column header sorts, both kept in the address", () => {
    expect(step("priority High").titles).toEqual(["Alpha"]);
    expect(step("priority High").hash).toBe("#/issues?repo=shop&label=ui&priority=high");
    const sorted = step("sorted by title");
    expect(sorted.hash).toBe("#/issues?repo=shop&label=ui&priority=high&sort=title&order=asc");
    expect(sorted.headers.find((h) => h.text === "Title")!.ariaSort).toBe("ascending");
    expect(sorted.headers.find((h) => h.text === "Opened")!.ariaSort).toBe("none");
  });

  test("removing a chip drops that value; Clear filters drops every filter and keeps the repo and sort", () => {
    expect(step("first chip removed").hash).toBe("#/issues?repo=shop&label=ui&priority=high&sort=title&order=asc&state=%7Eany");
    const cleared = step("cleared");
    expect(cleared.hash).toBe("#/issues?repo=shop&sort=title&order=asc&state=%7Eany");
    expect(cleared.titles).toEqual(["Alpha", "Bravo", "Charlie", "Delta"]);
    expect(cleared.chips).toEqual([]);
  });

  test("a reload of a copied link restores the same filters and sort", async () => {
    const proc = Bun.spawn(["bun", RENDER, JSON.stringify(ROWS), step("sorted by title").hash], { stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(0);
    const reloaded = (JSON.parse(out) as IssueListView[])[0]!;
    expect(reloaded.titles).toEqual(step("sorted by title").titles);
    expect(reloaded.chips).toEqual(step("sorted by title").chips);
    expect(reloaded.headers.find((h) => h.text === "Title")!.ariaSort).toBe("ascending");
  });

  test("filters that leave no row show an empty state naming them, with a way to clear them", async () => {
    const proc = Bun.spawn(["bun", RENDER, JSON.stringify(ROWS), "#/issues?state=closed&priority=low"], { stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(0);
    const empty = (JSON.parse(out) as IssueListView[])[0]!;
    expect(empty.titles).toEqual([]);
    expect(empty.empty).toBe("No issues match these filters");
    expect(empty.emptyDescription).toBe("Filters in force: State: Closed, Priority: Low.");
    expect(empty.emptyActions).toEqual(["Clear filters"]);
  });
});
