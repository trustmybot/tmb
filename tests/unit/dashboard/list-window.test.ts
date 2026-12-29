// A long list draws the rows near the window alone, each at its place on a page as long as with every row; what a reader
// or a selection does with the list goes on over the rows that are not drawn. happy-dom lays nothing out, so the rows'
// heights and the window's place on the page are the test's own.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";

setDefaultTimeout(30_000);

const SHARED = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "rows");
const WINDOW_PX = 900;
const WIDTH_PX = 1000;

type Row = { id: string };
type El = {
  tagName: string;
  children: ArrayLike<El>;
  parentElement: El | null;
  style: { height: string };
  textContent: string | null;
  checked: boolean;
  isConnected: boolean;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  dispatchEvent(event: unknown): boolean;
  focus(): void;
  remove(): void;
};
type Dom = {
  document: { body: El & { appendChild(child: El): void }; createElement(tag: string): El; activeElement: El | null };
  HTMLElement: { prototype: { getBoundingClientRect(): unknown } };
  Event: new (type: string) => unknown;
  MouseEvent: new (type: string, init: object) => unknown;
  dispatchEvent(event: unknown): boolean;
  scrollY: number;
  innerHeight: number;
  IS_REACT_ACT_ENVIRONMENT: boolean;
};
type Span = readonly [number, number];
type Rows = {
  DRAWN_WHOLE: number;
  spanBetween(tops: Float64Array, from: number, to: number): Span;
  drawnSpans(count: number, inView: Span, focused: number): Span[];
  isPassing(from: { y: number; at: number }, to: { y: number; at: number }, windowHeight: number): boolean;
};
const dom = globalThis as unknown as Dom;

let rowsInView: Rows;
let react: typeof import("react");
let createRoot: (root: never) => { render(node: unknown): void; unmount(): void };
let ListRows: never;
let useSelection: () => { isOn: boolean; ids: ReadonlySet<string>; press: unknown; set(ids: Iterable<string>): void };

beforeAll(async () => {
  // Before the window, which the motion library would remember for the test files after this one.
  rowsInView = (await import(path.join(SHARED, "RowsInView.tsx"))) as Rows;
  ({ ListRows } = (await import(path.join(SHARED, "ListRows.tsx"))) as { ListRows: never });
  ({ useSelection } = await import(path.join(SHARED, "selection.ts")));
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/tasks" });
  react = await import("react");
  ({ createRoot } = (await import("react-dom/client")) as never);
});
afterAll(() => GlobalRegistrator.unregister());

/** The height of a row, which no two neighbours share. */
const heightOf = (id: string) => 50 + (Number(id.slice(1)) % 5) * 20;
const rowsOf = (count: number): Row[] => Array.from({ length: count }, (_, i) => ({ id: `r${i}` }));

describe("the rows to draw", () => {
  const tops = Float64Array.from({ length: 101 }, (_, i) => i * 50);

  test("are whole blocks around the part of the list in view, never past its ends, and never none", () => {
    const [from, to] = rowsInView.spanBetween(tops, 1010, 1990);
    expect([from <= 20, to >= 40, to - from <= 30]).toEqual([true, true, true]);
    expect(rowsInView.spanBetween(tops, -900, -10)[0]).toBe(0);
    const [last, end] = rowsInView.spanBetween(tops, 90_000, 91_000);
    expect([last < 100, end]).toEqual([true, 100]);
  });

  test("always hold the first, the last and the focused row with its neighbours, in order and each once", () => {
    expect(rowsInView.drawnSpans(100, [40, 60], -1)).toEqual([[0, 1], [40, 60], [99, 100]]);
    expect(rowsInView.drawnSpans(100, [40, 60], 10)).toEqual([[0, 1], [9, 12], [40, 60], [99, 100]]);
    expect(rowsInView.drawnSpans(100, [0, 20], 20)).toEqual([[0, 22], [99, 100]]);
  });

  test("wait while the page only passes them, and not after a jump or at a pace a reader can follow", () => {
    const from = { y: 0, at: 1000 };
    expect(rowsInView.isPassing(from, { y: 900, at: 1016 }, WINDOW_PX)).toBe(true);
    expect(rowsInView.isPassing(from, { y: 9000, at: 1250 }, WINDOW_PX)).toBe(true);
    expect(rowsInView.isPassing(from, { y: 100, at: 1016 }, WINDOW_PX)).toBe(false);
    expect(rowsInView.isPassing(from, { y: 50_000, at: 2000 }, WINDOW_PX)).toBe(false);
  });
});

