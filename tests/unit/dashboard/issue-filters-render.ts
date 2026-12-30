// Renders the Issues page's list in a DOM of its own process, as data-table-render.ts does, at the
// address given, then clicks through it, and prints what a user would see after each step as JSON.
//
// Usage: bun issue-filters-render.ts '<rows as JSON>' '<hash>' [select | loaded | sync | pairs | open | sort | narrow | narrow-pair] ['<header width>']
// With `select` the last argument is a list of SelectStep, taken on a list whose writes are recorded and not sent.
// With `loaded` it clicks nothing and prints the first view only. With `sync` it then chooses Synced
// in the Sync filter's wheel and prints that view too. With `pairs` it opens each button of wheels in turn and prints a view of each open. With `open` the last row is pinned, and it presses
// and clicks a row and what is on it, and prints where each led. With `sort` it chooses each of the Sort
// menu's choices in turn and prints a view after each. With `narrow` the header has that width in pixels,
// and at an address that names no filter it opens Sync from the More menu by keyboard, leaves it unused, then chooses a value in it.
// With `narrow-pair` it opens Author and assignee from More at that width, leaves it unused, by a click on a row too, does the same with More, then chooses an author in it.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";
import { drawnPage } from "./drawn-page.ts";
import { type PairEl, pairViews, type PairView, pickInPair, takePairStep } from "./filter-pair-driver.ts";

export type IssueRowView = {
  pinned: boolean;
  tone: string | null;
  title: string;
  href: string | null;
  labels: string[];
  circle: { status: string | null; name: string | null };
  /** The second line's parts in order, each by its words, or by its name where it is an icon alone. */
  facts: string[];
  /** The words the second line writes for the eye, without what only a hover or a screen reader says. */
  seen: string[];
  age: { tooltip: string | null; said: string | null } | null;
  sync: { status: string | null; words: string; icons: number };
  remote: { text: string; href: string | null; tooltip: string | null; target: string | null; leaves: string | null } | null;
  people: string[];
};
export type IssueListView = {
  step: string;
  hash: string;
  titles: string[];
  rows: IssueRowView[];
  tables: number;
  tabs: Array<{ text: string; checked: string | null; bold: boolean; highlighted: boolean }>;
  subIssues: Array<{ digits: string; words: string | null; now: string | null; max: string | null }>;
  /** What stands above the list's card for the eye. */
  above: number;
  /** The header's controls in order: the search, the tabs, then each button by its name. */
  header: string[];
  chips: number;
  clearFilters: number;
  sort: { name: string | null; value: string; items: Array<{ name: string; checked: string | null }> };
  /** The filters in the More menu, null while there is none. */
  more: string[] | null;
  /** The open menu's name. */
  openMenu: string | null;
  focused: string | null;
  /** The buttons two filters share, by their two keys. */
  pairs: Record<string, PairView>;
  /** Each single filter's button and choices; a mark is its drawing, "" for a slot kept empty and null for no slot. */
  menus: Record<string, { trigger: string; name: string | null; tooltip: string | null; tour: string | null; items: Array<{ name: string; role: string | null; checked: string | null; checkShown: boolean; mark: string | null }>; mark: string | null; fieldIcon: string }>;
  empty: string | null;
  emptyDescription: string | null;
  emptyActions: string[];
};
/** Where the address stood after each act on a list with a pinned row, the list then, and how many pin buttons and checkboxes it has. */
export type OpenedView = { led: Record<string, string>; view: IssueListView; pinButtons: number; checkboxes: number };

