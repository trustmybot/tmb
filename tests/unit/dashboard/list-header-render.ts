// Draws a list's header in a DOM of its own process, as data-table-render.ts does, with the widths a browser gives its
// parts in each layout, takes the header to every width between two from each of several earlier widths, and prints the layouts it settled on as JSON.
//
// Usage: bun list-header-render.ts '<first width>' '<last width>' '<earlier widths as JSON>'
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

/** By width, the layout settled on from each earlier width in turn, or the error that ended the page. */
export type SettledLayouts = Record<string, string[]>;

type El = {
  className: string;
  children: ArrayLike<El>;
  parentElement: El | null;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  closest(selector: string): El | null;
  querySelector(selector: string): El | null;
  matches(selector: string): boolean;
  remove(): void;
};
type Dom = { document: { body: { appendChild(child: El): void }; createElement(tag: string): El }; HTMLElement: { prototype: object } };

const REM = 16;
const ICON = 24;
const SEARCH = { wide: 95, compact: 30 };
const TABS = { wide: 399, compact: 304 };

let cardWidth = 0;

/** What the classes `px-1` to `px-3` inset an element by at both sides, one of them perhaps in a compact header alone. */
function insetOf(el: El, isCompact: boolean): number {
  const compactOnly = /data-\[list-header=compact\]:px-(\d)/.exec(el.className);
  const always = /(?:^| )px-(\d)/.exec(el.className);
  return 2 * (Number((isCompact && compactOnly ? compactOnly : always)?.[1] ?? 0) / 4) * REM;
}

/** As measured in Chrome under reduced motion: the tabs' glass is drawn wider than the tabs right after the header goes back to one row. */
function widthOf(el: El): number {
  const header = el.closest("[data-list-header]");
  if (!header) return 0;
  const isCompact = header.getAttribute("data-list-header") === "compact";
  const size = isCompact ? "compact" : "wide";
  if (el === header) return cardWidth;
  if (el.parentElement === header) return cardWidth - insetOf(header, isCompact);
  if (el.getAttribute("role") === "search") return SEARCH[size];
  if (el.getAttribute("role") === "radiogroup") return TABS[size] + (header.hasAttribute("data-stacked") ? 0 : 1);
  if (el.parentElement?.className === "tmb-segments" || el.className === "tmb-segments") return TABS[size];
  return el.matches("[data-filter-menu], [data-more-filters], [data-after-filters]") ? ICON : 0;
}

async function main(): Promise<void> {
  const [first, last, earlierJson] = process.argv.slice(2);
  if (first === undefined || last === undefined || earlierJson === undefined) throw new Error("usage: bun list-header-render.ts '<first width>' '<last width>' '<earlier widths>'");
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/pulls" });
  const dom = globalThis as unknown as Dom;
  let resized: Array<() => void> = [];
  Object.assign(globalThis, {
    ResizeObserver: class {
      constructor(private readonly see: () => void) {
        resized.push(see);
      }
      observe(): void {}
      disconnect(): void {
        resized = resized.filter((see) => see !== this.see);
      }
    },
  });
  Object.assign(dom.HTMLElement.prototype, {
    getBoundingClientRect(this: El) {
      const width = widthOf(this);
      return { left: 0, top: 0, right: width, bottom: 0, width, height: 0 };
    },
  });
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ ListHeader }, { SegmentedControl }, { createRoot }, { flushSync }, { createElement }, { StackIcon }] = await Promise.all([
    import(path.join(web, "shared", "index.ts")),
    import(path.join(web, "views", "code", "index.ts")),
    import("react-dom/client"),
    import("react-dom"),
    import("react"),
    import("@primer/octicons-react"),
  ]);
  const SORT = { key: "title", desc: false };
  const filters = ["kind", "state", "author", "link"].map((key) => ({ key, label: key, icon: StackIcon, values: () => [] }));
  const list = { search: "", setSearch() {}, setValues() {}, setChoices() {}, setSort() {}, choice: {}, narrowing: [], active: false };
  const tabs = createElement(SegmentedControl, { label: "Tabs", segments: [{ value: "open", label: "Open" }], value: "open", onChange() {} });
  const header = createElement(ListHeader, { list, filters, rows: [], searchLabel: "Search", searchPlaceholder: "", tabs, sort: { choices: [{ name: "Title", sort: SORT }], sort: SORT, columns: [] } });

  /** The layout the header has at `width` after it was drawn at `earlier`. */
  const settledAt = (width: number, earlier: number): string => {
    const place = dom.document.createElement("div");
    dom.document.body.appendChild(place);
    let failure: unknown = null;
    const root = createRoot(place as never, { onUncaughtError: (error) => void (failure = error) });
    try {
      cardWidth = earlier;
      flushSync(() => root.render(header));
      cardWidth = width;
      for (const see of [...resized]) see();
      const drawn = place.querySelector("[data-list-header]");
      if (failure || !drawn) return String(failure ?? "no header").slice(0, 80);
      const shown = Array.from(drawn.querySelector("[data-button-group]")!.children).filter((el) => el.hasAttribute("data-filter-menu")).length;
      return `${drawn.getAttribute("data-list-header") || "wide"}, ${drawn.hasAttribute("data-stacked") ? "two rows" : "one row"}, ${shown} filters`;
    } catch (error) {
      return String(error).slice(0, 80);
    } finally {
      root.unmount();
      place.remove();
    }
  };
  const earlierWidths = JSON.parse(earlierJson) as number[];
  const settled: SettledLayouts = {};
  for (let width = Number(first); width <= Number(last); width += 1) settled[width] = [width, ...earlierWidths].map((earlier) => settledAt(width, earlier));
  await printReport(settled);
}

if (import.meta.main) await main();
