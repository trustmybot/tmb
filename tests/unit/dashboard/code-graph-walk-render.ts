// Walks the Code Graph in a DOM of its own process, as graph-search-render.ts does, from the map to a
// function's callers, back and into a page loaded afresh, and prints what is shown at each step as JSON.
//
// Usage: bun code-graph-walk-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type Shown = { hash: string; path: string[]; heading: string; callers: string[]; statuses: string[] };
export type WalkReport = Record<"map" | "area" | "whileLoading" | "concept" | "dock" | "nav" | "app" | "reloaded" | "backOnce" | "byPath" | "dropped" | "fresh" | "unknown" | "oldArea" | "oldConcept" | "oldFolder", Shown> & {
  /** The area shown and its path after each of several neighbours chosen one after another. */
  around: Shown[];
  /** Inside an area: with nothing open, with a smaller area being read, open, a concept open in it, its function, and back; then the concept's own graph. */
  inside: Record<"closed" | "reading" | "area" | "concept" | "fn" | "reloaded" | "backOnce" | "backTwice" | "byPath" | "shut" | "connections" | "oldFolder", Inside>;
  /** What was read of the areas and concepts up to where nothing was open yet, then with a smaller area open, then a concept. */
  insideReads: { closed: string[]; area: string[]; concept: string[] };
  /** Forty concepts: how many boxes stand at first and each time the list's end comes near, and the buttons beside its search; then what the search is called and leaves, there, on coming back and once closed, and how many boxes a fresh page shows with one far down open. */
  more: { counts: number[]; buttons: number; openFarDown: { boxes: number; open: string[] }; filtered: string[]; cameBack: string[]; typedAfter: string; search: string; headings: string[]; closed: string[] };
  /** What each box of the first column says while its area's neighbour has the focus. */
  linked: string[];
};
/** The boxes of each column, what each open one says, and what the page scrolled into view last. */
export type Inside = Shown & { columns: string[][]; open: string[]; scrolledTo: string | null };

type El = { textContent: string | null; getAttribute(name: string): string | null; querySelector(selector: string): El | null; querySelectorAll(selector: string): ArrayLike<El>; appendChild(child: El): void };
type Dom = { IS_REACT_ACT_ENVIRONMENT?: boolean; document: { body: El; createElement(tag: string): El }; location: { hash: string } };

