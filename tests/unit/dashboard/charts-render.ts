// Drives the chart building blocks in a DOM of its own process, as theme-menu-render.ts does, and
// prints what a user would see as JSON.
//
// Usage: bun charts-render.ts [motion | calm | card]
// motion: the bars' scale on first show, and through a re-render with new data once they have grown.
// calm: the same under reduced motion. card: a ChartCard's menu, table view, focus and CSV download.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type MotionReport = { firstShow: string[]; grown: string[]; afterNewData: string[][] };
export type CardReport = { before: { table: boolean; svg: boolean }; menuItems: string[]; after: { table: boolean; svg: boolean; focus: string | null; caption: string | null; rows: string[][] }; byTokens: { sorts: (string | null)[]; arrow: string; first: (string | null)[] }[]; cues: { wide: string[]; scrolled: string[]; atEnd: string[]; fits: string[] }; csv: string | null; fileName: string | null };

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

const report = mode === "card" ? await card() : await motion();
await act(async () => app.unmount());
await printReport(report);
await GlobalRegistrator.unregister();
process.exit(0);
