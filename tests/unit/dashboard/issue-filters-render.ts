// Renders the Issues page's list in a DOM of its own process, as data-table-render.ts does, at the
// address given, then clicks through it, and prints what a user would see after each step as JSON.
//
// Usage: bun issue-filters-render.ts '<rows as JSON>' '<hash>' [loaded | sync | open]
// With `loaded` it clicks nothing and prints the first view only. With `sync` it then chooses Synced
// in the Sync filter's menu and prints that view too. With `open` it pins the last row, then presses
// and clicks a row and what is on it, and prints where each led.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { drawnPage } from "./drawn-page.ts";
import { pairViews, pickInPair, type PairView } from "./filter-pair-driver.ts";

export type IssueRowView = {
  pinned: boolean;
  tone: string | null;
  title: string;
  href: string | null;
  labels: string[];
  circle: { status: string | null; name: string | null };
  /** The second line's parts in order, each by its words, or by its name where it is an icon alone. */
  facts: string[];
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
  tabs: Array<{ text: string; checked: string | null; bold: boolean; outlined: boolean }>;
  subIssues: Array<{ digits: string; words: string | null; now: string | null; max: string | null }>;
  chips: string[];
  clearFilters: boolean;
  selects: number;
  sortWords: boolean;
  menus: Record<string, { trigger: string; items: Array<{ name: string; role: string | null; checked: string | null; checkShown: boolean }> }>;
  pairs: Record<string, PairView>;
  empty: string | null;
  emptyDescription: string | null;
  emptyActions: string[];
};
/** Where the address stood after each act on a list with a pinned row, what the pin buttons asked for, and the names under Pinned. */
export type OpenedView = { led: Record<string, string>; toggled: Array<{ id: unknown; pinned: boolean }>; view: IssueListView; error: string | null };

type El = {
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  click(): void;
  dispatchEvent(event: Event): boolean;
  classList: { contains(name: string): boolean };
  children: ArrayLike<El>;
  hasAttribute(name: string): boolean;
};
type Dom = { document: { body: { appendChild(child: El): void }; createElement(tag: string): El; activeElement: unknown }; location: { hash: string }; KeyboardEvent: new (type: string, init: object) => Event };

