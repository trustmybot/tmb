// Drives the chart building blocks in a DOM of its own process, as theme-menu-render.ts does, and
// prints what a user would see as JSON.
//
// Usage: bun charts-render.ts [motion | calm | card | full | rows | scatter]
// motion: the bars' scale on first show, and through a re-render with new data once they have grown.
// calm: the same under reduced motion. card: a ChartCard's menu, table view, focus and CSV download.
// full: a ChartCard's full screen: opening, leaving by Escape and by the button, and the height its chart takes.
// rows: the rows a long bar list draws as the page scrolls, takes the focus and prints.
// scatter: the points a scatter plot's links lie over as the mouse and the keys move and its data changes.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type MotionReport = { firstShow: string[]; grown: string[]; afterNewData: string[][] };
export type CardReport = { before: { table: boolean; svg: boolean }; menuItems: string[]; after: { table: boolean; svg: boolean; focus: string | null; caption: string | null; rows: string[][] }; byTokens: { sorts: (string | null)[]; arrow: string; first: (string | null)[] }[]; cues: { wide: string[]; scrolled: string[]; atEnd: string[]; fits: string[] }; csv: string | null; fileName: string | null };
/** A card with its chart, menu and state: `kept` while it is the node it was at the start. */
export type CardAt = { role: string | null; modal: string | null; name: string | null; button: string | null; focus: string | null; menuOpen: boolean; table: boolean; sorted: string | null; figure: string | null; kept: boolean; places: number; chartHeight: string | null };
export type FullReport = Record<"start" | "opened" | "menuOpen" | "menuClosed" | "left" | "openedAsTable" | "leftAsTable" | "reopened" | "noChart" | "chartBack", CardAt>;
/** The rows drawn, by key, and the transform of each one's bar. */
export type DrawnRows = { keys: string[]; bars: Record<string, string>; height: string | null };
export type RowsReport = { short: string[]; top: DrawnRows; middle: DrawnRows; back: DrawnRows; focused: DrawnRows; focusKept: boolean; printing: number; ungrown: number; printed: number; places: Record<string, string | null>; noStops: string[]; diverging: DrawnRows; tips: Record<"onBar" | "rowGone" | "onLast" | "otherRowGone", string | null> };
/** The link Tab stops at, the link under the mouse, the tooltip shown, and whether the first has the focus. */
export type LinkAt = { stop: string | null; pressed: string | null; tip: string | null; links: number; hasFocus: boolean };
export type ScatterReport = { rest: LinkAt; hovered: LinkAt; overlap: LinkAt; left: LinkAt; pressed: LinkAt; keys: Record<string, LinkAt>; data: Record<"apart" | "shifted" | "hoveredGone" | "hoveredBack" | "focused" | "focusedGone" | "focusedBack", LinkAt>; pointsRedrawn: number; boxReads: number };

const UI = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "ui", "index.ts");
const mode = process.argv[2] ?? "motion";

type El = {
  tagName: string;
  textContent: string | null;
  children: ArrayLike<El> & Iterable<El>;
  style: { transform: string };
  download: string;
  href: string;
  parentElement: El | null;
  getAttribute(name: string): string | null;
  dispatchEvent(event: unknown): boolean;
  click(): void;
  appendChild(child: El): void;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El> & Iterable<El>;
};
type Dom = {
  document: El & { body: El; activeElement: El | null; createElement(tag: string): El };
  HTMLAnchorElement: { prototype: { click(this: El): void } };
  URL: { createObjectURL(blob: Blob): string; revokeObjectURL(url: string): void };
};

GlobalRegistrator.register({ url: "http://127.0.0.1/" });
const dom = globalThis as unknown as Dom;
const document = dom.document;
const win = globalThis as unknown as { matchMedia(q: string): unknown; IS_REACT_ACT_ENVIRONMENT: boolean };
win.matchMedia = (q: string) => ({ matches: mode === "calm" && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
win.IS_REACT_ACT_ENVIRONMENT = true;

const [ui, { createRoot }, react] = await Promise.all([import(UI), import("react-dom/client"), import("react")]);
const { act, createElement } = react;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const root = document.createElement("div");
document.body.appendChild(root);
const app = createRoot(root);

const SERIES = [
  { key: "a", label: "Model A", slot: 0 },
  { key: "b", label: "Model B", slot: 1 },
];
const days = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `d${i}`, label: `Dec ${i + 1}`, values: { a: i + 1, b: 2 } }));
const transforms = () => [...document.querySelectorAll("[data-bar]")].map((g) => g.style.transform || "none");
const column = (categories: ReturnType<typeof days>) => createElement(ui.ColumnChart, { label: "Tokens rise", series: SERIES, categories });

