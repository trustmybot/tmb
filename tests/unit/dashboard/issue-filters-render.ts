// Renders the Issues page's list in a DOM of its own process, as data-table-render.ts does, at the
// address given, then clicks through it, and prints what a user would see after each step as JSON.
//
// Usage: bun issue-filters-render.ts '<rows as JSON>' '<hash>' [loaded | sync]
// With `loaded` it clicks nothing and prints the first view only. With `sync` it then chooses Synced
// in the Sync filter's menu and prints that view too.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { drawnPage } from "./drawn-page.ts";
import { pairViews, pickInPair, type PairView } from "./filter-pair-driver.ts";

export type IssueListView = {
  step: string;
  hash: string;
  titles: string[];
  tabs: Array<{ text: string; checked: string | null; bold: boolean; outlined: boolean }>;
  subIssues: Array<{ digits: string; words: string | null; now: string | null; max: string | null }>;
  statuses: string[];
  highlightTones: Array<string | null>;
  remotes: Array<{ cell: string; besideTitle: string; href: string | null; tooltip: string | null; target: string | null; leaves: string | null }>;
  syncStatuses: Array<{ status: string | null; word: string; icons: number }>;
  chips: string[];
  clearFilters: boolean;
  selects: number;
  sortWords: boolean;
  headers: Array<{ text: string; hiddenBelow: string | null; tooltip: string | null; ariaSort: string | null; button: boolean }>;
  menus: Record<string, { trigger: string; items: Array<{ name: string; role: string | null; checked: string | null; checkShown: boolean }> }>;
  pairs: Record<string, PairView>;
  empty: string | null;
  emptyDescription: string | null;
  emptyActions: string[];
};

type El = {
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  click(): void;
  dispatchEvent(event: Event): boolean;
  classList: { contains(name: string): boolean };
};
type Dom = { document: { body: { appendChild(child: El): void }; createElement(tag: string): El; activeElement: unknown }; location: { hash: string } };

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
  createRoot(root).render(react.createElement(IssueList, { rows: JSON.parse(rowsJson) }));

  const all = (el: El, selector: string) => Array.from(el.querySelectorAll(selector));
  const bar = () => root.querySelector("[data-filter-bar]")!;
  const view = (step: string): IssueListView => ({
    step,
    hash: dom.location.hash,
    titles: all(root, "tbody tr").map((tr) => all(tr, "td")[all(root, "th").findIndex((th) => th.textContent === "Title")]?.querySelector("a")?.textContent ?? "").filter((t) => t !== ""),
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
    statuses: all(root, "tbody tr").map((tr) => all(tr, "td")[all(root, "th").findIndex((th) => th.textContent === "Status")]?.textContent ?? "").filter((t) => t !== ""),
    highlightTones: all(root, "tbody tr[data-hover-highlight-row]").map((tr) => tr.getAttribute("data-hover-highlight-tone")),
    remotes: all(root, "tbody tr").flatMap((tr) => {
      const cell = all(tr, "td")[all(root, "th").findIndex((th) => th.textContent === "Sync")];
      if (!cell) return [];
      const link = cell.querySelector("a");
      return [
        {
          cell: cell.textContent ?? "",
          besideTitle: tr.querySelector("[data-remote-beside-title]")?.textContent ?? "",
          href: link?.getAttribute("href") ?? null,
          tooltip: link?.getAttribute("title") ?? null,
          target: link?.getAttribute("target") ?? null,
          leaves: link?.querySelector("svg")?.getAttribute("aria-label") ?? null,
        },
      ];
    }),
    syncStatuses: all(root, "tbody td [data-sync-status]").map((s) => ({ status: s.getAttribute("data-sync-status"), word: s.textContent ?? "", icons: all(s, "svg[aria-hidden=true]").length })),
    chips: all(root, "[data-filter-chip]").map((c) => `${c.textContent}|${c.querySelector("button")?.getAttribute("aria-label")}`),
    clearFilters: all(bar(), "a").some((a) => a.textContent === "Clear filters"),
    selects: all(bar(), "select").length,
    sortWords: /\bSort\b/.test(bar().textContent ?? ""),
    headers: all(root, "th").map((th) => ({ text: th.textContent ?? "", hiddenBelow: /@max-\[(\w+)\]:hidden/.exec(th.getAttribute("class") ?? "")?.[1] ?? null, tooltip: th.querySelector("button")?.getAttribute("title") ?? null, ariaSort: th.getAttribute("aria-sort"), button: th.querySelector("button") !== null })),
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
    empty: root.querySelector("tbody h2")?.textContent ?? null,
    emptyDescription: root.querySelector("tbody p")?.textContent ?? null,
    emptyActions: all(root, "tbody a").map((a) => a.textContent ?? ""),
  });
  const click = async (el: El | null | undefined, what: string) => {
    if (!el) throw new Error(`nothing to click: ${what}`);
    el.click();
    await settle();
  };
  const pick = async (key: string, name: string) => {
    if (!(await pickInPair(root, key, name, settle))) throw new Error(`no pair holds ${key}`);
  };
  const header = (text: string) => all(root, "th").find((th) => th.textContent === text)?.querySelector("button");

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
  await click(header("Status"), "Status header");
  out.push(view("sorted by status"));
  await click(header("Opened"), "Opened header");
  await click(header("Opened"), "Opened header again");
  await pick("label", "ui");
  out.push(view("label ui"));
  await pick("priority", "High");
  out.push(view("priority High"));
  await click(header("Title"), "Title header");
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
