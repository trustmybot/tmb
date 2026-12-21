// Drives the chart building blocks in a DOM of its own process, as theme-menu-render.ts does, and
// prints what a user would see as JSON.
//
// Usage: bun charts-render.ts [motion | calm | card]
// motion: the bars' scale on first show, and through a re-render with new data once they have grown.
// calm: the same under reduced motion. card: a ChartCard's menu, table view, focus and CSV download.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type MotionReport = { firstShow: string[]; grown: string[]; afterNewData: string[][] };
export type CardReport = { before: { table: boolean; svg: boolean }; menuItems: string[]; after: { table: boolean; svg: boolean; focus: string | null; caption: string | null; rows: string[][] }; csv: string | null; fileName: string | null };

const UI = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "ui", "index.ts");
const mode = process.argv[2] ?? "motion";

GlobalRegistrator.register({ url: "http://127.0.0.1/" });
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
  { key: "a", label: "Model A" },
  { key: "b", label: "Model B" },
];
const days = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `d${i}`, label: `Dec ${i + 1}`, values: { a: i + 1, b: 2 } }));
const transforms = () => [...document.querySelectorAll("[data-bar]")].map((g) => (g as HTMLElement).style.transform || "none");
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

async function card(): Promise<CardReport> {
  let csv: string | null = null;
  let fileName: string | null = null;
  const blobs = new Map<string, Blob>();
  URL.createObjectURL = (blob: Blob) => {
    const url = `blob:chart-${blobs.size}`;
    blobs.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = () => {};
  const anchorClick = HTMLAnchorElement.prototype.click;
  let pending: Promise<void> = Promise.resolve();
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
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
  const state = () => ({ table: document.querySelector("table") !== null, svg: document.querySelector("svg[role=img]") !== null });
  const before = state();
  await act(async () => (document.querySelector("[aria-haspopup=menu]") as HTMLElement).click());
  const menuItems = [...document.querySelectorAll("[role=menuitem]")].map((b) => b.textContent ?? "");
  await act(async () => (document.querySelector("[data-action=toggle-view]") as HTMLElement).click());
  const active = document.activeElement;
  const after = {
    ...state(),
    focus: active?.tagName.toLowerCase() ?? null,
    caption: document.querySelector("caption")?.textContent ?? null,
    rows: [...document.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => c.textContent ?? "")),
  };
  await act(async () => (document.querySelector("[aria-haspopup=menu]") as HTMLElement).click());
  await act(async () => (document.querySelector("[data-action=download-csv]") as HTMLElement).click());
  await pending;
  HTMLAnchorElement.prototype.click = anchorClick;
  return { before, menuItems, after, csv, fileName };
}

const report = mode === "card" ? await card() : await motion();
await act(async () => app.unmount());
process.stdout.write(JSON.stringify(report));
await GlobalRegistrator.unregister();
process.exit(0);