async function motion(): Promise<MotionReport> {
  await act(async () => app.render(column(days(3))));
  const firstShow = transforms();
  await act(async () => sleep(ui.BAR_GROW_MS + ui.BAR_STAGGER_MS * 6 + 300));
  const grown = transforms();
  await act(async () => app.render(column(days(4).map((d) => ({ ...d, values: { a: d.values.a * 3, b: 5 } })))));
  const afterNewData: string[][] = [transforms()];
  for (let i = 0; i < 3; i++) {
    await act(async () => sleep(60));
    afterNewData.push(transforms());
  }
  return { firstShow, grown, afterNewData };
}

/** The sides the open table's edge cue is on, its box given a size, as no layout runs here. */
async function edgeCues(): Promise<CardReport["cues"]> {
  const box = document.querySelector("table")!.parentElement!;
  const at = async (contentWidth: number, scrollLeft: number) => {
    Object.defineProperties(box, { clientWidth: { value: 600, configurable: true }, scrollWidth: { value: contentWidth, configurable: true }, scrollLeft: { value: scrollLeft, configurable: true } });
    await act(async () => void box.dispatchEvent(new Event("scroll")));
    return [...document.querySelectorAll("[data-table-more]")].map((cue) => cue.getAttribute("data-table-more")!);
  };
  return { wide: await at(1000, 0), scrolled: await at(1000, 200), atEnd: await at(1000, 400), fits: await at(600, 0) };
}

async function card(): Promise<CardReport> {
  let csv: string | null = null;
  let fileName: string | null = null;
  const blobs = new Map<string, Blob>();
  dom.URL.createObjectURL = (blob: Blob) => {
    const url = `blob:chart-${blobs.size}`;
    blobs.set(url, blob);
    return url;
  };
  dom.URL.revokeObjectURL = () => {};
  const anchorClick = dom.HTMLAnchorElement.prototype.click;
  let pending: Promise<void> = Promise.resolve();
  dom.HTMLAnchorElement.prototype.click = function (this: El) {
    fileName = this.download;
    pending = blobs.get(this.href)!.text().then((t) => void (csv = t));
  };
  const table = {
    columns: ["Day", "Model", "Tokens"],
    rows: [
      ["Dec 1", 'opus "big", fast', 1200],
      ["Dec 2", "line\nbreak", 300],
    ],
  };
  await act(async () =>
    app.render(createElement(ui.ChartCard, { title: "Tokens per day", subtitle: "by model, last 30 days", table, legend: [{ series: SERIES[0] }] }, column(days(2)))),
  );
  const state = () => ({ table: document.querySelector("table") !== null, svg: document.querySelector("svg[role=group]") !== null });
  const before = state();
  await act(async () => document.querySelector("[aria-haspopup=menu]")!.click());
  const menuItems = [...document.querySelectorAll("[role=menuitem]")].map((b) => b.textContent ?? "");
  await act(async () => document.querySelector("[data-action=toggle-view]")!.click());
  const active = document.activeElement;
  const after = {
    ...state(),
    focus: active?.tagName.toLowerCase() ?? null,
    caption: document.querySelector("caption")?.textContent ?? null,
    rows: [...document.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => c.textContent ?? "")),
  };
  const byTokens = [];
  for (let press = 0; press < 3; press++) {
    await act(async () => document.querySelectorAll("[data-sort-target]")[2]!.click());
    byTokens.push({
      sorts: [...document.querySelectorAll("th")].map((th) => th.getAttribute("aria-sort")),
      arrow: document.querySelectorAll("th")[2]!.querySelector("svg")!.getAttribute("class")!.match(/octicon-arrow-\w+/)![0],
      first: [...document.querySelectorAll("tbody td:first-child")].map((td) => td.textContent),
    });
  }
  const cues = await edgeCues();
  await act(async () => document.querySelector("[aria-haspopup=menu]")!.click());
  await act(async () => document.querySelector("[data-action=download-csv]")!.click());
  await pending;
  dom.HTMLAnchorElement.prototype.click = anchorClick;
  return { before, menuItems, after, byTokens, cues, csv, fileName };
}