export type SelectStep = { box: true } | { row: string } | { menu: string; items: string[] } | { press: string } | { key: "Escape" | "Enter" | "Tab" } | { outside: true } | { goTo: string } | { reread: Array<Record<string, unknown>> } | { refuse: string[] };
export type SelectView = {
  count: string | null;
  /** The header's first controls in the order they stand, by name. */
  lead: string[];
  apply: { name: string | null; words: string; dimmed: boolean } | null;
  rows: Array<{ title: string; selected: boolean | null; status: string | null; circle: string | null; labels: string[]; changes: string[]; unsaved: string | null }>;
  menu: Array<[string, string | null]>;
  report: string | null;
  failures: string[];
  focused: string | null;
  /** The issues sent so far, each press of Apply a list of them, with what is chosen for each. */
  sent: Array<Array<{ title: unknown; changes: unknown[] }>>;
  /** Every address read so far. */
  reads: string[];
};

type El = {
  matches(selector: string): boolean;
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  click(): void;
  blur(): void;
  dispatchEvent(event: Event): boolean;
  classList: { contains(name: string): boolean };
  children: ArrayLike<El>;
  hasAttribute(name: string): boolean;
  previousElementSibling: El | null;
  parentElement: El | null;
};
type Dom = { document: { body: El & { appendChild(child: El): void }; createElement(tag: string): El; activeElement: El | null }; location: { hash: string }; HTMLElement: { prototype: object }; KeyboardEvent: new (type: string, init: object) => Event };

/** The words of a button's own parts, without a mark, which may hold an avatar's letters. */
const wordsOf = (el: El | null) => Array.from(el?.children ?? []).filter((child) => child.getAttribute("aria-hidden") !== "true").map((child) => child.textContent ?? "").join("");
/** A choice's name, without the words under it. */
const choiceName = (choice: El) => choice.querySelector(".truncate")?.textContent ?? Array.from(choice.children).find((part) => part.matches("span:not([aria-hidden])"))?.textContent ?? "";
const markIn = (el: El | null) => (el?.querySelector("[data-filter-mark]") as { innerHTML: string } | null | undefined)?.innerHTML ?? null;

/** The widths a browser would give the header's parts, which the DOM under test does not lay out. */
export const WIDTHS = { search: 90, tabs: 270, icon: 36, inForce: 80, clear: 100, actions: 80 } as const;

function layOut(dom: Dom, headerWidth: number): void {
  const widthOf = (el: El): number | null => {
    if (el.getAttribute("role") === "search") return WIDTHS.search;
    if (el.parentElement?.hasAttribute("data-list-header")) return headerWidth;
    if (el.parentElement?.classList.contains("tmb-segments")) return WIDTHS.tabs;
    if (el.hasAttribute("data-filter-menu")) return el.querySelector("button")!.textContent ? WIDTHS.inForce : WIDTHS.icon;
    if (el.hasAttribute("data-filter-pair")) return el.querySelector("button")!.textContent ? WIDTHS.inForce : WIDTHS.icon;
    if (el.hasAttribute("data-more-filters")) return WIDTHS.icon;
    if (el.hasAttribute("data-after-filters")) return WIDTHS.icon;
    if (el.hasAttribute("data-beside-group") && el.getAttribute("href")) return WIDTHS.clear;
    if (el.hasAttribute("data-header-actions")) return WIDTHS.actions;
    return null;
  };
  const unlaid = (dom.HTMLElement.prototype as { getBoundingClientRect(): object }).getBoundingClientRect;
  Object.assign(dom.HTMLElement.prototype, {
    getBoundingClientRect(this: El) {
      const width = widthOf(this);
      return width === null ? unlaid.call(this) : { left: 0, top: 0, right: width, bottom: 0, width, height: 0 };
    },
  });
}

/** What the reads of a workspace of two repos answer. */
const OPTIONS = { milestones: [{ title: "v1", state: "open", on_remote: true }, { title: "v2", state: "open", on_remote: true }], types: ["Bug", "Docs"], assignees: ["kim", "lee"], label_groups: [{ name: "area", at_most: null, labels: ["ui", "api"].map((name) => ({ name, description: name })) }] };