const BASE = { commit: "abcdefg", baseBranch: "main" };
const ref = (id: number, qualifiedName: string, file: string, line: number) => ({ id, qualifiedName, kind: "function", word: "Function", path: file, lines: [line], moreLines: 0 });
const fn = (id: number, name: string, file: string, callers: unknown[]) => ({
  ...BASE, id, name, unnamed: false, parent: null, parentName: null, concepts: [], fileConcepts: [], callers, callees: [], more: { callers: 0, callees: 0 }, unresolved: 0,
  word: "Function",
  card: { symbol: { kind: "function", qualifiedName: name, path: file, startLine: 1, endLine: 9, signature: "", doc: "" }, calls: { resolved: 0, external: 0, unresolved: 0 }, areas: ["web"] },
});
const NAV = "src/PageNav.tsx";
const UI_NAV = "web/ui/PageNav.tsx";
const conceptIn = (name: string, ...files: number[]) => ({ name, kind: "flow", body: `How ${name} works.`, status: "verified", files });
/** An area that the core uses by its first file and that uses the core by its last, and the core so with it. */
const area = (name: string, files: (readonly [path: string, areas: string[]])[], concepts: unknown[], smaller: string[] = []) => ({
  ...BASE, name, purpose: `What ${name} does`, parent: null, status: "ok", statusReason: null, concepts,
  areas: smaller.map((one) => ({ name: one, purpose: "" })),
  files: files.map(([file, areas]) => ({ path: file, areas })),
  usedBy: [{ area: name === "core" ? "dashboard" : "core", calls: 2, imports: 1, files: [0] }],
  uses: [{ area: name === "core" ? "dashboard" : "core", calls: 1, imports: 0, files: [files.length - 1] }],
});
const ANSWERS: Record<string, unknown> = {
  "graph/repos": { repos: [] },
  "graph/status": { commit: "abcdefg", target: "abcdefg", due: false, rebuilding: false, since: null },
  "graph/builds": { builds: [] },
  "graph/updates": { updates: [{ repo: null, state: "idle" }] },
  "graph/area-map": { ...BASE, areas: [{ name: "web", purpose: "The page", files: 2, status: "ok", concepts: 1 }], links: [], testFiles: 3, unplaced: 0, toUpdate: { areas: [], concepts: [] } },
  "graph/area?name=web": { ...BASE, name: "web", purpose: "The page", parent: null, status: "ok", statusReason: null, concepts: [{ name: "Dock", kind: "flow", body: "A dock.", status: "verified", files: [0] }], areas: [], files: [{ path: NAV, areas: [] }], usedBy: [], uses: [] },
  "graph/concept?name=Dock": { ...BASE, name: "Dock", kind: "flow", body: "A dock.", designPage: null, status: "verified", statusReason: null, steps: [{ path: NAV, qualifiedName: "PageDock", present: true, id: 1, kind: "function", word: "Function" }], areas: ["web"], calls: [], usedBy: [], uses: [], more: { usedBy: 0, uses: 0 }, others: { usedBy: 0, uses: 0 }, testCallers: 0 },
  [`graph/function?path=${NAV}&name=PageDock`]: fn(1, "PageDock", NAV, [ref(2, "PageNav", NAV, 104)]),
  [`graph/function?path=${NAV}&name=PageNav`]: fn(2, "PageNav", NAV, [ref(3, "App", "src/App.tsx", 76)]),
  "graph/function?path=src/App.tsx&name=App": fn(3, "App", "src/App.tsx", []),
  "graph/area?name=dashboard": area("dashboard", [["web/app.ts", ["dashboard-web"]], [UI_NAV, ["dashboard-web"]], ["server/index.ts", []]], [conceptIn("Paging", 1, 2), conceptIn("Serving", 2)], ["dashboard-web"]),
  "graph/area?name=dashboard-web": area("dashboard-web", [["web/app.ts", []], [UI_NAV, []]], [conceptIn("Paging", 1)]),
  "graph/area?name=core": area("core", [["core/a.ts", []]], Array.from({ length: 40 }, (_, i) => conceptIn(`Part ${10 + i}`, 0))),
  "graph/concept?name=Paging": { ...BASE, name: "Paging", kind: "flow", body: "How Paging works.", designPage: null, status: "verified", statusReason: null, steps: [{ path: "server/index.ts", qualifiedName: "serve", present: true, id: 8, kind: "function", word: "Function" }, { path: UI_NAV, qualifiedName: "PageDock", present: true, id: 9, kind: "function", word: "Function" }], areas: ["dashboard-web"], calls: [], usedBy: [], uses: [], more: { usedBy: 0, uses: 0 }, others: { usedBy: 0, uses: 0 }, testCallers: 0 },
  [`graph/function?path=${UI_NAV}&name=PageDock`]: fn(9, "PageDock", UI_NAV, []),
  "graph/tree?path=src": { ...BASE, path: "src", functions: 2, children: [], edges: [], areas: [], languages: [] },
  "graph/tree?path=.": { ...BASE, path: ".", functions: 2, children: [], edges: [], areas: [], languages: [] },
};