/** The window's height and what the card holds beside its chart, as no layout runs here. */
const FULL_PX = 900;
const HEADER_PX = 60;

async function full(): Promise<FullReport> {
  page.Element.prototype.getBoundingClientRect = function (this: El) {
    const height = this.tagName === "HEADER" ? HEADER_PX : Number(this.querySelector("svg[role=group]")?.getAttribute("height") ?? 0);
    return { x: 0, y: 0, top: 0, left: 0, right: 640, bottom: height, width: 640, height };
  };
  const Figures = () => {
    const [figure, pick] = react.useState("tokens");
    return createElement("button", { type: "button", "data-figure": figure, onClick: () => pick("amount") });
  };
  const table = { columns: ["Day", "Tokens"], rows: [["Dec 1", 1200], ["Dec 2", 300]] };
  const show = (more: object = {}) => act(async () => app.render(createElement(ui.ChartCard, { title: "Tokens", subtitle: "per day", table, controls: createElement(Figures), ...more }, column(days(2)))));
  await show();
  const card = document.querySelector("[data-chart-card]")!;
  Object.defineProperty(card, "clientHeight", { value: FULL_PX });
  const button = () => card.querySelector("[data-action=full-screen]");
  const now = (): CardAt => ({
    role: card.getAttribute("role"),
    modal: card.getAttribute("aria-modal"),
    name: document.querySelector(`[id="${card.getAttribute("aria-labelledby")}"]`)?.textContent ?? null,
    button: button()?.getAttribute("aria-label") ?? null,
    focus: document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName.toLowerCase() ?? null,
    menuOpen: card.querySelector("[aria-haspopup=menu]")?.getAttribute("aria-expanded") === "true",
    table: card.querySelector("table") !== null,
    sorted: card.querySelectorAll("th")[1]?.getAttribute("aria-sort") ?? null,
    figure: card.querySelector("[data-figure]")!.getAttribute("data-figure"),
    kept: document.querySelector("[data-chart-card]") === card,
    places: document.querySelectorAll("[data-chart-card-place]").length,
    chartHeight: card.querySelector("svg[role=group]")?.getAttribute("height") ?? null,
  });
  const press = async (selector: string) => {
    const pressed = card.querySelector(selector)! as El & { focus(): void };
    pressed.focus();
    await act(async () => pressed.click());
  };
  const escape = () => act(async () => void document.activeElement!.dispatchEvent(new page.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));

  const start = now();
  await press("[data-action=full-screen]");
  const opened = now();
  await press("[aria-haspopup=menu]");
  const menuOpen = now();
  await escape();
  const menuClosed = now();
  await press("[data-figure]");
  await escape();
  const left = now();
  await press("[aria-haspopup=menu]");
  await press("[data-action=toggle-view]");
  await press("[data-action=full-screen]");
  const openedAsTable = now();
  await press("th:nth-child(2) button");
  await press("[data-action=full-screen]");
  const leftAsTable = now();
  await press("[aria-haspopup=menu]");
  await press("[data-action=toggle-view]");
  await press("[data-action=full-screen]");
  const reopened = now();
  await show({ table: null, state: "empty" });
  const noChart = now();
  await show();
  return { start, opened, menuOpen, menuClosed, left, openedAsTable, leftAsTable, reopened, noChart, chartBack: now() };
}

type Listened = { dispatchEvent(event: unknown): boolean };
type Drawn = { prototype: { getBoundingClientRect(this: El): unknown } };
type EventOf = new (type: string, init: object) => unknown;
const page = globalThis as unknown as Listened & { Element: Drawn; SVGElement: Drawn; MouseEvent: EventOf; KeyboardEvent: EventOf; MutationObserver: new (heard: (changes: { target: El }[]) => void) => { observe(target: unknown, options: object): void } };
const WINDOW_PX = 900;
const ROW_PX = 44;