describe("a list on the page", () => {
  let root: ReturnType<typeof createRoot>;
  let box: El;
  let selected: ReadonlySet<string>;
  let selectAll: () => void;
  let layout: Dom["HTMLElement"]["prototype"]["getBoundingClientRect"];

  const list = () => box.querySelector("ul")!;
  const items = () => Array.from(list().children);
  const drawn = () => items().filter((item) => !item.hasAttribute("data-rows-not-drawn"));
  const names = () => drawn().map((item) => item.querySelector("[data-row-title]")!.textContent!);
  const itemOf = (id: string) => drawn().find((item) => item.querySelector("[data-row-title]")!.textContent === id);
  const heightOfItem = (item: El) => (item.hasAttribute("data-rows-not-drawn") ? parseFloat(item.style.height) : heightOf(item.querySelector("[data-row-title]")!.textContent!));
  const topOf = (item: El) => items().slice(0, items().indexOf(item)).reduce((sum, other) => sum + heightOfItem(other), 0) - dom.scrollY;
  const pageHeight = () => items().reduce((sum, item) => sum + heightOfItem(item), 0);

  const rest = () => react.act(() => new Promise<void>((resolve) => setTimeout(resolve, 130)));
  const scrollTo = async (y: number) => {
    dom.scrollY = y;
    await react.act(async () => void dom.dispatchEvent(new dom.Event("scroll")));
    await rest();
  };
  /** The place on the page where row `id` truly starts, with every row above it at its own height. */
  const placeOf = (id: string) => rowsOf(Number(id.slice(1))).reduce((sum, row) => sum + heightOf(row.id), 0);

  const show = async (rows: Row[], isSelecting = false) => {
    function Page() {
      const { ids, press, set } = useSelection();
      selected = ids;
      selectAll = () => set(rows.map((row) => row.id));
      return react.createElement(ListRows, {
        pinned: [],
        listed: rows,
        empty: null,
        rowOf: (row: Row) => ({ mark: null, title: react.createElement("a", { href: `#/tasks/${row.id}` }, row.id), facts: null, side: null, tone: "ok", name: row.id, href: `#/tasks/${row.id}` }),
        selection: isSelecting ? { ids, press, isBusy: false, whyNot: () => null, waitingOn: () => [] } : null,
      });
    }
    await react.act(async () => root.render(react.createElement(Page)));
  };

  beforeEach(() => {
    dom.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, "innerHeight", { value: WINDOW_PX, configurable: true, writable: true });
    Object.defineProperty(globalThis, "scrollY", { value: 0, configurable: true, writable: true });
    Object.defineProperty(globalThis, "scrollBy", { value: ({ top }: { top: number }) => void (dom.scrollY += top), configurable: true, writable: true });
    layout = dom.HTMLElement.prototype.getBoundingClientRect;
    dom.HTMLElement.prototype.getBoundingClientRect = function (this: El) {
      const isRow = this.tagName === "LI" && this.parentElement === list();
      const [top, height] = this === list() ? [-dom.scrollY, pageHeight()] : isRow ? [topOf(this), heightOfItem(this)] : [0, 0];
      return { top, height, bottom: top + height, left: 0, right: WIDTH_PX, width: WIDTH_PX };
    };
    box = dom.document.createElement("div");
    dom.document.body.appendChild(box);
    root = createRoot(box as never);
  });
  afterEach(async () => {
    await react.act(async () => root.unmount());
    dom.HTMLElement.prototype.getBoundingClientRect = layout;
    box.remove();
  });

  test("a short list is drawn whole and says nothing of places", async () => {
    const rows = rowsOf(rowsInView.DRAWN_WHOLE);
    await show(rows);
    expect(names()).toEqual(rows.map((row) => row.id));
    expect(items()).toHaveLength(rows.length);
    expect(drawn().every((item) => !item.hasAttribute("aria-posinset"))).toBe(true);
  });

  test("a long list draws a bounded number of rows at every place, each saying its own place among all", async () => {
    await show(rowsOf(2000));
    for (const y of [0, 30_000, 90_000, 179_000, 12_000, 0]) {
      await scrollTo(y);
      expect(drawn().length).toBeLessThan(70);
      for (const item of drawn()) {
        const id = item.querySelector("[data-row-title]")!.textContent!;
        expect([item.getAttribute("aria-posinset"), item.getAttribute("aria-setsize")]).toEqual([String(Number(id.slice(1)) + 1), "2000"]);
      }
      const inView = items().filter((item) => topOf(item) < WINDOW_PX && topOf(item) + heightOfItem(item) > 0);
      expect(inView.filter((item) => item.hasAttribute("data-rows-not-drawn"))).toEqual([]);
    }
  });

  test("rows of their own heights keep the page as long as with every row once they have been drawn", async () => {
    const rows = rowsOf(200);
    await show(rows);
    for (let y = 0; y < placeOf("r200"); y += 400) await scrollTo(y);
    expect(pageHeight()).toBe(placeOf("r200"));
    await scrollTo(placeOf("r100"));
    expect(topOf(itemOf("r100")!)).toBe(0);
    await scrollTo(0);
    expect([pageHeight(), names()[0]]).toEqual([placeOf("r200"), "r0"]);
  });

  test("the row at the top of the window stays where it is while the rows above it take their true height", async () => {
    await show(rowsOf(1000));
    await scrollTo(50_000);
    const inWindow = () => drawn().find((item) => topOf(item) + heightOfItem(item) > 0)!;
    for (let step = 0; step < 40; step++) {
      const [row, before] = [inWindow(), topOf(inWindow())];
      await scrollTo(dom.scrollY - 300);
      expect(topOf(row)).toBeCloseTo(before + 300, 0);
    }
  });

  test("the row with the focus stays drawn with its neighbours, and keeps the focus, wherever the page is", async () => {
    await show(rowsOf(1000));
    const focused = itemOf("r5")!;
    await react.act(async () => focused.focus());
    await scrollTo(50_000);
    expect(focused.isConnected).toBe(true);
    expect(dom.document.activeElement).toBe(focused);
    expect(names().slice(0, 4)).toEqual(["r0", "r4", "r5", "r6"]);
  });

  test("a Shift range and select all take the rows that are not drawn", async () => {
    await show(rowsOf(1000), true);
    const press = (id: string, shiftKey: boolean) => react.act(async () => void itemOf(id)!.dispatchEvent(new dom.MouseEvent("click", { bubbles: true, shiftKey })));
    await press("r3", false);
    await scrollTo(60_000);
    const far = names()[Math.floor(names().length / 2)]!;
    await press(far, true);
    expect(selected.size).toBe(Number(far.slice(1)) - 3 + 1);
    expect([itemOf(far)!.querySelector("input")!.checked, itemOf("r0")!.querySelector("input")!.checked]).toEqual([true, false]);
    await react.act(async () => selectAll());
    expect(selected.size).toBe(1000);
    await scrollTo(20_000);
    expect(drawn().every((item) => item.querySelector("input")!.checked)).toBe(true);
  });

  test("every row is drawn for paper, and only those near the window after it", async () => {
    await show(rowsOf(300));
    await react.act(async () => void dom.dispatchEvent(new dom.Event("beforeprint")));
    expect(names()).toHaveLength(300);
    await react.act(async () => void dom.dispatchEvent(new dom.Event("afterprint")));
    expect(names().length).toBeLessThan(70);
  });
});
