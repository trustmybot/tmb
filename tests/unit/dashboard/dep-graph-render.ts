// Renders the file graph in a DOM of its own process, as data-table-render.ts does, focused on
// a file with 288 dependents in a graph stage 1200 by 600 pixels, and prints as JSON what a user would
// meet: which controls sit outside the scrolling columns, the columns' entries and edges before and
// after the "Used by" column is scrolled to its end, the line of each kind of edge with the legend's
// entries, and the hover card of a node. Then it draws a file alone, once for each number of concepts
// from none to four, for the focus card's lines and the room the layout gives them.
//
// Usage: bun dep-graph-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export const DEPENDENTS = 288;
/** One file the focus uses per kind of edge. */
export const USED_KINDS = ["calls", "imports", "runs", "sources", "instantiates", "references"] as const;
export const USES = USED_KINDS.length;
export const FOCUS = "src/engine/index.ts";
export const STAGE = { width: 1200, height: 600 };

export type EdgeState = { from: string; to: string; visible: boolean; opacity: number };
export type ControlState = { present: boolean; inScroller: boolean };
export type DepGraphReport = {
  sectionClasses: string[];
  viewportToken: string;
  focusPath: ControlState & { text: string };
  search: ControlState;
  depth: ControlState & { buttons: string[] };
  panelUsedBy: { classes: string[]; entries: number; lastIsButton: boolean; lastText: string; lastFocused: boolean };
  panelUses: { classes: string[]; entries: number };
  laneUsedBy: { classes: string[]; nodes: number; lowestKey: string; scrolledTo: number };
  edgesTop: EdgeState[];
  edgesScrolled: EdgeState[];
  /** The dash pattern the edge of each kind is drawn with, "" for a solid line. */
  dashes: Record<string, string>;
  legend: { label: string; dash: string }[];
  /** The focus card's text, links and height, and the side panel's text and links. */
  card: Named & { height: string };
  panel: Named;
  /** By the number of concepts of a file alone in its graph: its card's lines and height, and its columns' height. */
  cards: { lines: Named[]; height: string; laneHeight: string }[];
  tooltip: { classes: string[]; text: string; afterNodes: boolean } | null;
};

type Named = { text: string; links: { text: string; href: string; title: string }[]; icons: string[] };

/** The concepts of the focused file, and more than the hover tip lists of every file that uses it. */
export const FOCUS_CONCEPTS = [
  { name: "Agent run lifecycle", kind: "flow", status: "verified", steps: [3, 4, 5, 6], of: 7 },
  { name: "One writer", kind: "rule", status: "broken", steps: [1], of: 2 },
];
const CARD_CONCEPTS = [
  ...FOCUS_CONCEPTS,
  { name: "Remote sync", kind: "flow", status: "verified", steps: [1], of: 4 },
  { name: "Two reviews", kind: "rule", status: "verified", steps: [1], of: 1 },
];
const CALLER_CONCEPTS = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"].map((name) => ({ name, kind: "flow", status: "verified", steps: [2], of: 3 }));