async function rows(): Promise<RowsReport> {
  let scrolled = 0;
  Object.defineProperty(globalThis, "innerHeight", { value: WINDOW_PX, configurable: true });
  Object.defineProperty(globalThis, "scrollY", { get: () => scrolled, configurable: true });
  page.Element.prototype.getBoundingClientRect = () => ({ top: -scrolled, left: 0, width: 640, height: 0 });
  const list = (count: number, more: object = {}, of: (i: number) => object = () => ({})) => createElement(ui.BarList, { label: "Runs", items: Array.from({ length: count }, (_, i) => ({ key: `r${i}`, label: `row ${i}`, value: count - i, ...of(i) })), ...more });
  const drawnRows = () => [...document.querySelectorAll("[data-item]")];
  const keys = () => drawnRows().map((row) => row.getAttribute("data-item")!);
  const drawn = (): DrawnRows => ({
    keys: keys(),
    bars: Object.fromEntries(drawnRows().map((row) => [row.getAttribute("data-item")!, row.querySelector("[data-bar]")?.style.transform || "none"])),
    height: document.querySelector("svg[role=group]")!.getAttribute("height"),
  });
  const scrollTo = async (y: number) => {
    scrolled = y;
    await act(async () => void page.dispatchEvent(new Event("scroll")));
    await act(async () => sleep(130));
  };
  const show = (element: ReturnType<typeof list>, key: string) => act(async () => app.render(createElement("div", { key }, element)));

  await show(list(60), "short");
  const short = keys();
  await show(list(1000), "long");
  const top = drawn();
  await scrollTo(500 * ROW_PX);
  const middle = drawn();
  await act(async () => sleep(ui.BAR_GROW_MS + ui.BAR_STAGGER_MS * 20 + 300));
  await scrollTo(0);
  await scrollTo(500 * ROW_PX);
  const back = drawn();
  const bar = document.querySelector("[data-item=r500] [tabindex]") as unknown as { focus(): void };
  await act(async () => bar.focus());
  await scrollTo(100 * ROW_PX);
  const focused = drawn();
  const focusKept = document.activeElement === (bar as unknown);
  const places = Object.fromEntries(["r0", "r100", "r500", "r999"].map((key) => [key, document.querySelector(`[data-item=${key}] text`)!.getAttribute("y")]));
  await act(async () => void page.dispatchEvent(new Event("beforeprint")));
  const printing = keys().length;
  const ungrown = Object.entries(drawn().bars).filter(([key, bar]) => Number(key.slice(1)) > 200 && bar !== "none").length;
  await act(async () => void page.dispatchEvent(new Event("afterprint")));
  const printed = keys().length;
  await scrollTo(0);
  const tip = () => document.querySelector("[role=tooltip]")?.textContent ?? null;
  const enter = (key: string) => act(async () => void document.querySelector(`[data-item=${key}] [tabindex]`)!.dispatchEvent(new page.MouseEvent("mouseover", { bubbles: true })));
  await show(list(1000), "tips");
  await enter("r10");
  const onBar = tip();
  await scrollTo(500 * ROW_PX);
  const rowGone = tip();
  await scrollTo(0);
  await enter("r10");
  await enter("r999");
  const onLast = tip();
  await scrollTo(500 * ROW_PX);
  const tips = { onBar, rowGone, onLast, otherRowGone: tip() };
  await scrollTo(0);
  await show(list(1000, {}, (i) => (i > 700 || (i > 300 && i < 400) ? { value: 0 } : {})), "zeros");
  await scrollTo(300 * ROW_PX);
  await act(async () => (document.querySelector("[data-item=r300] [tabindex]") as unknown as { focus(): void }).focus());
  await scrollTo(0);
  const noStops = keys();
  await show(list(1000, { diverging: true }), "diverging");
  return { short, top, middle, back, focused, focusKept, printing, ungrown, printed, places, noStops, diverging: drawn(), tips };
}

