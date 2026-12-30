// The dashboard skin's motion on data: one status map giving every badge an icon and its word, a
// shimmer on running badges alone, the hover highlight's tone per row and card, search boxes that expand
// from a Search button, and numbers that count up once and clock digits of one width.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ISSUE_STATUSES } from "./engine-values.ts";
import { escapeRegExp, textOf } from "./html-text.ts";
import type { ButtonsReport, CalmReport, HoverHighlightReport, LitReport, SkinMotionReport } from "./skin-motion-render.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const RENDER = path.join(import.meta.dir, "skin-motion-render.ts");

type Look = { tone: string; icon: unknown; word: string };
type StatusModule = {
  STATUS: Record<string, Look>;
  TONES: readonly string[];
  statusLook(v: unknown): Look;
};

let status: StatusModule;
let Badge: ComponentType<{ value: unknown; children?: string }>;
let report: SkinMotionReport;
let calm: CalmReport;

async function render(...args: string[]): Promise<string> {
  const proc = Bun.spawn(["bun", RENDER, ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`skin-motion-render.ts exited ${code}: ${err}`);
  return out;
}

beforeAll(async () => {
  status = (await import(path.join(WEB, "shared", "status.ts"))) as StatusModule;
  ({ Badge } = await import(path.join(WEB, "shared", "Badge.tsx")));
  const [steps, still] = await Promise.all([render(), render("calm")]);
  report = JSON.parse(steps) as SkinMotionReport;
  calm = JSON.parse(still) as CalmReport;
});

describe("the status map", () => {
  test("gives every status a known tone, an icon and a word", () => {
    for (const [value, look] of Object.entries(status.STATUS)) {
      expect(status.TONES).toContain(look.tone);
      expect(typeof look.icon === "function" || typeof look.icon === "object").toBe(true);
      expect(look.word.trim().length, value).toBeGreaterThan(0);
    }
  });

  test("gives every issue status its own look", async () => {
    for (const value of ISSUE_STATUSES) expect(status.STATUS[value], value).toBeDefined();
  });

  test("never gives two statuses both the same tone and the same icon", () => {
    const seen = new Map<string, string>();
    for (const [value, look] of Object.entries(status.STATUS)) {
      const key = `${look.tone}|${String((look.icon as { displayName?: string }).displayName ?? look.icon)}`;
      expect(seen.get(key), `${value} repeats ${seen.get(key)}`).toBeUndefined();
      seen.set(key, value);
    }
    expect(new Set(Object.values(status.STATUS).map((l) => l.icon)).size).toBe(Object.keys(status.STATUS).length);
  });

  test("falls back to a neutral look with the status's own words", () => {
    expect(status.statusLook("on_hold")).toMatchObject({
      tone: "neutral",
      word: "on hold",
    });
    expect(status.statusLook(null).word).toBe("—");
  });

  test("every badge shows its icon and its word, and only a running one shimmers", () => {
    for (const [value, look] of Object.entries(status.STATUS)) {
      const html = renderToStaticMarkup(createElement(Badge, { value }));
      expect(html).toContain("<svg");
      expect(html).toContain(`data-status-tone="${look.tone}"`);
      expect(textOf(html)).toContain(look.word);
      expect(html.includes("tmb-shimmer"), value).toBe(look.tone === "run");
    }
    expect(
      Object.entries(status.STATUS)
        .filter(([, look]) => look.tone === "run")
        .map(([value]) => value)
        .sort(),
    ).toEqual(["in_progress", "running"]);
  });
});

describe("the hover highlight", () => {
  test("takes a row's own tone, else its status badge's, else its card's, else the success tone", async () => {
    const at = JSON.parse(await render("hover-highlight")) as HoverHighlightReport;
    expect(at["card a"]).toEqual({ tone: "ok", item: "plain" });
    expect(at["card b"]).toEqual({ tone: "run", item: "running" });
    expect(at["card c"]).toEqual({ tone: "bad", item: "failed" });
    expect(at["card d"]).toBeNull();
    expect(at["toned e"]).toEqual({ tone: "warn", item: "toned" });
  });

  test("lights nothing in the head or the gaps of a card with rows, and the whole of one whose only rows are a nested card's", async () => {
    const at = JSON.parse(await render("hover-highlight")) as HoverHighlightReport;
    expect([at["card head"], at["card gap"]]).toEqual([null, null]);
    expect(at["outer f"]).toEqual({ tone: "ok", item: "outer" });
  });

  test("lights a button alone, and in a tab group or a menu only the item under the mouse or the focus; a disabled button lights nothing", async () => {
    const { highlights, lit } = JSON.parse(await render("buttons")) as ButtonsReport;
    expect(lit).toEqual({
      disabled: [],
      "aria-disabled": [],
      tab: ["Closed"],
      "between tabs": [],
      "menu item": ["shop"],
      "menu's edge": [],
      "focused tab": ["Open"],
      button: ["alone"],
      "button disabled while lit": [],
    });
    // Three buttons, the tab group and the menu's own button; a closed menu mounts none.
    expect(highlights).toBe(5);
  });

  test("gives a low item, such as a button, smaller squares, at least three rows of them", () => {
    const layer = highlightCss()(".tmb-hover-highlight");
    const size = (name: string) => Number(layer.match(new RegExp(`--tmb-hover-highlight-${name}:\\s*([\\d.]+)px`))?.[1]);
    expect(size("small-cell")).toBeLessThan(size("cell"));
    expect(26 / (size("small-cell") + size("small-gap"))).toBeGreaterThan(3);
    expect(size("small-radius")).toBeLessThan(size("small-cell") / 2);
  });

  const highlightCss = () => {
    const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
    return (selector: string) => css.match(new RegExp(`\\n\\s*${escapeRegExp(selector)} \\{([^}]*)\\}`))?.[1] ?? "";
  };

  test("is drawn under the content, never catches the pointer, and is clipped to its item and to its card's corners", () => {
    const rule = highlightCss();
    expect(rule(".tmb-hover-highlight")).toContain("pointer-events: none");
    expect(rule(".tmb-hover-highlight")).toContain("z-index: -1");
    for (const selector of [".tmb-hover-highlight", ".tmb-hover-highlight-clip"]) expect(rule(selector)).toContain("overflow: hidden");
    expect(rule(".tmb-hover-highlight")).toContain("border-radius: inherit");
  });

  test("is a mosaic of rounded squares the size of GitHub's contribution cells, with a gap, from named tokens", () => {
    const rule = highlightCss();
    const size = (name: string) => Number(rule(".tmb-hover-highlight").match(new RegExp(`${name}:\\s*(\\d+)px`))?.[1]);
    expect(size("--tmb-hover-highlight-cell")).toBeGreaterThanOrEqual(10);
    expect(size("--tmb-hover-highlight-cell")).toBeLessThanOrEqual(12);
    expect(size("--tmb-hover-highlight-gap")).toBe(3);
    expect(size("--tmb-hover-highlight-radius")).toBeGreaterThan(0);
    expect(size("--tmb-hover-highlight-radius")).toBeLessThan(size("--tmb-hover-highlight-cell") / 2);
  });

  test("has a grey, a light, a mid and a dark level, each a day and a night colour of the card's tone, darker by step", async () => {
    const { HOVER_HIGHLIGHT_LEVELS } = await import(path.join(WEB, "ui", "HoverHighlight.tsx"));
    expect(HOVER_HIGHLIGHT_LEVELS).toEqual(["grey", "light", "mid", "dark"]);
    const clip = highlightCss()(".tmb-hover-highlight-clip");
    const alphas = (HOVER_HIGHLIGHT_LEVELS as string[]).map((level) => {
      const m = clip.match(new RegExp(`--tmb-hover-highlight-${level}: light-dark\\(rgb\\(from var\\((--tone(?:-neutral)?)\\) r g b / (\\d+)%\\), rgb\\(from var\\(\\1\\) r g b / (\\d+)%\\)\\);`));
      expect({ level, defined: m !== null }).toEqual({ level, defined: true });
      return { tone: m![1], day: Number(m![2]), night: Number(m![3]) };
    });
    expect(alphas[0]!.tone).toBe("--tone-neutral");
    for (const level of alphas.slice(1)) expect(level.tone).toBe("--tone");
    for (const mode of ["day", "night"] as const) {
      const tone = alphas.slice(1).map((a) => a[mode]);
      expect(tone).toEqual([...tone].sort((x, y) => x - y));
      expect(new Set(tone).size).toBe(tone.length);
    }
  });

  test("names its waves, highlight, breath and fade in one place, and animates opacity and the scale of the wave's ring, never layout", () => {
    const rule = highlightCss();
    const token = (name: string) => Number.parseFloat(rule(".tmb-hover-highlight").match(new RegExp(`--tmb-hover-highlight-${name}:\\s*([\\d.]+)`))?.[1] ?? "NaN");
    expect(token("rise")).toBeLessThan(token("wave"));
    expect(token("lit")).toBeGreaterThan(0);
    expect(token("peak")).toBeGreaterThan(token("lit"));
    expect(token("crest")).toBeLessThanOrEqual(1);
    expect(token("breath")).toBeGreaterThanOrEqual(3);
    expect(token("breath-depth")).toBeGreaterThan(0);
    expect(token("breath-depth")).toBeLessThan(0.5);
    expect(rule(".tmb-hover-highlight-band")).toContain("tmb-hover-highlight-wave var(--tmb-hover-highlight-rise)");
    expect(rule(".tmb-hover-highlight-breath")).toContain("tmb-hover-highlight-breathe var(--tmb-hover-highlight-breath) ease-in-out var(--tmb-hover-highlight-wave) infinite");
    expect(rule(".tmb-hover-highlight-clip:not([data-lit])")).toContain("tmb-hover-highlight-out var(--tmb-hover-highlight-fade)");
    const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
    for (const name of ["wave", "breathe", "out", "spread"]) {
      const frames = css.match(new RegExp(`@keyframes tmb-hover-highlight-${name} \\{([^]*?)\\n\\}`))?.[1] ?? "";
      const properties = [...frames.matchAll(/([\w-]+):/g)].map((m) => m[1]);
      expect(new Set(properties), name).toEqual(new Set(name === "spread" ? ["--tmb-hover-highlight-grown", "opacity"] : ["opacity"]));
    }
  });

  test("repeats the pointer's wave from named tokens, never stronger than the squares' own colours, and stops it once the item is left", () => {
    const rule = highlightCss();
    const token = (name: string) => Number.parseFloat(rule(".tmb-hover-highlight").match(new RegExp(`--tmb-hover-highlight-${name}:\\s*([\\d.]+)`))?.[1] ?? "NaN");
    for (const name of ["speed", "strength", "ring"]) expect(token(name), name).toBeGreaterThan(0);
    const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
    expect(Number.parseFloat(css.match(/:root \{[^}]*--tmb-hover-highlight-period:\s*([\d.]+)/)?.[1] ?? "NaN"), "period").toBeGreaterThan(0);
    expect(token("strength")).toBe(1);
    expect(rule(".tmb-hover-highlight-ring")).toMatch(/animation: tmb-hover-highlight-spread calc\(var\(--tmb-hover-highlight-period\) \* 1s\) linear .* infinite;/);
    expect(rule(".tmb-hover-highlight-ring")).toMatch(/\n\s*opacity: 0;/);
    expect(rule(".tmb-hover-highlight-clip:not([data-lit]) .tmb-hover-highlight-ring")).toContain("animation-play-state: paused");
  });

  test("sizes the pointer's wave to its item, at most as far as its speed takes it in a period, for the ring and its squares alike", () => {
    const rule = highlightCss();
    const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
    expect(rule(".tmb-hover-highlight-clip")).toContain("--tmb-hover-highlight-reach: min(calc(var(--tmb-hover-highlight-speed) * var(--tmb-hover-highlight-period)), calc(var(--tmb-hover-highlight-item-width) + var(--tmb-hover-highlight-item-height)));");
    expect(css.match(/--tmb-hover-highlight-reach:/g)).toHaveLength(1);
    for (const side of ["top", "left"]) {
      expect(rule(".tmb-hover-highlight-ring")).toContain(`${side}: calc(-1 * var(--tmb-hover-highlight-reach));`);
      expect(rule(".tmb-hover-highlight-squares")).toContain(`${side}: var(--tmb-hover-highlight-reach);`);
    }
  });

  test("gives each square a level at random that stays the same for its grid position, and uses every level", async () => {
    const { cellLevel, HOVER_HIGHLIGHT_LEVEL_WEIGHTS } = await import(path.join(WEB, "ui", "HoverHighlight.tsx"));
    const counts = [0, 0, 0, 0];
    for (let col = -40; col < 40; col++) {
      for (let row = -40; row < 40; row++) {
        const level = cellLevel(col, row);
        expect(cellLevel(col, row)).toBe(level);
        counts[level]!++;
      }
    }
    const total = counts.reduce((a, b) => a + b, 0);
    counts.forEach((n, i) => expect(Math.abs(n / total - HOVER_HIGHLIGHT_LEVEL_WEIGHTS[i])).toBeLessThan(0.05));
    const rowOf = (row: number) => Array.from({ length: 24 }, (_, col) => cellLevel(col, row)).join("");
    expect(rowOf(0)).not.toBe(rowOf(1));
  });

  const GRID = { cell: 11, gap: 3, radius: 2 };
  type HoverHighlightModule = { HOVER_HIGHLIGHT_WAVE_GROUPS: number; mosaicWaveGroups(w: number, h: number, grid: typeof GRID): string[][]; mosaicBands(w: number, h: number, origin: { x: number; y: number }, grid: typeof GRID, seed?: number, shown?: { top: number; bottom: number }): string[][]; bandStyle(band: number): Record<string, number>; HOVER_HIGHLIGHT_BANDS: number };
  const hoverHighlightModule = async () => (await import(path.join(WEB, "ui", "HoverHighlight.tsx"))) as HoverHighlightModule;
  const squaresOf = (paths: string[]) => paths.flatMap((d) => [...d.matchAll(/M(-?[\d.]+) (-?[\d.]+)/g)].map((m) => ({ x: Number(m[1]) - GRID.radius, y: Number(m[2]) })));

  test("covers the item once with whole squares, none lying wholly outside it", async () => {
    const { mosaicBands } = await hoverHighlightModule();
    const all = mosaicBands(600, 40, { x: 100, y: 20 }, GRID).flatMap(squaresOf);
    expect(all.length).toBe(Math.ceil(603 / 14) * Math.ceil(43 / 14));
    expect(new Set(all.map((s) => `${s.x} ${s.y}`)).size).toBe(all.length);
    for (const s of all) expect(s.x + 11 > 0 && s.x < 600 && s.y + 11 > 0 && s.y < 40).toBe(true);
    for (const empty of [mosaicBands(0, 40, { x: 0, y: 0 }, GRID), mosaicBands(600, 40, { x: 0, y: 0 }, { cell: 0, gap: 0, radius: 0 })]) expect(empty.flat().join("")).toBe("");
  });

  test("splits the same squares at random into the pointer's wave groups, each spread over the whole item", async () => {
    const { mosaicBands, mosaicWaveGroups, HOVER_HIGHLIGHT_WAVE_GROUPS } = await hoverHighlightModule();
    const groups = mosaicWaveGroups(600, 40, GRID).map(squaresOf);
    const keys = (squares: { x: number; y: number }[]) => squares.map((s) => `${s.x} ${s.y}`).sort();
    expect(groups.length).toBe(HOVER_HIGHLIGHT_WAVE_GROUPS);
    expect(keys(groups.flat())).toEqual(keys(mosaicBands(600, 40, { x: 100, y: 20 }, GRID).flatMap(squaresOf)));
    for (const group of groups) {
      expect(Math.min(...group.map((s) => s.x))).toBeLessThan(60);
      expect(Math.max(...group.map((s) => s.x))).toBeGreaterThan(540);
    }
  });

  test("lights the squares band by band outward from the entry point, and is brightest there", async () => {
    const { mosaicBands, bandStyle, HOVER_HIGHLIGHT_BANDS } = await hoverHighlightModule();
    for (const x of [100, 300, 590]) {
      const mean = mosaicBands(600, 40, { x, y: 20 }, GRID).map((paths) => {
        const far = squaresOf(paths).map((s) => Math.hypot(s.x + 5.5 - x, s.y + 5.5 - 20));
        return far.reduce((a, b) => a + b, 0) / far.length;
      });
      expect(mean).toEqual([...mean].sort((a, b) => a - b));
      expect(mean[0]!).toBeLessThan(60);
    }
    const near = Array.from({ length: HOVER_HIGHLIGHT_BANDS }, (_, i) => bandStyle(i)["--tmb-hover-highlight-near"]!);
    expect(near[0]).toBe(1);
    expect(near.at(-1)).toBe(0);
    expect(near).toEqual([...near].sort((a, b) => b - a));
    expect([bandStyle(0)["--tmb-hover-highlight-turn"], bandStyle(HOVER_HIGHLIGHT_BANDS - 1)["--tmb-hover-highlight-turn"]]).toEqual([0, 1]);
  });

  test("draws a card far taller than the window only around the part shown", async () => {
    const { mosaicBands } = await hoverHighlightModule();
    const ys = mosaicBands(600, 20_000, { x: 100, y: 5_100 }, GRID, 0, { top: 5_000, bottom: 5_900 }).flatMap(squaresOf).map((s) => s.y);
    expect(Math.min(...ys)).toBeGreaterThan(4_080);
    expect(Math.min(...ys)).toBeLessThanOrEqual(4_100);
    expect(Math.max(...ys)).toBeGreaterThan(6_780);
    expect(Math.max(...ys)).toBeLessThan(6_820);
  });

  test("is never on a chart card, on Insights, on the Overview's charts or on the Code page's treemap", async () => {
    const [{ ChartCard }, { InsightCard }, { QueryClient, QueryClientProvider }, { FolderTreemap }] = await Promise.all([
      import(path.join(WEB, "ui", "charts", "ChartCard.tsx")),
      import(path.join(WEB, "views", "insights", "InsightCard.tsx")),
      import("@tanstack/react-query"),
      import(path.join(WEB, "views", "code", "FolderTreemap.tsx")),
    ]);
    const treemap = renderToStaticMarkup(createElement(FolderTreemap, { repo: null, data: { path: "src", children: [{ kind: "file", name: "a.ts", path: "src/a.ts", functions: 3 }] } }));
    expect(treemap).toContain("<svg");
    expect(treemap).not.toContain("data-hover-highlight-host");
    const chart = renderToStaticMarkup(createElement(ChartCard, { title: "Tasks", subtitle: "per day", table: { columns: ["day"], rows: [] } }, createElement("svg")));
    const loading = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(InsightCard, { title: "Tasks", subtitle: "per day", q: { error: null, refetch: () => undefined }, range: "30d", model: () => ({ empty: false }), children: () => null }),
      ),
    );
    for (const html of [chart, loading]) {
      expect(html).toContain("data-chart-card");
      expect(html.replace(/<button.*?<\/button>/gs, "")).not.toContain("tmb-hover-highlight");
      expect(html).toMatch(/^<div data-chart-card=""(?![^>]*data-hover-highlight-host)/);
    }
  });

  describe("as the pointer and the keyboard move over a card", () => {
    let lit: LitReport;
    beforeAll(async () => {
      lit = JSON.parse(await render("lit")) as LitReport;
    });

    test("lights the row the pointer enters, in its status tone and in its own box", () => {
      expect(lit.steps.before).toEqual({ hidden: true, glows: [] });
      expect(lit.steps.entered.hidden).toBe(false);
      expect(lit.steps.entered.glows).toMatchObject([{ tone: "run", lit: true, top: "40px", height: "40px" }]);
      expect(lit.steps.entered.glows[0]!.rings).toBeGreaterThan(0);
      expect(lit.steps.entered.glows[0]!.source).toBe("translate3d(100px, 20px, 0)");
    });

    test("draws a pointer-lit row's squares only in the wave's rings, which end clear, and a focused row's in its settled bands", async () => {
      const { HOVER_HIGHLIGHT_BANDS } = await import(path.join(WEB, "ui", "HoverHighlight.tsx"));
      const [entered] = lit.steps.entered.glows;
      expect(entered!.groups.join("")).not.toBe("");
      expect(entered!.squaresOutsideRings).toBe(0);
      const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
      expect(css).toMatch(/@keyframes tmb-hover-highlight-spread \{[^]*?\n {2}to \{[^}]*\n\s*opacity: 0;\n {2}\}\n\}/);
      const [focused] = lit.steps.focused.glows;
      expect(focused!.groups).toHaveLength(HOVER_HIGHLIGHT_BANDS);
      expect(focused!.squaresOutsideRings).toBeGreaterThan(0);
    });

    test("moves the wave's origin with the pointer inside the row, once per frame, by transforms and with no React render", () => {
      expect(lit.inside).toEqual({ renders: 0, framesAsked: 1, framesWaiting: 1, sourceBeforeFrame: "translate3d(100px, 20px, 0)", mutations: 0 });
      const [moved] = lit.steps.moved.glows;
      expect(moved!.source).toBe("translate3d(590px, 30px, 0)");
      expect(new Set(moved!.squares)).toEqual(new Set(["translate3d(-590px, -30px, 0)"]));
      expect(moved!.groups).toEqual(lit.steps.entered.glows[0]!.groups);
    });

    test("keeps the wave under a still pointer while the page scrolls", () => {
      expect(lit.steps.scrolled.glows[0]!.source).toBe("translate3d(590px, 35px, 0)");
    });

    test("follows no pointer outside an item, and leaves the wave of a left row where it was", () => {
      expect(lit.framesAfterLeaving).toBe(0);
      expect(lit.steps.left.glows[0]!.source).toBe(lit.steps.scrolled.glows[0]!.source);
    });

    test("lights no row that comes under the pointer while the page scrolls, until the page rests", () => {
      expect(lit.steps.passing.glows.map((g) => [g.top, g.lit])).toEqual([["40px", false]]);
      expect(lit.steps.nextRow.glows.some((g) => g.top === "80px" && g.lit)).toBe(true);
    });

    test("fades the row it leaves while the next one lights, then drops it", () => {
      expect(lit.steps.nextRow.glows.map((g) => [g.top, g.lit])).toEqual([["40px", false], ["80px", true]]);
      expect(lit.steps.left.glows.map((g) => g.lit)).toEqual([false, false]);
      expect(lit.steps.faded).toEqual({ hidden: true, glows: [] });
    });

    test("fades the row and lights nothing when the pointer goes to the card's head, nor when the keyboard focuses it", () => {
      expect(lit.steps.head.glows.map((g) => [g.top, g.lit])).toEqual([["40px", false], ["80px", false]]);
      expect(lit.steps.headFocused.glows).toEqual([]);
    });

    test("lights a row on keyboard focus from its centre, not on a click's focus, and fades on blur", () => {
      expect(lit.steps.clicked.glows).toEqual([]);
      expect(lit.steps.focused.glows).toMatchObject([{ lit: true, top: "120px" }]);
      const xs = squaresOf([lit.steps.focused.glows[0]!.groups[0]!]).map((s) => s.x + 5.5);
      expect(lit.steps.focused.glows[0]!.rings).toBe(0);
      expect(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - 300)).toBeLessThan(20);
      expect(lit.steps.blurred.glows.map((g) => g.lit)).toEqual([false]);
    });

    test("runs the wave in a focused row only while the pointer is in it", () => {
      expect(lit.steps.hoveredFocus.glows).toMatchObject([{ lit: true, top: "120px", source: "translate3d(40px, 10px, 0)" }]);
      expect(lit.steps.focusKept.glows).toEqual(lit.steps.focused.glows);
    });

    test("drops a lit row the page removes, and keeps few fading in a fast sweep", async () => {
      const { HOVER_HIGHLIGHT_TRAIL } = await import(path.join(WEB, "ui", "HoverHighlight.tsx"));
      expect(lit.steps.removed.glows).toEqual([]);
      expect(lit.steps.swept.glows.filter((g) => g.lit).map((g) => g.top)).toEqual(["320px"]);
      expect(lit.steps.swept.glows.length).toBe(HOVER_HIGHLIGHT_TRAIL + 1);
    });

    test("under reduced motion lights at once with no wave and goes at once, with every animation off", () => {
      expect(lit.steps.calmEntered.glows).toMatchObject([{ lit: true, top: "40px", rings: 0 }]);
      expect(lit.steps.calmLeft).toEqual({ hidden: true, glows: [] });
      const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
      expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\*,\s*\*::before,\s*\*::after \{\s*animation: none !important;/);
      expect(css).not.toMatch(/\.tmb-hover-highlight \{\s*display: none;/);
    });
  });
});