type El = {
  className: string;
  textContent: string | null;
  tagName: string;
  parentElement: El | null;
  tabIndex: number;
  scrollTop: number;
  style: { opacity: string; visibility: string; transform: string; top: string; height: string };
  firstElementChild: El | null;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  closest(selector: string): El | null;
  dispatchEvent(event: unknown): boolean;
  compareDocumentPosition(other: El): number;
  focus(): void;
};
type Dom = {
  document: { body: { appendChild(child: El): void }; createElement(tag: string): El; activeElement: El | null };
  HTMLElement: { prototype: object };
  Event: new (type: string, init?: { bubbles: boolean }) => unknown;
  MouseEvent: new (type: string, init?: { bubbles: boolean }) => unknown;
  matchMedia(query: string): unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

/** 288 files in 48 folders that each use the focus, and one file the focus uses per kind of edge, each in its own folder. */
function graph() {
  const files = [{ path: FOCUS, purpose: "engine", concepts: FOCUS_CONCEPTS as object[] }];
  const edges: Array<{ src: number; dst: number; kind: string; weight: number }> = [];
  for (let i = 0; i < DEPENDENTS; i++) {
    files.push({ path: `src/part-${String(Math.floor(i / 6)).padStart(2, "0")}/caller-${i}.ts`, purpose: "", concepts: CALLER_CONCEPTS });
    edges.push({ src: files.length - 1, dst: 0, kind: "imports", weight: 1 + (i % 7) });
  }
  for (const kind of USED_KINDS) {
    files.push({ path: `src/lib-${kind}/used.ts`, purpose: "", concepts: [] });
    edges.push({ src: 0, dst: files.length - 1, kind, weight: 2 });
  }
  return { commit: "abc", baseBranch: "main", files, edges };
}

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const dom = globalThis as unknown as Dom;
  dom.matchMedia = (q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  const stageSize = (el: El, key: "width" | "height") => (el.hasAttribute("data-graph-stage") ? STAGE[key] : 0);
  Object.defineProperty(dom.HTMLElement.prototype, "clientWidth", { configurable: true, get(this: El) { return stageSize(this, "width"); } });
  Object.defineProperty(dom.HTMLElement.prototype, "clientHeight", { configurable: true, get(this: El) { return stageSize(this, "height"); } });
  const scrolls = new WeakMap<object, number>();
  Object.defineProperty(dom.HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get(this: object) { return scrolls.get(this) ?? 0; },
    set(this: object, v: number) { scrolls.set(this, v); },
  });
  dom.IS_REACT_ACT_ENVIRONMENT = true;

  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ DepGraph }, { graphQuery }, { createRoot }, react, { QueryClient, QueryClientProvider }, fs] = await Promise.all([
    import(path.join(web, "views", "code", "DepGraph.tsx")),
    import(path.join(web, "views", "code", "navigation.tsx")),
    import("react-dom/client"),
    import("react"),
    import("@tanstack/react-query"),
    import("node:fs"),
  ]);
  const { act } = react;
  const draw = async (data: object): Promise<El> => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
    client.setQueryData([`graph/files?${graphQuery({}, null)}`], data);
    const root = dom.document.createElement("div");
    dom.document.body.appendChild(root);
    await act(async () => {
      createRoot(root).render(react.createElement(QueryClientProvider, { client }, react.createElement(DepGraph, { focus: FOCUS, repo: null })));
    });
    await act(() => settle());
    return root;
  };
  const root = await draw(graph());

  const scroller = (el: El | null) => el?.parentElement?.closest('[class*="overflow-y-auto"]') ?? null;
  const control = (el: El | null): ControlState => ({ present: el !== null, inScroller: el !== null && scroller(el) !== null });
  const edges = (): EdgeState[] =>
    Array.from(root.querySelectorAll("path[data-from]"), (p) => ({
      from: p.getAttribute("data-from") ?? "",
      to: p.getAttribute("data-to") ?? "",
      visible: p.style.visibility !== "hidden",
      opacity: Number(p.style.opacity || "0"),
    }));
  const section = root.querySelector("section[data-graph-viewport]")!;
  const focusPath = root.querySelector("[data-focus-path]");
  const depth = root.querySelector('[role="group"][aria-label="Depth"]');
  const usedByList = root.querySelector('ul[data-list="in"]')!;
  const usedByRows = Array.from(usedByList.querySelectorAll("button"));
  const last = usedByRows.at(-1)!;
  await act(async () => last.focus());
  const lastFocused = dom.document.activeElement === last;
  const lane = root.querySelector('[data-lane="used-by"]')!;
  const laneNodes = Array.from(lane.querySelectorAll("[data-node]"));
  const nodeY = (n: El) => Number(/translate\([^,]+,\s*([-\d.]+)px\)/.exec(n.style.transform)?.[1] ?? "0");
  const lowest = laneNodes.reduce((a, b) => (nodeY(b) > nodeY(a) ? b : a));
  const laneTop = Number.parseFloat(lane.style.top);
  const scrolledTo = Number.parseFloat(lane.firstElementChild!.style.height) - (STAGE.height - laneTop);
  const edgesTop = edges();
  const dashOf = (el: El | null) => el?.getAttribute("stroke-dasharray") ?? "";
  const dashes = Object.fromEntries(USED_KINDS.map((kind, i) => [kind, dashOf(root.querySelector(`path[data-from="n:0"][data-to="n:${DEPENDENTS + 1 + i}"]`))]));
  const legend = Array.from(root.querySelectorAll('[aria-label="Edge kinds"] > span'), (entry) => ({ label: entry.textContent ?? "", dash: dashOf(entry.querySelector("path")) }));
  await act(async () => {
    lane.scrollTop = scrolledTo;
    lane.dispatchEvent(new dom.Event("scroll", { bubbles: false }));
  });
  const edgesScrolled = edges();

  const firstNode = laneNodes[0]!;
  await act(async () => {
    firstNode.dispatchEvent(new dom.MouseEvent("mouseover", { bubbles: true }));
  });
  await act(() => settle());
  const tip = Array.from(root.querySelectorAll('[role="tooltip"]')).find((one) => one.closest("header") === null) ?? null;
  const skin = fs.readFileSync(path.join(web, "theme", "skin.css"), "utf8");
  const named = (el: El): Named => ({
    text: el.textContent ?? "",
    links: Array.from(el.querySelectorAll("a"), (a) => ({ text: a.textContent ?? "", href: a.getAttribute("href") ?? "", title: a.getAttribute("title") ?? "" })),
    icons: Array.from(el.querySelectorAll("svg.octicon"), (icon) => /octicon-[\w-]+/.exec(icon.getAttribute("class") ?? "")?.[0] ?? ""),
  });
  const card = root.querySelector("[data-focus-card]")!;
  const cards: DepGraphReport["cards"] = [];
  for (let n = 0; n <= CARD_CONCEPTS.length; n++) {
    const alone = await draw({ commit: "abc", baseBranch: "main", files: [{ path: FOCUS, purpose: "engine", concepts: CARD_CONCEPTS.slice(0, n) }], edges: [] });
    const aloneCard = alone.querySelector("[data-focus-card]")!;
    cards.push({
      lines: Array.from(aloneCard.querySelectorAll("[data-card-concept]"), named),
      height: aloneCard.style.height,
      laneHeight: alone.querySelector('[data-lane="uses"]')!.firstElementChild!.style.height,
    });
  }
  const report: DepGraphReport = {
    sectionClasses: section.className.split(/\s+/),
    viewportToken: /--tmb-graph-viewport:\s*([^;]+);/.exec(skin)?.[1] ?? "",
    focusPath: { ...control(focusPath), text: focusPath?.textContent ?? "" },
    search: control(root.querySelector(".tmb-search-trigger")),
    depth: { ...control(depth), buttons: Array.from(depth?.querySelectorAll("button") ?? [], (b) => b.textContent ?? "") },
    panelUsedBy: {
      classes: usedByList.className.split(/\s+/),
      entries: usedByRows.length,
      lastIsButton: last.tagName === "BUTTON" && last.tabIndex >= 0,
      lastText: last.textContent ?? "",
      lastFocused,
    },
    panelUses: {
      classes: root.querySelector('ul[data-list="out"]')!.className.split(/\s+/),
      entries: root.querySelector('ul[data-list="out"]')!.querySelectorAll("button").length,
    },
    laneUsedBy: { classes: lane.className.split(/\s+/), nodes: laneNodes.length, lowestKey: lowest.getAttribute("data-node") ?? "", scrolledTo },
    edgesTop,
    edgesScrolled,
    dashes,
    legend,
    card: { ...named(card), height: card.style.height },
    panel: named(root.querySelector("aside")!),
    cards,
    tooltip: tip
      ? {
          classes: tip.className.split(/\s+/),
          text: tip.textContent ?? "",
          afterNodes: laneNodes.every((n) => (n.compareDocumentPosition(tip) & 4) !== 0),
        }
      : null,
  };
  await printReport(report);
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