async function selecting(dom: Dom, root: El, settle: () => Promise<void>, first: Array<Record<string, unknown>>, steps: SelectStep[], IssueList: unknown, createRoot: (el: El) => { render(node: unknown): void }): Promise<SelectView[]> {
  const rows = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "rows", "index.ts");
  const [{ useCollected, useSelection }, react, { QueryClient, QueryClientProvider }] = await Promise.all([import(rows), import("react"), import("@tanstack/react-query")]);
  const reads: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const read = String(input).replace(/^.*\/api\//, "");
    reads.push(read);
    return Response.json(read.startsWith("graph/repos") ? { repos: ["shop", "tools"] } : OPTIONS);
  }) as typeof fetch;
  const sent: SelectView["sent"] = [];
  let refused: string[] = [];
  let reread: (rows: Array<Record<string, unknown>>) => void = () => {};
  type Changes = { row: Record<string, unknown>; chosen: Array<{ change: unknown }> };
  function Harness() {
    const [rows, setRows] = react.useState(first);
    const [result, setResult] = react.useState<unknown>(null);
    reread = setRows;
    const batch = {
      progress: null,
      result,
      dismiss: () => setResult(null),
      apply: async (all: Changes[]) => {
        sent.push(all.map(({ row, chosen }) => ({ title: row["title"], changes: chosen.map(({ change }) => change) })));
        const failed = all.filter(({ row }) => refused.includes(String(row["title"]))).map((each) => ({ ...each, reasons: ["not now"] }));
        const answer = { changed: all.length - failed.length, waiting: 0, failed };
        setResult(answer);
        return answer;
      },
    };
    return react.createElement(IssueList as never, { rows, changing: { selection: useSelection(), collected: useCollected(), batch } } as never);
  }
  createRoot(root).render(react.createElement(QueryClientProvider, { client: new QueryClient() }, react.createElement(Harness)));
  await settle();
  const all = (selector: string, from: El = root) => Array.from(from.querySelectorAll(selector));
  const text = (el: El | null | undefined) => (el?.textContent ?? "").trim();
  const named = (el: El) => el.getAttribute("aria-label") ?? text(el);
  const press = async (find: () => El | undefined, what: string) => {
    // The menus' values are read first.
    for (let tries = 0; tries < 50 && !find(); tries += 1) await settle();
    const el = find();
    if (!el) throw new Error(`nothing to press: ${what}`);
    el.click();
    await settle();
  };
  const button = (name: string) => () => all("[data-list-header] button").find((el) => named(el) === name && !el.hasAttribute("disabled"));
  const views: SelectView[] = [];
  for (const step of steps) {
    if ("box" in step) await press(() => all('[data-tour="select-issues"] input')[0], "the checkbox");
    else if ("row" in step) await press(() => all("li[data-hover-highlight-row]").find((row) => text(row.querySelector("[data-row-title] > a")) === step.row), step.row);
    else if ("press" in step) await press(button(step.press), step.press);
    else if ("menu" in step) {
      await press(button(step.menu), step.menu);
      for (const item of step.items) await press(() => all('[role="menu"]:not([hidden]) [role^="menuitem"], [data-header-button] [role="option"]').find((el) => choiceName(el) === item || text(el) === item), item);
      if (step.items.length > 0 && root.querySelector("[data-header-button] [role=dialog]")) await press(button(step.menu), step.menu);
    } else if ("key" in step) (dom.document.activeElement ?? dom.document.body).dispatchEvent(new dom.KeyboardEvent("keydown", { key: step.key, bubbles: true, cancelable: true }));
    else if ("outside" in step) dom.document.body.click();
    else if ("goTo" in step) dom.location.hash = step.goTo;
    else if ("refuse" in step) refused = step.refuse;
    else reread(step.reread);
    await settle();
    const count = root.querySelector("[data-selected-count]");
    const apply = all("[data-list-header] button").find((el) => /to apply$|^Apply/.test(el.getAttribute("aria-label") ?? ""));
    views.push({
      count: count && text(count),
      lead: all("[data-list-header] input, [data-list-header] button").slice(0, 4).map(named),
      apply: apply ? { name: apply.getAttribute("title"), words: text(apply), dimmed: apply.getAttribute("aria-disabled") === "true" } : null,
      rows: all("li[data-hover-highlight-row]").map((row) => ({
        title: text(row.querySelector("[data-row-title] > a")),
        selected: (row.querySelector("input") as (El & { checked: boolean }) | null)?.checked ?? null,
        status: row.querySelector("[data-issue-status]")!.getAttribute("data-issue-status"),
        circle: row.querySelector("[data-issue-status]")!.getAttribute("aria-label"),
        labels: all("[data-issue-label]", row).map(text),
        changes: all("[data-row-change]", row).map(text),
        unsaved: text(row.querySelector("[data-row-changes]")) || null,
      })),
      menu: all('[role="menu"]:not([hidden]) [role="menuitemcheckbox"], [data-header-button] [role="option"]').map((el) => [choiceName(el), el.getAttribute("aria-checked") ?? el.getAttribute("aria-selected")]),
      report: text(root.querySelector("[data-batch-report] p")) || null,
      failures: all("[data-batch-failure]").map(text),
      focused: dom.document.activeElement?.getAttribute("aria-label") ?? null,
      sent: structuredClone(sent),
      reads: [...reads],
    });
  }
  return views;
}