describe("the expanding search box", () => {
  const step = (name: string) => {
    const found = report.steps.find((s) => s.step === name);
    if (!found) throw new Error(`no step "${name}"`);
    return found;
  };

  test("starts as a named Search button with no field", () => {
    expect(step("closed")).toMatchObject({
      open: false,
      button: "Search issues",
      field: null,
    });
  });

  test("expands into its labelled field and moves focus into it", () => {
    expect(step("expanded")).toMatchObject({
      open: true,
      button: null,
      field: "Search issues",
      focus: "field",
    });
  });

  test("stays open on an outside click while it holds a query", () => {
    expect(step("outside click with a query")).toMatchObject({
      open: true,
      value: "badge",
    });
  });

  test("collapses on Escape, clearing the query, with focus back on the button", () => {
    expect(step("escape")).toMatchObject({ open: false, focus: "button" });
  });

  test("collapses on an outside click when empty, and on its close button", () => {
    expect(step("outside click when empty")).toMatchObject({
      open: false,
      button: "Search issues",
    });
    expect(step("close button")).toMatchObject({
      open: false,
      focus: "button",
    });
  });

  test("opens already expanded when a query is restored, and keeps it open", () => {
    expect(step("restored")).toMatchObject({
      open: true,
      value: "restored query",
    });
    expect(step("restored")?.focus).not.toBe("field");
    expect(step("restored after outside click")).toMatchObject({
      open: true,
      value: "restored query",
    });
  });
});

