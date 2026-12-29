// A long DataTable draws only the rows near the window, over all its rows as searched and sorted, and a list read a
// page at a time loads the next one as its end comes near. happy-dom lays nothing out, so the rows' heights, the
// columns' widths, the window's place on the page and what is in reach are the test's own.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";

setDefaultTimeout(30_000);

const WINDOW_PX = 900;
const HEAD_PX = 40;
const ROW_PX = 37;
const CARD_PX = 1000;

type El = {
  tagName: string;
  textContent: string | null;
  isConnected: boolean;
  children: ArrayLike<El>;
  parentElement: El | null;
  style: { height: string; width: string; tableLayout: string };
  classList: { contains(name: string): boolean };
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  dispatchEvent(event: Event): boolean;
  focus(): void;
  click(): void;
  remove(): void;
};
type Dom = {
  IS_REACT_ACT_ENVIRONMENT: boolean;
  document: { body: El; activeElement: El | null; createElement(tag: string): El };
  HTMLElement: { prototype: { getBoundingClientRect(): unknown } };
  location: { hash: string };
  scrollY: number;
  dispatchEvent(event: Event): boolean;
};
const dom = globalThis as unknown as Dom;

// Non-literal paths keep the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");

let react: typeof import("react");
let query: typeof import("@tanstack/react-query");
let createRoot: (root: El) => { render(node: unknown): void; unmount(): void };
let DataTable: never;
let LoadMoreOnScroll: never;
let Loading: never;
let useApiPages: (path: string, opts: { enabled: boolean }) => { data?: { pages: Array<{ rows: string[] }> }; hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage(): Promise<unknown> };
let drawn: { root: ReturnType<typeof createRoot>; box: El };

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/runs" });
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  react = await import("react");
  query = await import("@tanstack/react-query");
  ({ createRoot } = (await import("react-dom/client")) as never);
  ({ DataTable } = (await import(path.join(WEB, "shared", "DataTable.tsx"))) as { DataTable: never });
  ({ LoadMoreOnScroll } = (await import(path.join(WEB, "shared", "LoadMoreOnScroll.tsx"))) as { LoadMoreOnScroll: never });
  ({ Loading } = (await import(path.join(WEB, "shared", "Loading.tsx"))) as { Loading: never });
  ({ useApiPages } = (await import(path.join(WEB, "api", "index.ts"))) as { useApiPages: typeof useApiPages });
});
beforeEach(() => {
  const box = dom.document.createElement("div");
  dom.document.body.appendChild(box);
  drawn = { root: createRoot(box), box };
});
afterEach(async () => {
  await react.act(async () => drawn.root.unmount());
  drawn.box.remove();
  dom.location.hash = "#/runs";
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const fire = (type: string) => react.act(async () => void dom.dispatchEvent(new Event(type)));

describe("a DataTable", () => {
  /** The text of the widest name drawn sets the first column's width, as a browser's automatic layout does. */
  const PX_PER_CHARACTER = 10;
  let layout: Dom["HTMLElement"]["prototype"]["getBoundingClientRect"];

  const body = () => drawn.box.querySelector("tbody")!;
  const items = () => Array.from(body().children);
  const rowsDrawn = () => items().filter((item) => !item.hasAttribute("data-rows-not-drawn"));
  const shown = () => rowsDrawn().map((row) => row.children[0]!.textContent!);
  const heightOf = (item: El) => (item.hasAttribute("data-rows-not-drawn") ? parseFloat(item.style.height) : ROW_PX);
  const bodyHeight = () => items().reduce((sum, item) => sum + heightOf(item), 0);
  const topOf = (item: El) => HEAD_PX - dom.scrollY + items().slice(0, items().indexOf(item)).reduce((sum, other) => sum + heightOf(other), 0);
  const inWindow = () => items().filter((item) => topOf(item) < WINDOW_PX && topOf(item) + heightOf(item) > 0);
  const columnWidths = () => Array.from(drawn.box.querySelectorAll("th"), (th) => th.style.width);

  beforeEach(() => {
    Object.defineProperty(globalThis, "innerHeight", { value: WINDOW_PX, configurable: true, writable: true });
    Object.defineProperty(globalThis, "scrollY", { value: 0, configurable: true, writable: true });
    Object.defineProperty(globalThis, "scrollBy", { value: ({ top }: { top: number }) => void (dom.scrollY += top), configurable: true, writable: true });
    layout = dom.HTMLElement.prototype.getBoundingClientRect;
    dom.HTMLElement.prototype.getBoundingClientRect = function (this: El) {
      const rect = (top: number, height: number, width: number) => ({ top, height, bottom: top + height, left: 0, right: width, width });
      if (this.tagName === "TBODY") return rect(HEAD_PX - dom.scrollY, bodyHeight(), CARD_PX);
      if (this.tagName === "TR" && this.parentElement?.tagName === "TBODY") return rect(topOf(this), heightOf(this), CARD_PX);
      if (this.tagName === "TH") return rect(0, HEAD_PX, Math.max(...shown().map((name) => name.length)) * PX_PER_CHARACTER);
      return rect(0, 0, 0);
    };
  });
  afterEach(() => {
    dom.HTMLElement.prototype.getBoundingClientRect = layout;
  });

  /** Rows "row 1" to "row <count>", each linking to its own page. */
  const rowsOf = (count: number) => Array.from({ length: count }, (_, at) => ({ name: `row ${at + 1}` }));
  const names = (from: number, to: number) => rowsOf(to).slice(from - 1).map(({ name }) => name);
  const COLUMNS = [{ key: "name", header: "Name", cell: ({ name }: { name: string }) => react.createElement("a", { href: `#/tasks/${name}` }, name) }];
  const draw = (count: number) => react.act(async () => drawn.root.render(react.createElement(DataTable, { rows: rowsOf(count), columns: COLUMNS } as never)));

  const rest = () => react.act(() => new Promise<void>((resolve) => setTimeout(resolve, 130)));
  const scrollTo = async (y: number) => {
    dom.scrollY = y;
    await fire("scroll");
    await rest();
  };
  const press = (selector: string) =>
    react.act(async () => {
      const button = drawn.box.querySelector(selector);
      if (!button) throw new Error(`no ${selector} to press`);
      button.focus();
      button.click();
    });
  const sort = () => press("[data-sort-target]");
  async function search(text: string): Promise<void> {
    if (!drawn.box.querySelector("input")) await press("button[aria-expanded]");
    const input = drawn.box.querySelector("input")!;
    await react.act(async () => {
      // React tracks the value it last set, so the native setter makes the change visible to onChange.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  test("of 5,000 rows draws at most 100 at the start, in the middle and at the end, with none missing from the window", async () => {
    await draw(5000);
    const end = HEAD_PX + 5000 * ROW_PX - WINDOW_PX;
    for (const y of [0, end / 2, end, 0]) {
      await scrollTo(y);
      expect(rowsDrawn().length).toBeLessThanOrEqual(100);
      expect(inWindow().filter((item) => item.hasAttribute("data-rows-not-drawn"))).toEqual([]);
      expect(bodyHeight()).toBeCloseTo(5000 * ROW_PX, 3);
      const first = Math.max(1, Math.floor((y - HEAD_PX) / ROW_PX) + 1);
      expect(inWindow()[0]!.textContent).toBe(`row ${first}`);
    }
    expect(drawn.box.querySelector("button[data-show-more]")).toBeNull();
  });

  test("says how many rows it has and the place of each drawn one, the heading row first", async () => {
    await draw(5000);
    await scrollTo(90_000);
    expect(drawn.box.querySelector("table")!.getAttribute("aria-rowcount")).toBe("5001");
    expect(drawn.box.querySelector("thead tr")!.getAttribute("aria-rowindex")).toBe("1");
    for (const row of rowsDrawn()) expect(row.getAttribute("aria-rowindex")).toBe(String(Number(row.textContent!.slice(4)) + 1));
  });

  test("searches and sorts over the rows that are not drawn", async () => {
    await draw(5000);
    await search("row 4321");
    expect(shown()).toEqual(["row 4321"]);
    await search("");
    expect(shown()[0]).toBe("row 1");
    await sort();
    await sort();
    expect(shown().slice(0, 3)).toEqual(["row 5000", "row 4999", "row 4998"]);
    expect(shown().at(-1)).toBe("row 1");
    expect(rowsDrawn().length).toBeLessThanOrEqual(100);
  });

  test("keeps its columns' widths while it scrolls, and measures them again for another sort", async () => {
    await draw(5000);
    const held = columnWidths();
    // The rows measured are the first 50 and the last, "row 5000".
    expect(held).toEqual(["80px"]);
    expect(drawn.box.querySelector("table")!.style.tableLayout).toBe("fixed");
    await scrollTo(90_000);
    expect(columnWidths()).toEqual(held);
    await search("row 1");
    expect(columnWidths()).toEqual(["80px"]);
    await search("row 10");
    expect(columnWidths()).toEqual(["80px"]);
    await search("row 100");
    expect(columnWidths()).toEqual([""]);
  });

  test("keeps the row with the focus, and its link, wherever the page is scrolled to", async () => {
    await draw(5000);
    const link = rowsDrawn()[4]!.querySelector("a")!;
    await react.act(async () => link.focus());
    await scrollTo(90_000);
    expect(link.isConnected).toBe(true);
    expect(dom.document.activeElement).toBe(link);
    expect(shown().slice(0, 4)).toEqual(["row 1", "row 4", "row 5", "row 6"]);
    expect(rowsDrawn().at(-1)!.querySelector("a")!.getAttribute("href")).toBe("#/tasks/row 5000");
  });

  test("prints every row, and goes back to those near the window after", async () => {
    await draw(300);
    await fire("beforeprint");
    expect(shown()).toEqual(names(1, 300));
    expect(items()).toHaveLength(300);
    await fire("afterprint");
    expect(rowsDrawn().length).toBeLessThanOrEqual(100);
  });

  test("of 50 rows draws them all, holds no width and says nothing of places", async () => {
    await draw(50);
    expect(shown()).toEqual(names(1, 50));
    expect(items()).toHaveLength(50);
    expect(columnWidths()).toEqual([""]);
    expect(drawn.box.querySelector("[aria-rowindex], [aria-rowcount]")).toBeNull();
  });
});

describe("a list read a page at a time", () => {
  const PAGE = 10;
  const TOTAL = 35;
  /** How many rows it takes to push the list's end out of reach. */
  let fills: number;
  /** The offset from which on a read fails; null while each is answered. */
  let failingFrom: number | null;
  /** What an answer waits for. */
  let held: Promise<void> | undefined;
  let asked: number[];
  let observed: Array<() => void>;
  let client: InstanceType<typeof query.QueryClient>;
  const real = { fetch: globalThis.fetch, observer: (globalThis as Record<string, unknown>)["IntersectionObserver"] };

  const listed = () => Array.from(drawn.box.querySelectorAll("li"), (li) => li.textContent);
  const part = () => drawn.box.querySelector("[data-load-more]");
  /** The browser's own pace: each observer still watching says whether the end is in reach. */
  const look = async () => {
    for (let turn = 0; turn < 12; turn++) {
      await react.act(async () => {
        for (const see of [...observed]) see();
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    }
  };

  beforeEach(() => {
    [fills, failingFrom, held, asked, observed] = [0, null, undefined, [], []];
    client = new query.QueryClient();
    class Observer {
      private readonly watch: () => void;
      constructor(see: (entries: Array<{ isIntersecting: boolean }>) => void) {
        this.watch = () => see([{ isIntersecting: listed().length < fills }]);
      }
      observe(): void {
        observed.push(this.watch);
      }
      disconnect(): void {
        observed = observed.filter((watch) => watch !== this.watch);
      }
    }
    const answer = async (input: string) => {
      await held;
      const offset = Number(new URL(input, "http://127.0.0.1").searchParams.get("offset"));
      asked.push(offset);
      if (failingFrom !== null && offset >= failingFrom) return new Response(JSON.stringify({ message: "The record is locked" }), { status: 409 });
      return new Response(JSON.stringify({ rows: Array.from({ length: Math.min(PAGE, TOTAL - offset) }, (_, at) => `row ${offset + at + 1}`), matching: TOTAL }));
    };
    Object.assign(globalThis, { IntersectionObserver: Observer, fetch: answer });
  });
  afterEach(() => {
    client.clear();
    Object.assign(globalThis, { IntersectionObserver: real.observer, fetch: real.fetch });
  });

  const draw = async () => {
    function List() {
      const list = useApiPages("things", { enabled: true });
      return react.createElement(Loading, { q: list } as never, ((data: { pages: Array<{ rows: string[] }> }) => [
        react.createElement("ul", { key: "rows" }, data.pages.flatMap((page) => page.rows).map((row) => react.createElement("li", { key: row }, row))),
        list.hasNextPage && react.createElement(LoadMoreOnScroll, { key: "more", onMore: () => void list.fetchNextPage(), isLoading: list.isFetchingNextPage } as never),
      ]) as never);
    }
    await react.act(async () => drawn.root.render(react.createElement(query.QueryClientProvider, { client }, react.createElement(List))));
    await look();
  };

  test("asks for one page each time its end comes near, and stands no longer after the last", async () => {
    await draw();
    expect([asked, listed().length]).toEqual([[0], PAGE]);
    fills = 11;
    await look();
    expect(asked).toEqual([0, 10]);
    fills = 21;
    await look();
    expect(asked).toEqual([0, 10, 20]);
    fills = 31;
    await look();
    expect([asked, listed().length, part()]).toEqual([[0, 10, 20, 30], TOTAL, null]);
  });

  test("goes on by itself while its pages are too short to fill the window", async () => {
    fills = 25;
    await draw();
    expect([asked, listed().length]).toEqual([[0, 10, 20], 30]);
  });

  test("keeps its rows over a read that failed, says why, and asks again only on Retry", async () => {
    [fills, failingFrom] = [15, PAGE];
    await draw();
    expect([asked, listed().length]).toEqual([[0, 10], PAGE]);
    expect(part()!.querySelector("[role=alert]")!.textContent).toBe("The record is locked");
    failingFrom = null;
    await look();
    expect(asked).toEqual([0, 10]);
    await react.act(async () => part()!.querySelector("button")!.click());
    await look();
    expect([asked, listed().length]).toEqual([[0, 10, 10], 20]);
    expect(part()!.querySelector("[role=alert], button")).toBeNull();
  });

  test("keeps its rows while a refresh after a failed next page runs, and when that fails too", async () => {
    [fills, failingFrom] = [15, PAGE];
    await draw();
    const alerts = () => Array.from(drawn.box.querySelectorAll("[role=alert]"), (alert) => alert.textContent);
    let release = () => {};
    held = new Promise((resolve) => (release = resolve));
    failingFrom = 0;
    let refreshed: Promise<void>;
    await react.act(async () => void (refreshed = client.refetchQueries()));
    await look();
    expect([listed().length, alerts()]).toEqual([PAGE, ["The record is locked"]]);
    await react.act(async () => (release(), await refreshed));
    await look();
    expect([asked, listed().length, alerts()]).toEqual([[0, 10, 0], PAGE, ["The record is locked", "The record is locked"]]);
    [fills, failingFrom] = [0, null];
    await react.act(async () => client.refetchQueries());
    await look();
    expect([listed().length, alerts()]).toEqual([PAGE, []]);
  });

  test("says to a screen reader that rows are on their way", async () => {
    const shows = async (isLoading: boolean) => {
      await react.act(async () => drawn.root.render(react.createElement(LoadMoreOnScroll, { onMore: () => {}, isLoading } as never)));
      return drawn.box.querySelector("[role=status]")!.textContent;
    };
    expect([await shows(false), await shows(true)]).toEqual(["", "Loading more rows"]);
  });
});
