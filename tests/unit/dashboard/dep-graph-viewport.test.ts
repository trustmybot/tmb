// The dependency graph's viewport: for a file with hundreds of dependents the graph fits above the
// floating bottom navigation, its path and controls stay put while the "Used by" and "Uses" columns
// scroll on their own, no edge points at a row scrolled out of view, a fan of edges into one node
// stays a soft band by day and by night, each kind of edge has the line its legend entry shows, and a
// node's hover card is drawn opaque above the nodes.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DEPENDENTS, USES, type DepGraphReport } from "./dep-graph-render.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const RENDER = path.join(import.meta.dir, "dep-graph-render.ts");
const SKIN = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
// Loaded by a non-literal path, as dep-graph-weights.test.ts loads the graph, which keeps the pages out of the root typecheck.
const STYLE = path.join(WEB, "views", "code", "graphStyle.ts");

let report: DepGraphReport;

beforeAll(async () => {
  const proc = Bun.spawn(["bun", RENDER], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`dep-graph-render.ts exited ${code}: ${err}`);
  report = JSON.parse(out) as DepGraphReport;
});

const token = (name: string) => new RegExp(`${name}:\\s*([^;]+);`).exec(SKIN)?.[1]?.trim();

describe("the dependency graph's viewport", () => {
  test("is no taller than the window less the bottom navigation's clearance", () => {
    expect(report.sectionClasses).toContain("max-h-(--tmb-graph-viewport)");
    expect(report.viewportToken).toMatch(/^calc\(100dvh - var\(--tmb-dock-clearance\)/);
    const column = /\.tmb-column\s*{[^}]*padding:\s*[^;]*\s(calc\([^;]+\));/.exec(SKIN)?.[1];
    expect(token("--tmb-dock-clearance")?.replace(", 0px", "")).toBe(column!);
  });

  test("keeps the selected file's path, the search and the depth control out of the scrolling columns", () => {
    expect(report.focusPath).toEqual({ present: true, inScroller: false, text: "src/engine/index.ts" });
    expect(report.search).toEqual({ present: true, inScroller: false });
    expect(report.depth).toEqual({ present: true, inScroller: false, buttons: ["1 hop", "2 hops"] });
  });

  test("lets the side panel's Used by and Uses lists each scroll on their own, every entry a focusable button", () => {
    expect(report.panelUsedBy.classes).toEqual(expect.arrayContaining(["overflow-y-auto", "min-h-0"]));
    expect(report.panelUses.classes).toEqual(expect.arrayContaining(["overflow-y-auto", "min-h-0"]));
    expect(report.panelUsedBy.entries).toBe(DEPENDENTS);
    expect(report.panelUses.entries).toBe(USES);
    expect(report.panelUsedBy.lastIsButton).toBe(true);
    expect(report.panelUsedBy.lastFocused).toBe(true);
  });

  test("scrolls the graph's Used by column on its own, and draws only the edges of the rows in view", () => {
    expect(report.laneUsedBy.classes).toContain("overflow-y-auto");
    expect(report.laneUsedBy.scrolledTo).toBeGreaterThan(0);
    const visible = (edges: DepGraphReport["edgesTop"]) => new Set(edges.filter((e) => e.visible).map((e) => `${e.from}>${e.to}`));
    const top = visible(report.edgesTop);
    const end = visible(report.edgesScrolled);
    const lowest = `${report.laneUsedBy.lowestKey}>n:0`;
    expect(top.has(lowest)).toBe(false);
    expect(end.has(lowest)).toBe(true);
    const incoming = (s: Set<string>) => [...s].filter((k) => k.endsWith(">n:0"));
    expect(incoming(top).length).toBeGreaterThan(0);
    expect(incoming(top).length).toBeLessThan(report.edgesTop.length);
    expect(incoming(top).filter((k) => end.has(k))).toEqual([]);
  });
});

describe("the kinds of edge", () => {
  test("a references edge has a dash pattern no other kind has, and its own legend entry", () => {
    const { references, ...others } = report.dashes;
    expect(references).toMatch(/\d/);
    expect(Object.values(others)).not.toContain(references!);
    expect(report.legend.filter((l) => l.dash === references)).toEqual([{ label: "References", dash: references! }]);
  });

  test("every kind is named in the legend beside the line it is drawn with, solid for a call only", () => {
    expect(Object.keys(report.dashes)).toHaveLength(USES);
    for (const [kind, dash] of Object.entries(report.dashes)) {
      expect(report.legend.find((l) => l.label.toLowerCase().split(", ").includes(kind))?.dash).toBe(dash);
      expect(dash === "").toBe(kind === "calls");
    }
  });
});

describe("a fan of edges into one node", () => {
  test("each edge's opacity falls with the edges sharing its end, between the floor and the ceiling", async () => {
    const { edgeOpacity, EDGE_OPACITY_CEILING, EDGE_OPACITY_FLOOR } = await import(STYLE);
    expect(edgeOpacity(1)).toBeCloseTo(EDGE_OPACITY_CEILING, 6);
    expect(edgeOpacity(10)).toBeLessThan(edgeOpacity(1));
    expect(edgeOpacity(280)).toBeLessThan(edgeOpacity(10));
    for (const n of [0, 1, 10, 280, 100_000]) {
      expect(edgeOpacity(n)).toBeLessThanOrEqual(EDGE_OPACITY_CEILING);
      expect(edgeOpacity(n)).toBeGreaterThanOrEqual(EDGE_OPACITY_FLOOR);
    }
  });

  test("1, 10 or 280 edges overlaid are no more opaque than the bundle's ceiling", async () => {
    const { EDGE_BUNDLE_CEILING, EDGE_OPACITY_CEILING } = await import(STYLE);
    const { bundleOpacity } = await import("../../lib/edge-opacity.ts");
    expect(bundleOpacity(1)).toBeCloseTo(EDGE_OPACITY_CEILING, 6);
    for (const n of [10, 280]) expect(bundleOpacity(n)).toBeCloseTo(EDGE_BUNDLE_CEILING, 6);
    expect(EDGE_BUNDLE_CEILING).toBeLessThan(1);
  });

  test("the drawn edges into the focus stay within that bound", async () => {
    const { EDGE_BUNDLE_CEILING } = await import(STYLE);
    for (const edges of [report.edgesTop, report.edgesScrolled]) {
      const into = edges.filter((e) => e.visible && e.to === "n:0");
      expect(into.length).toBeGreaterThan(1);
      const combined = 1 - into.reduce((left, e) => left * (1 - e.opacity), 1);
      expect(combined).toBeLessThanOrEqual(EDGE_BUNDLE_CEILING + 1e-3);
    }
  });

  test("takes its colour from the graph palette's token, with a day and a night value", async () => {
    const { EDGE } = await import(STYLE);
    expect(EDGE).toBe("stroke-(--tmb-graph-edge)");
    expect(token("--tmb-graph-edge")).toMatch(/^light-dark\(/);
  });
});

describe("the focused file's area and concepts", () => {
  const hrefs = ["#/code/areas?area=engine", "#/code/concepts?concept=Agent+run+lifecycle", "#/code/concepts?concept=One+writer"];

  test("are on the focus card, each linked with its whole text as its title", () => {
    const { card } = report;
    expect(card.text).toContain("Area: engineAgent run lifecycleOne writer(broken)");
    expect(card.links.map((l) => l.href)).toEqual(hrefs);
    expect(card.links.map((l) => l.title)).toEqual(["engine", "Flow: Agent run lifecycle, steps 3 to 6 of 7", "Rule: One writer, broken"]);
    expect(card.icons).toEqual(["octicon-workflow", "octicon-law"]);
    expect(card.height).toBe("140px");
  });

  test("have a line each on the card with the kind's icon, two at most, then how many more", () => {
    const flow = ["Agent run lifecycle", "octicon-workflow"];
    const rule = ["One writer(broken)", "octicon-law"];
    expect(report.cards.map((c) => c.lines.map((l) => [l.text, ...l.icons]))).toEqual([[], [flow], [flow, rule], [flow, rule, ["and 1 more"]], [flow, rule, ["and 2 more"]]]);
  });

  test("make the card and the graph around it taller by each line drawn", () => {
    expect(report.cards.map((c) => c.height)).toEqual(["96px", "118px", "140px", "162px", "162px"]);
    expect(report.cards.map((c) => c.laneHeight)).toEqual(["168px", "190px", "212px", "234px", "234px"]);
  });

  test("are in the side panel with their kind, steps and state by icon and word", () => {
    const { panel } = report;
    expect(panel.text).toContain("Area: engineConcepts:FlowAgent run lifecyclesteps 3 to 6 of 7RuleOne writerbroken");
    expect(panel.links.map((l) => l.href)).toEqual(hrefs);
    expect(panel.icons).toEqual(["octicon-workflow", "octicon-law", "octicon-unlink"]);
  });
});

describe("a node's hover card", () => {
  test("is drawn on the skin's popover surface, above every node", () => {
    expect(report.tooltip).not.toBeNull();
    expect(report.tooltip!.classes).toEqual(expect.arrayContaining(["bg-(--tmb-popover)", "z-20"]));
    expect(report.tooltip!.classes).not.toContain("bg-(--tmb-graph-node)");
    expect(report.tooltip!.afterNodes).toBe(true);
    expect(report.tooltip!.text).toContain("Used by");
  });

  test("names three of its concepts with their steps, then counts the rest", () => {
    const { text } = report.tooltip!;
    for (const name of ["Alpha", "Beta", "Gamma"]) expect(text).toContain(`Flow: ${name}, step 2 of 3`);
    expect(text).toContain("and 2 more");
    expect(text).not.toContain("Delta");
  });

  test("the popover surface is opaque by day and by night", () => {
    expect(token("--tmb-popover")).toMatch(/^light-dark\(#[0-9a-f]{6}, #[0-9a-f]{6}\)$/);
  });
});