describe("numbers", () => {
  test("count up from 0 to the value, easing out, and stop on it", async () => {
    const { countAt, COUNT_UP_MS } = await import(path.join(WEB, "ui", "CountUp.tsx"));
    expect(countAt(120, 0)).toBe(0);
    expect(countAt(120, COUNT_UP_MS / 2)).toBeGreaterThan(60);
    expect(countAt(120, COUNT_UP_MS)).toBe(120);
    expect(countAt(120, COUNT_UP_MS * 3)).toBe(120);
    let last = 0;
    for (let t = 0; t <= COUNT_UP_MS; t += 30) {
      const n = countAt(120, t);
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(last);
      last = n;
    }
  });

  test("give screen readers the plain value beside the counting one", async () => {
    const { CountUp } = await import(path.join(WEB, "ui", "CountUp.tsx"));
    const html = renderToStaticMarkup(createElement(CountUp, { value: 42 }));
    expect(html).toMatch(/class="sr-only">42</);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("tabular-nums");
  });

  test("slide on digits one ch wide, padded to a constant count", async () => {
    const { SlidingNumber } = await import(path.join(WEB, "ui", "SlidingNumber.tsx"));
    for (const value of [0, 7, 59]) {
      const html = renderToStaticMarkup(createElement(SlidingNumber, { value, digits: 2 }));
      expect(html.match(/w-\[1ch\]/g)?.length).toBe(2);
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain("tabular-nums");
    }
  });
});

describe("under reduced motion", () => {
  test("counts show their value at once, and the clock shows plain digits", () => {
    expect(calm.count).toBe("448");
    expect(calm.countLater).toBe("448");
    expect(calm.slidingClock).toBe(false);
    expect(calm.clock).toMatch(/^\d\d:\d\d:\d\d$/);
  });

  test("a running time shows plain hours and minutes that turn over when its minute does", () => {
    expect(calm.slidingElapsed).toBe(false);
    expect(calm.elapsed).toBe("00:01");
    expect(calm.elapsedLater).toBe("00:02");
    expect(calm.steadyElapsed).toBe("00:01");
  });

  test("a running time renders again only when its minute changes, not each second", () => {
    expect(calm.renders).toEqual({ turning: 2, steady: 1 });
  });

  test("a running badge is still and the hover highlight still lights its item", () => {
    expect(calm.shimmer).toBe(false);
    expect(calm.badgeText).toBe("running");
    expect(calm.highlightLitOnEnter).toBe(true);
  });
});