const readOf = (input: string) => decodeURIComponent(input.replace(/^.*?\/api\//, "")).replace(/\?$/, "");

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/code" });
  const dom = globalThis as unknown as Dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const insideReads: string[] = [];
  let started = 0;
  let answered = 0;
  let held = Promise.resolve();
  globalThis.fetch = (async (input: string) => {
    started += 1;
    await new Promise((done) => setTimeout(done, 15));
    await held;
    answered += 1;
    const read = readOf(input);
    if (/^graph\/(area|concept)\?/.test(read)) insideReads.push(read.split("=")[1]!);
    return ANSWERS[read] === undefined ? Response.json({ error: "not_found", message: `no area "wbe" in the code graph; the closest is web`, areas: ["web"] }, { status: 404 }) : Response.json(ANSWERS[read]);
  }) as unknown as typeof fetch;
  let scrolledTo: string | null = null;
  (globalThis as unknown as { Element: { prototype: { scrollIntoView: () => void } } }).Element.prototype.scrollIntoView = function (this: El) {
    scrolledTo = this.getAttribute("aria-label");
  };
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ act, createElement }, { createRoot }, { QueryClient, QueryClientProvider }, { CodeView }] = await Promise.all([
    import("react"),
    import("react-dom/client"),
    import("@tanstack/react-query"),
    import(path.join(web, "views", "code", "CodeView.tsx")),
  ]);
  let page: El;
  let unmount = () => {};
  const pause = (ms: number) => act(async () => void (await new Promise((done) => setTimeout(done, ms))));
  /** Waits until a whole pause has passed in which no read was started, answered or awaited. */
  const settle = async () => {
    for (let before = -1; before !== started + answered || answered !== started; ) {
      before = started + answered;
      await pause(80);
    }
  };
  /** The page loaded afresh at the address it has: nothing of the one before is left but the address. */
  const load = async () => {
    await act(async () => unmount());
    page = dom.document.createElement("div");
    dom.document.body.appendChild(page);
    const root = createRoot(page as never);
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const Routed = () => createElement(CodeView, { part: dom.location.hash.split("?")[0]!.split("/")[2] });
    const draw = () => root.render(createElement(QueryClientProvider, { client }, createElement(Routed)));
    addEventListener("hashchange", draw);
    unmount = () => (removeEventListener("hashchange", draw), root.unmount());
    await act(async () => draw());
    await settle();
  };
  const moveTo = async (hash: string) => {
    await act(async () => {
      const before = dom.location.hash;
      const moved = new Promise((done) => addEventListener("hashchange", done, { once: true }));
      dom.location.hash = hash;
      if (dom.location.hash !== before) await moved;
    });
  };
  const goTo = async (hash: string) => {
    await moveTo(hash);
    await settle();
  };
  const texts = (selector: string) => Array.from(page.querySelectorAll(selector), (el) => el.textContent ?? "");
  const linkOf = (selector: string) => {
    const link = page.querySelector(selector);
    if (link === null) throw new Error(`no ${selector} at ${dom.location.hash}`);
    return link.getAttribute("href")!;
  };
  const press = (selector: string) => goTo(linkOf(selector));
  /** What `read` finds after a press while every answer is held back; the answers then come and settle. */
  const whileHeld = async <T>(selector: string, read: () => T): Promise<T> => {
    let release = () => {};
    held = new Promise((done) => (release = done));
    await moveTo(linkOf(selector));
    const shown = read();
    release();
    await settle();
    return shown;
  };
  const state = (): Shown => ({
    hash: decodeURIComponent(dom.location.hash),
    path: texts('nav[aria-label="Path"] a, nav[aria-label="Path"] [aria-current="page"]'),
    heading: page.querySelector("aside h2")?.textContent ?? "",
    callers: texts('[aria-label="Used by"] a'),
    statuses: texts('[role="status"]').filter((text) => text !== ""),
  });

  const report = {} as WalkReport;
  await load();
  report.map = state();
  await press('[data-area-card="web"]');
  report.area = state();
  await press('[data-box="concept"]');
  report.concept = state();
  report.whileLoading = await whileHeld('[data-box="step"]', state);
  report.dock = state();
  const atDock = dom.location.hash;
  await press('[aria-label="Used by"] a');
  report.nav = state();
  const atNav = dom.location.hash;
  await press('[aria-label="Used by"] a');
  report.app = state();
  const atApp = dom.location.hash;
  await load();
  report.reloaded = state();
  await goTo(atNav);
  report.backOnce = state();
  await goTo(atApp);
  await press('nav[aria-label="Path"] a[title^="PageDock"]');
  report.byPath = state();
  if (dom.location.hash !== atDock) throw new Error(`the path opened ${dom.location.hash}, not ${atDock}`);
  await press('nav[aria-label="Path"] a[title="Area: web"]');
  report.dropped = state();
  await goTo(`#/code?file=${encodeURIComponent(NAV)}&fn=PageNav`);
  report.fresh = state();
  await goTo("#/code?area=wbe");
  report.unknown = state();
  await goTo("#/code/areas?area=web&q=x");
  report.oldArea = state();
  await goTo("#/code/concepts?concept=Dock");
  report.oldConcept = state();
  await goTo("#/code?dir=src");
  report.oldFolder = state();

  const inside = (): Inside => ({
    ...state(),
    columns: Array.from(page.querySelectorAll("[data-column]"), (column) => Array.from(column.querySelectorAll("[data-box]"), (box) => box.getAttribute("title")!)),
    open: texts('[aria-expanded="true"][data-box]'),
    scrolledTo,
  });
  insideReads.length = 0;
  await load();
  await goTo("#/code?area=dashboard");
  report.inside = { closed: inside() } as WalkReport["inside"];
  report.insideReads = { closed: [...insideReads] } as WalkReport["insideReads"];
  scrolledTo = null;
  report.inside.reading = await whileHeld('[data-column="0"] [data-box="area"]', inside);
  report.inside.area = inside();
  report.insideReads.area = [...insideReads];
  const atArea = dom.location.hash;
  await press('[data-column="1"] [data-box="concept"]');
  report.inside.concept = inside();
  report.insideReads.concept = [...insideReads];
  const atConcept = dom.location.hash;
  await press('[data-column="2"] li:nth-child(2) [data-box="step"]');
  report.inside.fn = inside();
  await load();
  report.inside.reloaded = inside();
  await goTo(atConcept);
  report.inside.backOnce = inside();
  await goTo(atArea);
  report.inside.backTwice = inside();
  await goTo(atConcept);
  await press('aside [data-connections]');
  report.inside.connections = inside();
  await press('nav[aria-label="Path"] a[title="Concept: Paging"]');
  report.inside.byPath = inside();
  if (dom.location.hash !== atConcept) throw new Error(`the path opened ${dom.location.hash}, not ${atConcept}`);
  await goTo("#/code?area=dashboard&open=dashboard-web%0Aweb%2Fui%2F");
  report.inside.oldFolder = inside();
  await press('[data-column="0"] [data-box="area"]');
  report.inside.shut = inside();
  const neighbour = page!.querySelector('[aria-label="Used by"] a') as unknown as { focus(): void };
  await act(async () => neighbour.focus());
  report.linked = texts('[data-column="0"] [data-box]');
  report.around = [];
  for (let i = 0; i < 6; i++) {
    await press(`[aria-label="${i % 2 === 0 ? "Uses" : "Used by"}"] a`);
    report.around.push(state());
  }
  const watching = new Set<() => void>();
  class Observer {
    private readonly near: () => void;
    constructor(see: (seen: { isIntersecting: boolean }[]) => void) {
      this.near = () => see([{ isIntersecting: true }]);
    }
    observe(): void {
      watching.add(this.near);
    }
    disconnect(): void {
      watching.delete(this.near);
    }
  }
  Object.assign(globalThis, { IntersectionObserver: Observer });
  const comeNear = () => act(async () => [...watching].forEach((near) => near()));
  await goTo("#/code?area=core");
  const names = () => texts('[data-column="0"] [data-name]');
  report.more = { counts: [names().length] } as WalkReport["more"];
  for (let i = 0; i < 3; i++) {
    await comeNear();
    report.more.counts.push(names().length);
  }
  report.more.buttons = page!.querySelectorAll('[data-column="0"] [data-list] button').length;
  const trigger = page!.querySelector('[data-column="0"] [role="search"] button[aria-expanded="false"]') as unknown as El & { click(): void };
  report.more.search = trigger.getAttribute("aria-label")!;
  await act(async () => trigger.click());
  const filter = () => page!.querySelector('input[type="search"][aria-label="Search what is inside core"]') as unknown as { value: string; dispatchEvent(event: Event): void };
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(filter()), "value")!.set!.call(filter(), "part 31");
    filter().dispatchEvent(new Event("input", { bubbles: true }));
  });
  report.more.filtered = names();
  report.more.headings = texts('[data-column="0"] h4');
  await goTo("#/code?area=dashboard");
  await goTo("#/code?area=core");
  report.more.cameBack = names();
  report.more.typedAfter = filter().value;
  await act(async () => (page!.querySelector('[data-column="0"] [aria-label="Close search"]') as unknown as { click(): void }).click());
  report.more.closed = names();
  ANSWERS["graph/area?name=far"] = { ...(ANSWERS["graph/area?name=core"] as object), name: "far" };
  await goTo(`#/code?area=far&open=concept:${encodeURIComponent("Part 45")}`);
  report.more.openFarDown = { boxes: names().length, open: texts('[data-column="0"] [aria-expanded="true"] [data-name]') };

  await printReport(report);
  process.exit(0);
}

await main();
