// The scrollspy navigation at the page's right edge: one tick per section heading, the one in view marked by
// length and aria-current, its name on hover or focus, a jump on click, and no scrollspy where there is
// nothing to jump between.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ScrollspyReport } from "./scrollspy-nav-render.ts";

setDefaultTimeout(30_000);

const RENDER = path.join(import.meta.dir, "scrollspy-nav-render.ts");
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const SKIN = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
const { currentSection, scrollProgress, scrolls, stopRows } = await import(path.join(WEB, "ui", "index.ts"));

const rule = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...SKIN.matchAll(new RegExp(`\\n\\s*${escaped} \\{([^}]*)\\}`, "g"))].map((m) => m[1]).join("");
};
const token = (name: string) => new RegExp(`\\n\\s*${name}:\\s*([^;]+);`).exec(SKIN)?.[1]?.trim();

let report: ScrollspyReport;

beforeAll(async () => {
  const proc = Bun.spawn(["bun", RENDER], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`scrollspy-nav-render.ts exited ${code}: ${err}`);
  report = JSON.parse(out) as ScrollspyReport;
});

describe("the scrollspy navigation on a page of several sections", () => {
  test("is a navigation landmark with a label", () => {
    expect(report.scrolled.nav).toBe("Sections of this page");
  });

  test("has one tick per section heading, each a link named for its section, and none for a heading set aside", () => {
    expect(report.scrolled.ticks.map((t) => t.name)).toEqual(["Needs Attention", "Live Activity", "Open Issues"]);
    for (const t of report.scrolled.ticks) expect(t.href).toBe("#/overview");
  });

  test("marks exactly the section in view with aria-current, following the scroll", () => {
    const current = (v: ScrollspyReport["top"]) => v.ticks.filter((t) => t.current === "location").map((t) => t.name);
    expect(current(report.top)).toEqual(["Needs Attention"]);
    expect(current(report.scrolled)).toEqual(["Live Activity"]);
    expect(current(report.end)).toEqual(["Open Issues"]);
  });

  test("shows how far the page is scrolled", () => {
    expect(Number(report.top.progress)).toBe(0);
    expect(Number(report.scrolled.progress)).toBeCloseTo(1000 / 2200, 5);
    expect(Number(report.end.progress)).toBe(1);
  });

  test("carries each section's name in a popover shown on hover or keyboard focus", () => {
    for (const t of report.scrolled.ticks) expect(t.label).toBe(t.name!);
    for (const state of [":hover", ":focus-visible"]) {
      expect(SKIN).toMatch(new RegExp(`\\.tmb-scrollspy-tick${state} \\.tmb-scrollspy-label[^{]*\\{[^}]*visibility:\\s*visible`));
    }
    expect(rule(".tmb-scrollspy-label")).toMatch(/visibility:\s*hidden/);
    expect(rule(".tmb-scrollspy-label")).toMatch(/border-radius:\s*var\(--radius-inner\)/);
  });

  test("scrolls to the clicked section, smoothly, or at once under reduced motion", () => {
    expect(report.jump).toEqual({ top: 2400, behavior: "smooth" });
    expect(report.calmJump).toEqual({ top: 1200, behavior: "auto" });
  });

  test("reads a heading that arrives after the page first renders", () => {
    expect(report.added.ticks.map((t) => t.name)).toEqual(["Needs Attention", "Live Activity", "Open Issues", "Recent Agent Runs"]);
  });

  test("stands in for the scrollbar, which hides only while the scrollspy shows on a wide screen", () => {
    expect(report.scrolled.rootMarked).toBe(true);
    expect(SKIN).toMatch(/@media \(min-width: 768px\) \{\s*:root\[data-scrollspy\] \{\s*scrollbar-width: none;/);
  });
});

describe("the scrollspy on a long list, which has no sections", () => {
  test("has ticks at even stops down the rows, pinned ones left out, each named for its place", () => {
    expect(report.list.nav).toBe("Places in this list");
    expect(report.list.ticks.map((t) => t.name)).toEqual(["Issue 1 of 30", "Issue 6 of 30", "Issue 11 of 30", "Issue 16 of 30", "Issue 21 of 30", "Issue 26 of 30"]);
    expect(report.list.rootMarked).toBe(true);
  });

  test("has the same ticks down the rows of a list that is no table, pinned ones left out", () => {
    expect(report.itemList).toEqual(report.list);
  });

  test("marks the stop in view and jumps to a clicked one", () => {
    expect(report.list.ticks.filter((t) => t.current === "location").map((t) => t.name)).toEqual(["Issue 11 of 30"]);
    expect(report.listJump).toEqual({ top: 2100, behavior: "smooth" });
  });

  test("keeps to twelve ticks at round steps, and has none for an empty list", () => {
    expect(stopRows(0)).toEqual([]);
    expect(stopRows(3)).toEqual([0, 1, 2]);
    expect(stopRows(12)).toHaveLength(12);
    expect(stopRows(13)).toEqual([0, 2, 4, 6, 8, 10, 12]);
    expect(stopRows(951)).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
    for (let total = 1; total <= 3000; total += 1) expect(stopRows(total).length).toBeLessThanOrEqual(12);
  });

  test("is on the Issues and the Tasks lists", async () => {
    const [{ IssueList }, { TaskList }, { createElement }, { renderToStaticMarkup }, { QueryClient, QueryClientProvider }] = await Promise.all([
      import(path.join(WEB, "views", "issues", "IssueList.tsx")),
      import(path.join(WEB, "views", "tasks", "TasksView.tsx")),
      import("react"),
      import("react-dom/server"),
      import("@tanstack/react-query"),
    ]);
    const held = globalThis as { window?: unknown };
    const before = held.window;
    held.window = { location: { hash: "#/issues" }, addEventListener() {}, removeEventListener() {} };
    try {
      const markup = (list: unknown) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(list as never, { rows: [{ id: "a", title: "A", state: "open" }] } as never)));
      expect(markup(IssueList)).toMatch(/^<div[^>]*data-scrollspy-stops="Issue"/);
      expect(markup(IssueList)).toMatch(/<ul role="list"><li data-hover-highlight-row=""/);
      expect(markup(TaskList)).toMatch(/^<div[^>]*data-scrollspy-stops="Task"/);
    } finally {
      held.window = before;
    }
  });
});

