// Renders a list of runs built on the shared rows, whose rows can only be pinned and unpinned, in a DOM of its own process
// as data-table-render.ts does. Its pins are kept by a stand-in for the server, which holds CAP of them. It takes the
// steps given and prints what a user would see after each as JSON.
//
// Usage: bun list-rows-render.ts '<rows as JSON>' '<ids of the pinned rows, newest first, as JSON>' '<steps as JSON>'
// A step presses the head's checkbox, a row (with Shift, or by a key), a button by its name, or a key beside everything.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";
import { drawnPage } from "./drawn-page.ts";

export const CAP = 2;

export type ListedRow = { id: string; title: string; kind: "run" | "remote_check"; href?: string };
export type RowsStep = { box: true } | { row: string; shift?: true; key?: "Enter" | " " } | { press: string } | { key: "Escape" };
export type RowsView = {
  hash: string;
  /** The head's checkbox, by name, and what it says is selected. */
  box: { name: string | null; checked: boolean; mixed: boolean };
  /** The head's buttons by name, one that does nothing in brackets. */
  head: string[];
  count: string | null;
  rows: Array<{ title: string; pinned: boolean; focusable: boolean; checkbox: { name: string | null; checked: boolean; disabled: boolean } | null; changes: string[] }>;
  pinButtonsOnRows: number;
  report: string | null;
  failures: string[];
  failureLinks: number;
  /** The pins and unpins sent so far. */
  sent: string[];
};

type El = {
  textContent: string | null;
  checked: boolean;
  disabled: boolean;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  dispatchEvent(event: Event): boolean;
  click(): void;
};
type Dom = {
  document: { body: El & { appendChild(child: El): void }; createElement(tag: string): El };
  location: { hash: string };
  MouseEvent: new (type: string, init: object) => Event;
  KeyboardEvent: new (type: string, init: object) => Event;
};
type Row = Record<string, unknown>;

