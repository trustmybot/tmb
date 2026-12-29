// Renders the scrollspy navigation beside a page of headings in a DOM of its own process, as theme-menu-render.ts
// does, with the page's height, scroll and heading positions stubbed, and prints what a user would meet
// as JSON: the scrollspy's landmark, its ticks, the current one, and where a click on a tick scrolls to.
//
// Usage: bun scrollspy-nav-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type Tick = { name: string | null; current: string | null; label: string; href: string | null };
export type ScrollspyView = { nav: string | null; ticks: Tick[]; rootMarked: boolean; progress: string | null };
export type ScrollspyReport = {
  scrolled: ScrollspyView;
  top: ScrollspyView;
  end: ScrollspyView;
  jump: { top: number; behavior: string } | null;
  calmJump: { top: number; behavior: string } | null;
  added: ScrollspyView;
  oneHeading: ScrollspyView;
  noScroll: ScrollspyView;
  list: ScrollspyView;
  /** The same list drawn as list items instead of a table's rows. */
  itemList: ScrollspyView;
  listJump: { top: number; behavior: string } | null;
};

type Rect = { top: number; bottom: number; left: number; right: number; width: number; height: number };
type El = {
  textContent: string | null;
  style: { getPropertyValue(name: string): string };
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  remove(): void;
  click(): void;
  getBoundingClientRect(): Rect;
};
type ScrollOptions = { top?: number; behavior?: string };
type Win = {
  scrollTo: (options: ScrollOptions) => void;
  matchMedia: (query: string) => { matches: boolean; media: string; addEventListener(): void; removeEventListener(): void };
  dispatchEvent(event: unknown): boolean;
};
type Doc = { documentElement: El; body: El; createElement(tag: string): El; querySelector(selector: string): El | null; querySelectorAll(selector: string): ArrayLike<El> };
type Dom = { IS_REACT_ACT_ENVIRONMENT?: boolean; window: Win; document: Doc; Event: new (type: string) => unknown };