async function main(): Promise<void> {
  const [rowsJson, hash, only, headerWidth] = process.argv.slice(2);
  if (rowsJson === undefined || hash === undefined) throw new Error("usage: bun issue-filters-render.ts '<rows>' '<hash>' [loaded]");
  GlobalRegistrator.register({ url: `http://127.0.0.1/${hash}` });
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const list = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "issues", "IssueList.tsx");
  const [{ IssueList }, { createRoot }, react] = await Promise.all([import(list), import("react-dom/client"), import("react")]);
  const dom = globalThis as unknown as Dom;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const settle = drawnPage(root);
  if (only?.startsWith("narrow")) layOut(dom, Number(headerWidth));
  const rows = JSON.parse(rowsJson) as Array<Record<string, unknown>>;
  const pins = {
    rows: rows.slice(-1),
    keyOf: (r: Record<string, unknown>) => String(r["id"]),
  };
  if (only === "select") return await printReport(await selecting(dom, root, settle, rows, JSON.parse(headerWidth!) as SelectStep[], IssueList, createRoot));
  createRoot(root).render(react.createElement(IssueList, { rows, actions: react.createElement("button", { type: "button", "aria-label": "New issue" }), ...(only === "open" && { pins }) }));

  const all = (el: El, selector: string) => Array.from(el.querySelectorAll(selector));
  const header = () => root.querySelector("[data-list-header]")!;
  const named = (el: El) => el.getAttribute("aria-label") ?? Array.from(el.children, (child) => child.getAttribute("aria-label")).find((name) => name !== null) ?? "";
  const seenIn = (el: El): string => (el.classList.contains("sr-only") ? "" : el.children.length === 0 ? (el.textContent ?? "") : Array.from((el as unknown as { childNodes: ArrayLike<El & { nodeType: number }> }).childNodes, (node) => (node.nodeType === 1 ? seenIn(node) : (node.textContent ?? ""))).join(""));
  const rowView = (row: El): IssueRowView => {
    const link = row.querySelector("[data-row-title] > a")!;
    const circle = row.querySelector("[data-issue-status]")!;
    const sync = row.querySelector("[data-sync-status]")!;
    const remote = all(row, "[data-row-facts] a")[0];
    const age = row.querySelector("[data-row-facts] time");
    return {
      pinned: row.hasAttribute("data-pinned-row"),
      tone: row.getAttribute("data-hover-highlight-tone"),
      title: link.textContent ?? "",
      href: link.getAttribute("href"),
      labels: all(row, "[data-issue-label]").map((label) => label.textContent ?? ""),
      circle: { status: circle.getAttribute("data-issue-status"), name: circle.getAttribute("aria-label") },
      facts: Array.from(row.querySelector("[data-row-facts]")!.children, (fact) => [named(fact), seenIn(fact)].filter(Boolean).join(" ")),
      seen: Array.from(row.querySelector("[data-row-facts]")!.children, seenIn),
      age: age ? { tooltip: age.getAttribute("title"), said: age.getAttribute("aria-label") } : null,
      sync: { status: sync.getAttribute("data-sync-status"), words: sync.getAttribute("aria-label") ?? sync.textContent ?? "", icons: all(sync, "svg[aria-hidden=true]").length },
      remote: remote
        ? { text: remote.textContent ?? "", href: remote.getAttribute("href"), tooltip: remote.getAttribute("title"), target: remote.getAttribute("target"), leaves: remote.querySelector("svg")?.getAttribute("aria-label") ?? null }
        : null,
      people: Array.from(row.querySelector("[data-row-side]")?.children ?? [], (person) => named(person) || (person.textContent ?? "")),
    };
  };
  const siblingsBefore = (el: El): El[] => (el.previousElementSibling ? [...siblingsBefore(el.previousElementSibling), el.previousElementSibling] : []);
  const sortMenu = () => root.querySelector("[data-sort-menu]")!;
  const moreItems = () => (root.querySelector("[data-more-filters]") ? all(root, "[data-more-filters] [role=menuitem]") : null);
  const listed = () => all(root, "ul:not([data-pinned-rows]) > li[data-hover-highlight-row]");
  const view = (step: string): IssueListView => ({
    step,
    hash: dom.location.hash,
    titles: listed().map((row) => rowView(row).title),
    rows: all(root, "li[data-hover-highlight-row]").map(rowView),
    tables: all(root, "table, [role=table], [role=grid]").length,
    tabs: all(root, "[role=radiogroup] button").map((b) => ({
      text: b.textContent ?? "",
      checked: b.getAttribute("aria-checked"),
      bold: b.classList.contains("font-semibold"),
      highlighted: b.classList.contains("tmb-selected"),
    })),
    subIssues: all(root, "[data-sub-issues]").map((s) => {
      const bar = s.querySelector("[role=progressbar]")!;
      return { digits: s.querySelector("[aria-hidden=true]")?.textContent ?? "", words: bar.getAttribute("aria-label"), now: bar.getAttribute("aria-valuenow"), max: bar.getAttribute("aria-valuemax") };
    }),
    above: siblingsBefore(root.querySelector(".tmb-card")!).filter((el) => !el.classList.contains("sr-only")).length,
    header: all(header(), "[role=search], [role=radiogroup], button[aria-haspopup], a, [data-header-actions] > button").map((el) => (el.getAttribute("role") === "search" ? "search" : el.getAttribute("aria-label")) ?? el.textContent ?? ""),
    chips: all(root, "[data-filter-chip]").length,
    clearFilters: all(header(), "a").filter((a) => a.textContent === "Clear filters").length,
    sort: {
      name: sortMenu().querySelector("button")!.getAttribute("aria-label"),
      value: sortMenu().querySelector("button")!.textContent ?? "",
      items: all(sortMenu(), "[role=option]").map((b) => ({ name: b.textContent ?? "", checked: b.getAttribute("aria-selected") })),
    },
    more: moreItems()?.map((b) => b.textContent ?? "") ?? null,
    openMenu: all(root, "[role=menu]").find((m) => !m.hasAttribute("hidden"))?.getAttribute("aria-label") ?? null,
    focused: dom.document.activeElement?.getAttribute("aria-label") ?? dom.document.activeElement?.textContent ?? null,
    pairs: pairViews(root as unknown as PairEl, () => dom.document.activeElement),
    menus: Object.fromEntries(
      all(root, '[data-filter-menu]:has(> [aria-haspopup="menu"])').map((m) => [
        m.getAttribute("data-filter-menu")!,
        {
          trigger: wordsOf(m.querySelector("button")),
          mark: markIn(m.querySelector("button")),
          fieldIcon: (m.querySelector("[data-trigger-icon]") as unknown as { innerHTML: string } | null)?.innerHTML ?? "",
          name: m.querySelector("button")?.getAttribute("aria-label") ?? null,
          tooltip: m.querySelector("button")?.getAttribute("title") ?? null,
          tour: m.getAttribute("data-tour"),
          items: all(m, "[role=menu] button").map((b) => ({
            name: choiceName(b),
            mark: markIn(b),
            role: b.getAttribute("role"),
            checked: b.getAttribute("aria-checked"),
            checkShown: b.querySelector("[data-menu-mark][data-held=all]") !== null,
          })),
        },
      ]),
    ),
    empty: root.querySelector("[data-scrollspy-skip] h2")?.textContent ?? null,
    emptyDescription: root.querySelector("[data-scrollspy-skip] p")?.textContent ?? null,
    emptyActions: all(root, "[data-scrollspy-skip] a").map((a) => a.textContent ?? ""),
  });
  const click = async (el: El | null | undefined, what: string) => {
    if (!el) throw new Error(`nothing to click: ${what}`);
    el.click();
    await settle();
  };
  const pick = async (key: string, name: string) => {
    if (await pickInPair(root as unknown as PairEl, key, name, settle)) return;
    const menu = root.querySelector(`[data-filter-menu="${key}"]`);
    if (menu?.querySelector("button")?.getAttribute("aria-expanded") !== "true") await click(menu?.querySelector("button"), `${key} filter`);
    await click(all(menu!, "[role=menu] button").find((b) => choiceName(b) === name), `${name} in the ${key} filter`);
    if (menu?.querySelector("button")?.getAttribute("aria-expanded") === "true") await click(menu.querySelector("button"), `${key} filter`);
  };
  const goTo = async (hash: string) => {
    dom.location.hash = hash;
    await settle();
  };

  const press = async (el: El, key: string) => {
    el.dispatchEvent(new dom.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await settle();
  };

  await settle();
  const out: IssueListView[] = [view("loaded")];
  if (only === "loaded") return await printReport(out);
  if (only === "sync") {
    await pick("sync", "Synced");
    out.push(view("sync Synced"));
    return await printReport(out);
  }
  const pairStep = async (step: Parameters<typeof takePairStep>[2]) => {
    takePairStep(root as unknown as PairEl, dom.document.body as unknown as PairEl, step);
    await settle();
  };
  if (only === "pairs") {
    for (const pair of Object.keys(out[0]!.pairs)) {
      await pairStep({ pair, open: true });
      out.push(view(pair));
      await pairStep({ pair, close: "outside" });
    }
    return await printReport(out);
  }
  if (only === "sort") {
    const openSort = () => click(sortMenu().querySelector("button"), "Sort");
    await openSort();
    out[0] = view("loaded");
    for (const { name } of out[0].sort.items) {
      await click(all(sortMenu(), "[role=option]").find((b) => b.textContent === name), `${name} in Sort`);
      await openSort();
      const { hash: address, titles } = view(name);
      await openSort();
      out.push({ ...view(name), hash: address, titles });
    }
    return await printReport(out);
  }
  if (only === "narrow-pair") {
    const pair = "author+assignee";
    const openPair = async () => {
      await click(root.querySelector("[data-more-filters] > button"), "More");
      await click(moreItems()!.find((item) => item.textContent === "Author and assignee"), "Author and assignee in More");
    };
    await openPair();
    out.push(view("opened"));
    await pairStep({ pair, press: "Escape", on: "Author" });
    out.push(view("closed"));
    (dom.document.activeElement as El).blur();
    await click(dom.document.body, "beside the header");
    out.push(view("left"));
    await openPair();
    await click(listed()[0], "a row beside the open pair");
    out.push(view("left by a row"));
    await click(root.querySelector("[data-more-filters] > button"), "More");
    out.push(view("More open"));
    await click(listed()[0], "a row beside More");
    out.push(view("More left by a row"));
    await openPair();
    await pairStep({ pair, turn: "Author", to: "octocat" });
    await pairStep({ pair, close: "outside" });
    await click(dom.document.body, "beside the header");
    out.push(view("chosen"));
    return await printReport(out);
  }
  if (only === "narrow") {
    const focused = () => dom.document.activeElement!;
    const openSync = async () => {
      await press(root.querySelector("[data-more-filters] > button")!, "ArrowDown");
      await press(focused(), "End");
      out.push(view("More open"));
      await click(focused(), "the last filter in More");
      out.push(view("sync open"));
    };
    if (!hash.includes("?")) {
      await openSync();
      await press(focused(), "Escape");
      out.push(view("sync closed"));
      focused().blur();
      await click(dom.document.body, "beside the header");
      out.push(view("sync left"));
      await openSync();
      await press(focused(), "ArrowDown");
      await press(focused(), "Enter");
      out.push(view("sync chosen"));
    }
    return await printReport(out);
  }
  if (only === "open") {
    const row = () => listed()[0]!;
    const acts: Array<[string, () => Promise<void>]> = [
      ["click", () => click(row(), "row")],
      ["Enter", () => press(row(), "Enter")],
      ["Space", () => press(row(), " ")],
      ["another key", () => press(row(), "a")],
      ["Enter on the title", () => press(row().querySelector("[data-row-title] > a")!, "Enter")],
      ["click on the remote link", () => click(row().querySelector("[data-row-facts] a"), "remote link")],
      ["click on the pinned row", () => click(root.querySelector("li[data-pinned-row]"), "pinned row")],
    ];
    const led: OpenedView["led"] = {};
    for (const [act, take] of acts) {
      await goTo(hash);
      await take();
      led[act] = dom.location.hash;
    }
    await goTo(hash);
    const report: OpenedView = { led, view: view("open"), pinButtons: all(root, "button[data-pin]").length, checkboxes: all(root, "input[type=checkbox]").length };
    return await printReport(report);
  }
  await goTo("#/issues?repo=shop&sort=state&order=asc");
  out.push(view("sorted by status"));
  await goTo(hash);
  await pick("label", "ui");
  out.push(view("label ui"));
  const labelled = dom.location.hash;
  await goTo(`${labelled}&label=dashboard`);
  out.push(view("label ui and dashboard"));
  await goTo(labelled);
  await pick("priority", "High");
  out.push(view("priority High"));
  await goTo(`${dom.location.hash}&sort=title&order=asc`);
  out.push(view("sorted by title"));
  await pick("label", "ui");
  out.push(view("label unticked"));
  await pick("priority", "Any priority");
  out.push(view("priority any"));
  await pick("priority", "High");
  const clear = all(header(), "a").find((a) => a.textContent === "Clear filters");
  if (!clear) throw new Error("no Clear filters link");
  dom.location.hash = clear.getAttribute("href")!;
  await settle();
  out.push(view("cleared"));
  await pick("author", "octocat");
  out.push(view("author octocat"));
  await pick("assignee", "No one");
  out.push(view("assignee No one"));
  const tab = (text: string) => all(root, "[role=radiogroup] button").find((b) => b.textContent?.startsWith(text));
  await click(tab("Closed"), "Closed tab");
  out.push(view("Closed tab"));
  await click(tab("Active"), "Active tab");
  out.push(view("Active tab"));
  await click(tab("Open"), "Open tab");
  out.push(view("Open tab"));
  await printReport(out);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.message : error));
    process.exit(1);
  },
);