async function main(): Promise<void> {
  const [rowsJson, pinnedJson, stepsJson] = process.argv.slice(2);
  if (rowsJson === undefined || pinnedJson === undefined || stepsJson === undefined) throw new Error("usage: bun list-rows-render.ts '<rows>' '<pinned ids>' '<steps>'");
  const rows = JSON.parse(rowsJson) as ListedRow[];
  let pinned = JSON.parse(pinnedJson) as string[];
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/runs" });
  const sent: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const route = String(input).replace(/^.*\/api\//, "");
    if (route === "token") return Response.json({ token: "t" });
    if (route.startsWith("graph/repos")) return Response.json({ repos: [] });
    if (init?.method !== "POST") return Response.json({ cap: CAP, pins: pinned.map((id) => ({ kind: "run", id, repo: null, at: "", row: rows.find((row) => row.id === id) })) });
    const { id } = JSON.parse(String(init.body)) as { id: string };
    const isPin = route.endsWith("/pin");
    sent.push(`${route} ${id}`);
    if (isPin && pinned.length >= CAP) return Response.json({ error: "refused", message: `runs keeps at most ${CAP} pinned rows per repo; unpin one before pinning another` }, { status: 400 });
    pinned = isPin ? [id, ...pinned] : pinned.filter((other) => other !== id);
    return Response.json({});
  }) as typeof fetch;

  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const shared = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "index.ts");
  const [{ ListHeader, ListRows, unpinned, useKeptPlaces, useListQuery, usePinChanging, usePinnedRows, usePinSelecting }, { createRoot }, react, { QueryClient, QueryClientProvider }, { PlayIcon }] = await Promise.all([
    import(shared),
    import("react-dom/client"),
    import("react"),
    import("@tanstack/react-query"),
    import("@primer/octicons-react"),
  ]);
  const SHAPE = { refOf: (row: Row) => ({ kind: String(row["kind"]), id: String(row["id"]) }), canPin: (row: Row) => row["kind"] === "run" };
  const rowOf = (row: Row) => ({ mark: "o", title: react.createElement("a", { href: "#/tasks/t" }, String(row["title"])), facts: "facts", tone: "ok", name: String(row["title"]), href: row["href"] });
  const SORT = { key: "title", desc: false };
  // Without a layout the header keeps as many buttons as the list has filters, and folds the others into More.
  const FILTERS = ["kind", "title"].map((key) => ({ key, label: key, icon: PlayIcon, values: (row: Row) => [String(row[key])] }));
  function Runs() {
    const pins = usePinnedRows("runs", SHAPE);
    const changing = usePinChanging("runs", SHAPE);
    const query = useListQuery(FILTERS, SORT);
    const places = useKeptPlaces({ pinned: pins.rows, listed: unpinned(rows, pins) }, rows, "", changing.collected.changes.size > 0);
    const selecting = usePinSelecting({ changing, pins, canPin: SHAPE.canPin, noun: "run", places, rowOf });
    const header = react.createElement(ListHeader, { list: query, filters: FILTERS, rows, searchLabel: "Search runs", searchPlaceholder: "Search", tabs: null, sort: { choices: [{ name: "Title", sort: SORT }], sort: SORT, columns: [{ key: "title", header: "Title" }] }, ...selecting.header });
    return react.createElement(ListRows, { ...places, header: react.createElement(react.Fragment, null, header, selecting.report), rowOf, selection: selecting.selection, empty: null });
  }

  const dom = globalThis as unknown as Dom;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const client = new QueryClient();
  const settle = drawnPage(root, client);
  createRoot(root as never).render(react.createElement(QueryClientProvider, { client }, react.createElement(Runs)));

  const all = (selector: string, from: El = root) => Array.from(from.querySelectorAll(selector));
  const text = (el: El | null | undefined) => (el?.textContent ?? "").trim();
  const isIdle = (el: El) => el.disabled || el.getAttribute("aria-disabled") === "true";
  const found = (el: El | null | undefined, what: string): El => {
    if (!el) throw new Error(`nothing to press: ${what}`);
    return el;
  };
  const listed = () => all("li[data-hover-highlight-row]");
  const box = () => found(root.querySelector('[data-tour="select-runs"] input'), "the head's checkbox");
  const view = (): RowsView => ({
    hash: dom.location.hash,
    box: { name: box().getAttribute("aria-label"), checked: box().checked, mixed: box().getAttribute("aria-checked") === "mixed" },
    head: all("[data-list-header] button:not([role])").map((el) => (isIdle(el) ? `[${el.getAttribute("aria-label")}]` : String(el.getAttribute("aria-label")))),
    count: root.querySelector("[data-selected-count]") && text(root.querySelector("[data-selected-count]")),
    rows: listed().map((row) => {
      const input = row.querySelector("input");
      return {
        title: text(row.querySelector("[data-row-title]")),
        pinned: row.hasAttribute("data-pinned-row"),
        focusable: row.getAttribute("tabindex") === "0",
        checkbox: input && { name: input.getAttribute("title"), checked: input.checked, disabled: input.disabled },
        changes: all("[data-row-change]", row).map(text),
      };
    }),
    pinButtonsOnRows: listed().flatMap((row) => all("button", row)).length,
    report: text(root.querySelector("[data-batch-report] p")) || null,
    failures: all("[data-batch-failure]").map(text),
    failureLinks: all("[data-batch-failure] a").length,
    sent: [...sent],
  });
  const act = (step: RowsStep): void => {
    if ("box" in step) box().click();
    else if ("press" in step) found(all("[data-list-header] button").find((el) => el.getAttribute("aria-label") === step.press && !isIdle(el)), step.press).click();
    else if ("row" in step) {
      const row = found(listed().find((el) => text(el.querySelector("[data-row-title]")) === step.row), step.row);
      const init = { bubbles: true, cancelable: true, shiftKey: step.shift === true };
      row.dispatchEvent(step.key ? new dom.KeyboardEvent("keydown", { ...init, key: step.key }) : new dom.MouseEvent("click", init));
    } else dom.document.body.dispatchEvent(new dom.KeyboardEvent("keydown", { key: step.key, bubbles: true, cancelable: true }));
  };
  await settle();
  const views = [view()];
  for (const step of JSON.parse(stepsJson) as RowsStep[]) {
    act(step);
    await settle();
    views.push(view());
  }
  await printReport(views);
}

if (import.meta.main) {
  main().then(
    () => process.exit(0),
    (error: unknown) => {
      process.stderr.write(String(error instanceof Error ? error.stack : error));
      process.exit(1);
    },
  );
}