async function main(): Promise<void> {
  const [rowsJson, hash, only] = process.argv.slice(2);
  if (rowsJson === undefined || hash === undefined) throw new Error("usage: bun issue-filters-render.ts '<rows>' '<hash>' [loaded]");
  GlobalRegistrator.register({ url: `http://127.0.0.1/${hash}` });
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const list = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "issues", "IssueList.tsx");
  const [{ IssueList }, { createRoot }, react] = await Promise.all([import(list), import("react-dom/client"), import("react")]);
  const dom = globalThis as unknown as Dom;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const settle = drawnPage(root);
  const rows = JSON.parse(rowsJson) as Array<Record<string, unknown>>;
  const toggled: OpenedView["toggled"] = [];
  const pins = {
    rows: rows.slice(-1),
    keyOf: (r: Record<string, unknown>) => String(r["id"]),
    nameOf: (r: Record<string, unknown>) => String(r["title"]),
    toggle: (r: Record<string, unknown>, pinned: boolean) => toggled.push({ id: r["id"], pinned }),
    busy: false,
    error: "issues keeps at most 3 pinned rows",
  };
  createRoot(root).render(react.createElement(IssueList, { rows, ...(only === "open" && { pins }) }));

  const all = (el: El, selector: string) => Array.from(el.querySelectorAll(selector));
  const bar = () => root.querySelector("[data-filter-bar]")!;
  const named = (el: El) => el.getAttribute("aria-label") ?? Array.from(el.children, (child) => child.getAttribute("aria-label")).find((name) => name !== null) ?? "";
  const rowView = (row: El): IssueRowView => {
    const link = row.querySelector("[data-issue-title] > a")!;
    const circle = row.querySelector("[data-issue-status]")!;
    const sync = row.querySelector("[data-sync-status]")!;
    const remote = all(row, "[data-issue-facts] a")[0];
    return {
      pinned: row.hasAttribute("data-pinned-row"),
      tone: row.getAttribute("data-hover-highlight-tone"),
      title: link.textContent ?? "",
      href: link.getAttribute("href"),
      labels: all(row, "[data-issue-label]").map((label) => label.textContent ?? ""),
      circle: { status: circle.getAttribute("data-issue-status"), name: circle.getAttribute("aria-label") },
      facts: Array.from(row.querySelector("[data-issue-facts]")!.children, (fact) => [named(fact), fact.textContent].filter(Boolean).join(" ")),
      sync: { status: sync.getAttribute("data-sync-status"), words: sync.getAttribute("aria-label") ?? sync.textContent ?? "", icons: all(sync, "svg[aria-hidden=true]").length },
      remote: remote
        ? { text: remote.textContent ?? "", href: remote.getAttribute("href"), tooltip: remote.getAttribute("title"), target: remote.getAttribute("target"), leaves: remote.querySelector("svg")?.getAttribute("aria-label") ?? null }
        : null,
      people: Array.from(row.querySelector("[data-issue-people]")?.children ?? [], (person) => named(person) || (person.textContent ?? "")),
    };
  };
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
      outlined: b.classList.contains("tmb-selected"),
    })),
    subIssues: all(root, "[data-sub-issues]").map((s) => {
      const bar = s.querySelector("[role=progressbar]")!;
      return { digits: s.querySelector("[aria-hidden=true]")?.textContent ?? "", words: bar.getAttribute("aria-label"), now: bar.getAttribute("aria-valuenow"), max: bar.getAttribute("aria-valuemax") };
    }),
    chips: all(root, "[data-filter-chip]").map((c) => `${c.textContent}|${c.querySelector("button")?.getAttribute("aria-label")}`),
    clearFilters: all(bar(), "a").some((a) => a.textContent === "Clear filters"),
    selects: all(bar(), "select").length,
    sortWords: /\bSort\b/.test(bar().textContent ?? ""),
    menus: Object.fromEntries(
      all(root, "[data-filter-menu]").map((m) => [
        m.getAttribute("data-filter-menu")!,
        {
          trigger: m.querySelector("button")?.textContent ?? "",
          items: all(m, "[role=menu] button").map((b) => ({
            name: all(b, "span")[0]?.textContent ?? "",
            role: b.getAttribute("role"),
            checked: b.getAttribute("aria-checked"),
            checkShown: !(b.querySelector("svg")?.classList.contains("invisible") ?? true),
          })),
        },
      ]),
    ),
    pairs: pairViews(root, () => dom.document.activeElement),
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
    if (!(await pickInPair(root, key, name, settle))) throw new Error(`no pair holds ${key}`);
  };
  const goTo = async (hash: string) => {
    dom.location.hash = hash;
    await settle();
  };

  await settle();
  const out: IssueListView[] = [view("loaded")];
  if (only === "loaded") return void process.stdout.write(JSON.stringify(out));
  if (only === "sync") {
    const menu = root.querySelector('[data-filter-menu="sync"]');
    await click(menu?.querySelector("button"), "Sync filter");
    await click(all(menu!, "[role=menu] button").find((b) => all(b, "span")[0]?.textContent === "Synced"), "Synced in the Sync filter");
    out.push(view("sync Synced"));
    return void process.stdout.write(JSON.stringify(out));
  }
  if (only === "open") {
    const row = () => listed()[0]!;
    const press = async (el: El, key: string) => {
      el.dispatchEvent(new dom.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      await settle();
    };
    const pin = () => row().querySelector("button[data-pin]")!;
    const acts: Array<[string, () => Promise<void>]> = [
      ["click", () => click(row(), "row")],
      ["Enter", () => press(row(), "Enter")],
      ["Space", () => press(row(), " ")],
      ["another key", () => press(row(), "a")],
      ["click on the pin", () => click(pin(), "pin")],
      ["Enter on the pin", () => press(pin(), "Enter")],
      ["Enter on the title", () => press(row().querySelector("[data-issue-title] > a")!, "Enter")],
      ["click on the remote link", () => click(row().querySelector("[data-issue-facts] a"), "remote link")],
      ["click on the pinned row", () => click(root.querySelector("li[data-pinned-row]"), "pinned row")],
    ];
    const led: OpenedView["led"] = {};
    for (const [act, take] of acts) {
      await goTo(hash);
      await take();
      led[act] = dom.location.hash;
    }
    await goTo(hash);
    const report: OpenedView = { led, toggled, view: view("open"), error: root.querySelector("[role=alert]")?.textContent ?? null };
    return void process.stdout.write(JSON.stringify(report));
  }
  await goTo("#/issues?repo=shop&sort=state&order=asc");
  out.push(view("sorted by status"));
  await goTo(hash);
  await pick("label", "ui");
  out.push(view("label ui"));
  await pick("priority", "High");
  out.push(view("priority High"));
  await goTo(`${dom.location.hash}&sort=title&order=asc`);
  out.push(view("sorted by title"));
  await click(root.querySelector("[data-filter-chip] button"), "first chip");
  out.push(view("first chip removed"));
  const clear = all(bar(), "a").find((a) => a.textContent === "Clear filters");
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
  process.stdout.write(JSON.stringify(out));
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.message : error));
    process.exit(1);
  },
);