describe("the scrollspy navigation where there is nothing to jump between", () => {
  test("is absent with fewer than two sections, and the scrollbar stays", () => {
    expect(report.oneHeading).toMatchObject({ nav: null, ticks: [], rootMarked: false });
  });

  test("takes no tick for an empty state's heading, which names no section", async () => {
    const [{ Blankslate }, { createElement }, { renderToStaticMarkup }] = await Promise.all([import(path.join(WEB, "ui", "index.ts")), import("react"), import("react-dom/server")]);
    const { CheckIcon } = await import("@primer/octicons-react");
    expect(renderToStaticMarkup(createElement(Blankslate, { icon: CheckIcon, heading: "Nothing here" }))).toMatch(/^<div data-scrollspy-skip=""/);
  });

  test("is absent on a page that does not scroll", () => {
    expect(report.noScroll).toMatchObject({ nav: null, ticks: [], rootMarked: false });
  });
});

describe("the current tick", () => {
  test("is told apart by length and thickness, not colour alone", () => {
    const current = rule(".tmb-scrollspy-tick[aria-current] .tmb-scrollspy-mark");
    expect(current).toMatch(/width:\s*var\(--tmb-scrollspy-tick-current\)/);
    expect(current).toMatch(/height:\s*var\(--tmb-scrollspy-tick-weight-current\)/);
    expect(rule(".tmb-scrollspy-mark")).toMatch(/width:\s*var\(--tmb-scrollspy-tick\)/);
    expect(parseFloat(token("--tmb-scrollspy-tick-current")!)).toBeGreaterThan(parseFloat(token("--tmb-scrollspy-tick")!));
    expect(parseFloat(token("--tmb-scrollspy-tick-weight-current")!)).toBeGreaterThan(parseFloat(token("--tmb-scrollspy-tick-weight")!));
  });
});

describe("the scrollspy's place on the page", () => {
  test("is fixed at the right edge between the header and the dock, on the skin's tokens", () => {
    const nav = rule(".tmb-scrollspy");
    expect(nav).toMatch(/position:\s*fixed/);
    expect(nav).toMatch(/right:\s*var\(--tmb-scrollspy-edge\)/);
    expect(nav).toMatch(/top:\s*var\(--tmb-scrollspy-top\)/);
    expect(nav).toMatch(/bottom:\s*var\(--tmb-scrollspy-bottom\)/);
    expect(token("--tmb-scrollspy-bottom")).toBe("var(--tmb-dock-clearance)");
  });

  test("hides under 768 wide", () => {
    expect(SKIN).toMatch(/@media \(max-width: 767\.98px\) \{\s*\.tmb-scrollspy \{\s*display: none;/);
  });
});

describe("the scrollspy's measures", () => {
  const frame = (scrollY: number, scrollHeight = 3000, viewportHeight = 800) => ({ scrollY, scrollHeight, viewportHeight });

  test("a page scrolls only when it is taller than the viewport", () => {
    expect(scrolls(frame(0, 800))).toBe(false);
    expect(scrolls(frame(0, 802))).toBe(false);
    expect(scrolls(frame(0, 900))).toBe(true);
  });

  test("progress runs from 0 at the top to 1 at the end, clamped, and is 0 on a page that does not scroll", () => {
    expect(scrollProgress(frame(0))).toBe(0);
    expect(scrollProgress(frame(1100))).toBe(0.5);
    expect(scrollProgress(frame(2200))).toBe(1);
    expect(scrollProgress(frame(2500))).toBe(1);
    expect(scrollProgress(frame(-40))).toBe(0);
    expect(scrollProgress(frame(0, 600))).toBe(0);
  });

  test("the current section is the last whose heading passed the line, the first before any has, and the last at the end", () => {
    expect(currentSection([], frame(0))).toBe(-1);
    expect(currentSection([400, 900], frame(0))).toBe(0);
    expect(currentSection([-500, 280, 900], frame(500))).toBe(1);
    expect(currentSection([-500, 281, 900], frame(500))).toBe(0);
    expect(currentSection([-2000, -900, 500], frame(2200))).toBe(2);
  });
});
