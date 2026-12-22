// The dashboard skin's motion on data: one status map giving every badge an icon and its word, a
// shimmer on running badges alone, the spotlight's tone per row and card, search boxes that expand
// from a Search button, and numbers that count up once and clock digits of one width.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { escapeRegExp, textOf } from "./html-text.ts";
import type { CalmReport, LitReport, SkinMotionReport, SpotReport } from "./skin-motion-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const RENDER = path.join(import.meta.dir, "skin-motion-render.ts");

type Look = { tone: string; icon: unknown; word: string };
type StatusModule = {
  STATUS: Record<string, Look>;
  TONES: readonly string[];
  statusLook(v: unknown): Look;
  isRunning(v: unknown): boolean;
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
    const { ISSUE_STATUSES } = await import(path.join(WEB, "..", "..", "engine", "record", "values.ts"));
    for (const value of ISSUE_STATUSES as readonly string[]) expect(status.STATUS[value], value).toBeDefined();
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
      expect(html.includes("tmb-shimmer"), value).toBe(status.isRunning(value));
    }
    expect(
      Object.keys(status.STATUS)
        .filter((v) => status.isRunning(v))
        .sort(),
    ).toEqual(["in_progress", "running"]);
  });
});

describe("the spotlight", () => {
  test("takes a row's own tone, else its status badge's, else its card's, else the success tone", async () => {
    const at = JSON.parse(await render("spotlight")) as SpotReport;
    expect(at["card a"]).toEqual({ tone: "ok", row: "plain" });
    expect(at["card b"]?.tone).toBe("run");
    expect(at["card c"]?.tone).toBe("bad");
    expect(at["card d"]).toBeNull();
    expect(at["toned e"]).toEqual({ tone: "warn", row: null });
  });

  const spotCss = () => {
    const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
    return (selector: string) => css.match(new RegExp(`\\n\\s*${escapeRegExp(selector)} \\{([^}]*)\\}`))?.[1] ?? "";
  };

  test("is drawn under the content, never catches the pointer, and goes dark under reduced motion", () => {
    const rule = spotCss();
    expect(rule(".tmb-spot")).toContain("pointer-events: none");
    expect(rule(".tmb-spot")).toContain("z-index: -1");
    const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.tmb-spot \{\s*display: none;/);
  });

  test("is a mosaic of rounded squares the size of GitHub's contribution cells, with a gap, from named tokens", () => {
    const rule = spotCss();
    const size = (name: string) => Number(rule(".tmb-spot").match(new RegExp(`${name}:\\s*(\\d+)px`))?.[1]);
    expect(size("--tmb-spot-cell")).toBeGreaterThanOrEqual(10);
    expect(size("--tmb-spot-cell")).toBeLessThanOrEqual(12);
    expect(size("--tmb-spot-gap")).toBe(3);
    expect(size("--tmb-spot-radius")).toBeGreaterThan(0);
    expect(size("--tmb-spot-radius")).toBeLessThan(size("--tmb-spot-cell") / 2);
    expect(size("--tmb-spot-reach")).toBeGreaterThan(size("--tmb-spot-cell") * 4);
  });

  test("has a grey, a light, a mid and a dark level, each a day and a night colour of the card's tone, darker by step", async () => {
    const { SPOT_LEVELS } = await import(path.join(WEB, "ui", "Spotlight.tsx"));
    expect(SPOT_LEVELS).toEqual(["grey", "light", "mid", "dark"]);
    const clip = spotCss()(".tmb-spot-clip");
    const alphas = (SPOT_LEVELS as string[]).map((level) => {
      const m = clip.match(new RegExp(`--tmb-spot-${level}: light-dark\\(rgb\\(from var\\((--tone(?:-neutral)?)\\) r g b / (\\d+)%\\), rgb\\(from var\\(\\1\\) r g b / (\\d+)%\\)\\);`));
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

  test("fades in and out, and between a row and the whole card, over one named duration", () => {
    const rule = spotCss();
    expect(rule(".tmb-spot")).toMatch(/--tmb-spot-fade:\s*[\d.]+m?s/);
    expect(rule(".tmb-spot")).toContain("opacity: 0");
    expect(rule(".tmb-spot")).toContain("transition: opacity var(--tmb-spot-fade)");
    expect(rule(".tmb-spot[data-lit]")).toContain("opacity: 1");
    expect(rule(".tmb-spot-clip")).toContain("transition: clip-path var(--tmb-spot-fade)");
    expect(rule(".tmb-spot-mosaic")).toContain("animation: tmb-spot-in var(--tmb-spot-fade)");
  });

  test("gives each square a level at random that stays the same for its grid position, and uses every level", async () => {
    const { cellLevel, SPOT_LEVEL_WEIGHTS } = await import(path.join(WEB, "ui", "Spotlight.tsx"));
    const counts = [0, 0, 0, 0];
    for (let col = -40; col < 40; col++) {
      for (let row = -40; row < 40; row++) {
        const level = cellLevel(col, row);
        expect(cellLevel(col, row)).toBe(level);
        counts[level]!++;
      }
    }
    const total = counts.reduce((a, b) => a + b, 0);
    counts.forEach((n, i) => expect(Math.abs(n / total - SPOT_LEVEL_WEIGHTS[i])).toBeLessThan(0.05));
    const rowOf = (row: number) => Array.from({ length: 24 }, (_, col) => cellLevel(col, row)).join("");
    expect(rowOf(0)).not.toBe(rowOf(1));
  });

  test("lights squares as a soft wave from the centre: strongest near it, fading to none at the reach, none before it grows", async () => {
    const { waveStrength } = await import(path.join(WEB, "ui", "Spotlight.tsx"));
    const at = (d: number, reach = 150, edge = 0.5) => waveStrength(d, reach, edge, 0, 14);
    expect(at(0)).toBeGreaterThan(0.7);
    expect(at(0)).toBeLessThanOrEqual(1);
    const falloff = [0, 30, 60, 90, 120].map((d) => waveStrength(d, 150, 0.5, 0, 14) / (1 - 0.22 * (0.5 + 0.5 * Math.cos((2 * Math.PI * d) / 70))));
    expect(falloff).toEqual([...falloff].sort((x, y) => y - x));
    expect(at(150)).toBe(0);
    expect(at(500)).toBe(0);
    expect(at(0, 0)).toBe(0);
    expect(waveStrength(140, 150, 1, 0, 14)).toBeGreaterThan(waveStrength(140, 150, 0, 0, 14));
  });

  test("eases the lit centre and the wave's reach after the pointer, the same at any frame rate, with no jump", async () => {
    const { ease, SPOT_FOLLOW_MS } = await import(path.join(WEB, "ui", "Spotlight.tsx"));
    const one = ease(0, 100, 16, SPOT_FOLLOW_MS);
    expect(one).toBeGreaterThan(0);
    expect(one).toBeLessThan(50);
    const twoHalves = ease(ease(0, 100, 8, SPOT_FOLLOW_MS), 100, 8, SPOT_FOLLOW_MS);
    expect(twoHalves).toBeCloseTo(one, 9);
    expect(ease(0, 100, 0, SPOT_FOLLOW_MS)).toBe(0);
    expect(ease(0, 100, 5000, SPOT_FOLLOW_MS)).toBeCloseTo(100, 6);
  });

  test("is never on a chart card, on Insights or on the Overview's charts", async () => {
    const [{ ChartCard }, { InsightCard }, { QueryClient, QueryClientProvider }] = await Promise.all([
      import(path.join(WEB, "ui", "charts", "ChartCard.tsx")),
      import(path.join(WEB, "views", "insights", "InsightCard.tsx")),
      import("@tanstack/react-query"),
    ]);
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
      expect(html).not.toContain("tmb-spot");
      expect(html).not.toContain("data-spot-host");
    }
  });

  test("lights in its card's status tone under a mouse, and stays drawn but unlit after the mouse leaves so it can fade", async () => {
    const steps = JSON.parse(await render("lit")) as LitReport;
    expect(steps.before).toMatchObject({ hidden: true, lit: false });
    expect(steps.over).toMatchObject({ hidden: false, lit: true, tone: "run" });
    expect(steps.over.clip).toMatch(/^inset\(/);
    expect(steps.left).toMatchObject({ hidden: false, lit: false, tone: "run" });
  });

  test("goes dark when reduced motion turns on while it is lit", async () => {
    const steps = JSON.parse(await render("lit")) as LitReport;
    expect(steps.relit).toMatchObject({ hidden: false, lit: true });
    expect(steps.calmed).toMatchObject({ hidden: true, lit: false });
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

  test("a running badge is still and the spotlight never lights", () => {
    expect(calm.shimmer).toBe(false);
    expect(calm.badgeText).toBe("running");
    expect(calm.spotLitAfterMove).toBe(false);
  });
});