async function scatter(): Promise<ScatterReport> {
  let boxReads = 0;
  page.SVGElement.prototype.getBoundingClientRect = () => {
    boxReads++;
    return { left: 100, top: 50, width: 640, height: 318 };
  };
  const point = (key: string, x: number, y: number) => ({ key, label: `Task ${key}`, x, y, group: "ok", href: `#/tasks/${key}`, words: `${x} runs` });
  // b and c stand a little apart, their hit areas over each other.
  const points = [point("a", 1, 10), point("b", 10, 1000), point("c", 10.4, 1000), point("d", 1000, 100)];
  const show = (shown: typeof points) => act(async () => app.render(createElement(ui.ScatterPlot, { label: "Runs", points: shown, groups: [{ key: "ok", label: "ok" }], xLabel: "runs", yLabel: "tokens" })));
  await show(points);
  const plot = document.querySelector("svg[role=group]")!;
  const stop = () => document.querySelector("[data-mark][tabindex='0']")!;
  /** The link drawn last, which lies over any other. */
  const topLink = () => [...document.querySelectorAll("[data-mark]")].at(-1)!;
  const nameOf = (link: El) => (link.getAttribute("aria-label")!.startsWith(`Task ${link.getAttribute("href")!.split("/").at(-1)}: `) ? link.getAttribute("href") : null);
  const now = (): LinkAt => ({ stop: nameOf(stop()), pressed: nameOf(topLink()), tip: document.querySelector("[role=tooltip]")?.textContent ?? null, links: document.querySelectorAll("svg[role=group] a").length, hasFocus: document.activeElement === stop() });
  const placeOf = (key: string) => {
    const [, startX, y] = /^M([\d.]+) ([\d.]+)A/.exec(document.querySelector(`[data-scatter-point=${key}]`)!.getAttribute("d")!)!;
    return { x: Number(startX) + 5, y: Number(y) };
  };
  const mouse = (type: string, x: number, y: number) => act(async () => void plot.dispatchEvent(new page.MouseEvent(type, { bubbles: true, clientX: 100 + x, clientY: 50 + y })));
  const [b, c, d] = [placeOf("b"), placeOf("c"), placeOf("d")];
  let pointsRedrawn = 0;
  const drawnBefore = [...document.querySelectorAll("[data-scatter-point]")];
  new page.MutationObserver((changes) => void (pointsRedrawn += changes.filter(({ target }) => target.getAttribute("data-scatter-point") !== null).length)).observe(drawnBefore[0]!.parentElement, { attributes: true, subtree: true, childList: true });

  const rest = now();
  boxReads = 0;
  await mouse("mousemove", d.x + 7, d.y - 7);
  const hovered = now();
  await mouse("mousemove", (b.x + c.x) / 2, b.y);
  const overlap = now();
  for (let step = 0; step < 20; step++) await mouse("mousemove", b.x - 40 + step, b.y);
  const left = now();
  const reads = boxReads;
  await mouse("mousemove", d.x, d.y);
  await act(async () => void topLink().dispatchEvent(new page.MouseEvent("mousedown", { bubbles: true })));
  await act(async () => (topLink() as unknown as { focus(): void }).focus());
  const pressed = now();
  const keys: Record<string, LinkAt> = {};
  for (const key of ["Home", "ArrowRight", "ArrowDown", "ArrowLeft", "End"]) {
    await act(async () => void stop().dispatchEvent(new page.KeyboardEvent("keydown", { key, bubbles: true })));
    keys[key] = now();
  }
  await act(async () => sleep(0));
  const redrawnByMoves = pointsRedrawn + [...document.querySelectorAll("[data-scatter-point]")].filter((el, i) => el !== drawnBefore[i]).length;

  const [bLeft, cLeft] = [b.x - 8, c.x - 8];
  await mouse("mousemove", (bLeft + cLeft) / 2, b.y);
  const apart = now();
  const more = [point("e", 30, 9000), ...points.map((held) => (held.key === "b" ? { ...held, words: "11 runs" } : held))];
  await show(more);
  const shifted = now();
  await show(more.filter(({ key }) => key !== "b"));
  const hoveredGone = now();
  await show(points);
  const hoveredBack = now();
  await act(async () => void stop().dispatchEvent(new page.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
  const focused = now();
  await show(points.filter(({ key }) => key !== "c"));
  const focusedGone = now();
  await show(points);
  const focusedBack = now();
  return { rest, hovered, overlap, left, pressed, keys, data: { apart, shifted, hoveredGone, hoveredBack, focused, focusedGone, focusedBack }, pointsRedrawn: redrawnByMoves, boxReads: reads };
}

const MODES: Record<string, () => Promise<unknown>> = { card, full, rows, scatter };
const report = await (MODES[mode] ?? motion)();
await act(async () => app.unmount());
await printReport(report);
await GlobalRegistrator.unregister();
process.exit(0);