const VIEWPORT = 800;
const PAGE = 3000;

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/overview", width: 1440, height: VIEWPORT });
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ scrollspyStops, ScrollspyNav }, { createRoot }, react] = await Promise.all([import(path.join(web, "ui", "index.ts")), import("react-dom/client"), import("react")]);
  const { act, createElement, useRef } = react;
  const dom = globalThis as unknown as Dom;
  const { window, document } = dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;

  let pageHeight = PAGE;
  let scrollY = 0;
  let reduced = false;
  const scrolls: { top: number; behavior: string }[] = [];
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => pageHeight });
  Object.defineProperty(window, "innerHeight", { configurable: true, get: () => VIEWPORT });
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => scrollY });
  window.scrollTo = (options) => {
    scrolls.push({ top: options.top ?? 0, behavior: options.behavior ?? "auto" });
  };
  window.matchMedia = (query) => ({ matches: query.includes("reduce") && reduced, media: query, addEventListener() {}, removeEventListener() {} });

  const placeHeading = (el: El, pageTop: number) => {
    el.getBoundingClientRect = () => ({ top: pageTop - scrollY, bottom: pageTop - scrollY + 20, left: 0, right: 100, width: 100, height: 20 });
  };

  const settle = async () => {
    for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  };
  const scrollTo = async (y: number) => {
    scrollY = y;
    await act(async () => window.dispatchEvent(new dom.Event("scroll")));
    await settle();
  };

  const view = (): ScrollspyView => {
    const nav = document.querySelector("nav.tmb-scrollspy");
    return {
      nav: nav?.getAttribute("aria-label") ?? null,
      ticks: Array.from(nav?.querySelectorAll("a") ?? [], (a) => ({
        name: a.getAttribute("aria-label"),
        current: a.getAttribute("aria-current"),
        label: a.querySelector(".tmb-scrollspy-label")?.textContent ?? "",
        href: a.getAttribute("href"),
      })),
      rootMarked: document.documentElement.hasAttribute("data-scrollspy"),
      progress: nav?.style.getPropertyValue("--tmb-scrollspy-progress") || null,
    };
  };

  async function mount(headings: { name: string; top: number; skip?: boolean }[]): Promise<{ main: El; unmount: () => Promise<void> }> {
    const host = document.createElement("div");
    document.body.appendChild(host);
    function Page() {
      const ref = useRef(null);
      return createElement(
        "div",
        null,
        createElement(
          "main",
          { ref },
          headings.map((h) => createElement("section", { key: h.name, ...(h.skip ? { "data-scrollspy-skip": "" } : {}) }, createElement("h2", { "data-top": h.top }, h.name))),
        ),
        createElement(ScrollspyNav, { root: ref, page: "overview" }),
      );
    }
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    await act(async () => root.render(createElement(Page)));
    const main = host.querySelector("main")!;
    for (const h of Array.from(main.querySelectorAll("h2"))) placeHeading(h, Number(h.getAttribute("data-top")));
    await scrollTo(0);
    return {
      main,
      unmount: async () => {
        await act(async () => root.unmount());
        host.remove();
      },
    };
  }

  const three = [
    { name: "Needs Attention", top: 100 },
    { name: "Live Activity", top: 1200 },
    { name: "Open Issues", top: 2400 },
    { name: "Help panel heading", top: 300, skip: true },
  ];
  const page = await mount(three);
  const top = view();
  await scrollTo(1000);
  const scrolled = view();
  await act(async () => document.querySelectorAll("nav.tmb-scrollspy a")[2]!.click());
  const jump = scrolls.at(-1) ?? null;
  reduced = true;
  await scrollTo(1001);
  await act(async () => document.querySelectorAll("nav.tmb-scrollspy a")[1]!.click());
  const calmJump = scrolls.at(-1) ?? null;
  reduced = false;
  await scrollTo(PAGE - VIEWPORT);
  const end = view();

  const extra = document.createElement("h2");
  extra.textContent = "Recent Agent Runs";
  placeHeading(extra, 2800);
  await act(async () => page.main.appendChild(extra));
  await settle();
  await scrollTo(PAGE - VIEWPORT - 1);
  const added = view();
  await page.unmount();

  const single = await mount([{ name: "Only", top: 100 }]);
  const oneHeading = view();
  await single.unmount();

  const host = document.createElement("div");
  document.body.appendChild(host);
  const rows = (count: number) => Array.from({ length: count }, (_, i) => createElement("tr", { key: i, "data-hover-highlight-row": "" }, createElement("td", null, String(i))));
  function ListPage() {
    const ref = useRef(null);
    const table = createElement("table", null, createElement("tbody", { "data-pinned-rows": "" }, rows(2)), createElement("tbody", null, rows(30)));
    return createElement("div", null, createElement("main", { ref }, createElement("div", scrollspyStops("Issue"), table)), createElement(ScrollspyNav, { root: ref, page: "issues" }));
  }
  const listRoot = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
  const items = (count: number) => Array.from({ length: count }, (_, i) => createElement("li", { key: i, "data-hover-highlight-row": "" }, String(i)));
  function ItemListPage() {
    const ref = useRef(null);
    const lists = createElement("div", scrollspyStops("Issue"), createElement("ul", { "data-pinned-rows": "" }, items(2)), createElement("ul", null, items(30)));
    return createElement("div", null, createElement("main", { ref }, lists), createElement(ScrollspyNav, { root: ref, page: "issues" }));
  }
  await act(async () => listRoot.render(createElement(ItemListPage)));
  Array.from(host.querySelectorAll("ul:not([data-pinned-rows]) > li[data-hover-highlight-row]")).forEach((row, i) => placeHeading(row, 100 + i * 80));
  await scrollTo(700);
  const itemList = view();
  await act(async () => listRoot.render(createElement(ListPage)));
  Array.from(host.querySelectorAll("tbody:not([data-pinned-rows]) tr")).forEach((row, i) => placeHeading(row, 100 + i * 80));
  await scrollTo(700);
  const list = view();
  await act(async () => document.querySelectorAll("nav.tmb-scrollspy a")[5]!.click());
  const listJump = scrolls.at(-1) ?? null;
  await act(async () => listRoot.unmount());
  host.remove();

  pageHeight = VIEWPORT;
  const flat = await mount(three);
  const noScroll = view();
  await flat.unmount();

  const report: ScrollspyReport = { scrolled, top, end, jump, calmJump, added, oneHeading, noScroll, list, itemList, listJump };
  await printReport(report);
  process.exit(0);
}

void main();
