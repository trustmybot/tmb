// The dashboard's chart building blocks: each draws from its props alone with every value and label
// in words, tells series apart by pattern and word rather than colour, shows a status series with
// the Badge's icon and word, offers its rows as a table and a CSV, and grows its bars only once.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CardReport, MotionReport } from "./charts-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const RENDER = path.join(import.meta.dir, "charts-render.ts");
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
// The web's .tsx is imported at run time, as the other dashboard tests do: the root typecheck has no JSX or DOM.
const { BarList, ChartCard, ColumnChart, csvCell, Histogram, Legend, MAX_LEGEND_ENTRIES, MAX_NAMED_SERIES, placeMarkers, RateTile, SERIES_PATTERNS, seriesLook, StackedBar, toCsv } = await import(path.join(WEB, "ui", "index.ts"));
const { foldSeries, seriesLooks } = await import(path.join(WEB, "ui", "charts", "series.ts"));
const { statusLook } = await import(path.join(WEB, "shared", "status.ts"));

type Series = { key: string; label?: string; slot?: number; other?: boolean; kind?: "status" };
type Placed = { lane: number; left: number; right: number };
const html = (element: ReactElement) => renderToStaticMarkup(element);
/** The markup's words: text between tags and the labels screen readers read. */
const words = (markup: string) => [...markup.matchAll(/>([^<]+)</g), ...markup.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]!).join(" | ");

const MODELS: Series[] = [
  { key: "opus", label: "opus", slot: 0 },
  { key: "sonnet", label: "sonnet", slot: 1 },
  { key: "other", label: "other", other: true },
];
const status = (key: string, slot = 0): Series => ({ key, kind: "status", slot, ...statusLook(key) });
const named = (count: number, noun: string): Series[] => Array.from({ length: count }, (_, slot) => ({ key: `s${slot}`, label: `${noun} ${slot}`, slot }));

describe("each building block draws from its props alone, every value and label in words", () => {
  test("ColumnChart, plain: one labelled column per day, a missing value as 0 and a day not measured without a column", () => {
    const markup = html(
      createElement(ColumnChart, {
        label: "Closed tasks peaked on Dec 2",
        series: [{ key: "closed", label: "closed tasks", slot: 0 }],
        categories: [
          { key: "d1", label: "Dec 1", values: { closed: 4 } },
          { key: "d2", label: "Dec 2", values: { closed: 9 } },
          { key: "d3", label: "Dec 3", values: {} },
          { key: "d4", label: "Dec 4", values: { closed: 2 }, notMeasured: true },
        ],
      }),
    );
    const text = words(markup);
    expect(markup).toContain('role="group" aria-label="Closed tasks peaked on Dec 2"');
    for (const label of ["Dec 1: 4", "Dec 2: 9", "Dec 1", "Dec 2", "Dec 3", "Dec 4"]) expect(text).toContain(label);
    expect(text).not.toContain("Dec 4: 2");
    expect(/data-category="d4" data-not-measured=""><text/.test(markup)).toBe(true);
    expect(markup.match(/data-bar=""/g)).toHaveLength(2);
  });

  test("ColumnChart, stacked: each series' share of a day is its own labelled, focusable bar", () => {
    const markup = html(
      createElement(ColumnChart, {
        label: "opus used most tokens",
        series: MODELS,
        categories: [
          { key: "d1", label: "Dec 1", values: { opus: 1200, sonnet: 300, other: 45 } },
          { key: "d2", label: "Dec 2", values: { opus: 800, sonnet: 650 } },
        ],
      }),
    );
    const text = words(markup);
    for (const label of ["Dec 1, opus: 1,200", "Dec 1, sonnet: 300", "Dec 1, other: 45", "Dec 2, opus: 800", "Dec 2, sonnet: 650"]) expect(text).toContain(label);
    expect(markup.match(/tabindex="0"/g)).toHaveLength(5);
  });

  test("ColumnChart, grouped: each series' column side by side from zero, in its own pattern, and a value left out draws no column", () => {
    const markup = html(
      createElement(ColumnChart, {
        label: "Period 2 used fewer tokens",
        series: [
          { key: "period1", label: "Period 1", slot: 0 },
          { key: "period2", label: "Period 2", slot: 1 },
        ],
        categories: [
          { key: "day-1", label: "Day 1", values: { period1: 100, period2: 80 } },
          { key: "day-2", label: "Day 2", values: { period1: 50 } },
        ],
        grouped: true,
      }),
    );
    const text = words(markup);
    for (const label of ["Day 1, Period 1: 100", "Day 1, Period 2: 80", "Day 2, Period 1: 50"]) expect(text).toContain(label);
    expect(text).not.toContain("Day 2, Period 2");
    expect(markup.match(/data-bar=""/g)).toHaveLength(3);
    expect(markup).toContain('data-pattern="solid"');
    expect(markup).toContain('data-pattern="hatch"');
  });

  test("BarList: one row per item with its label, its value and its marker as text", () => {
    const markup = html(
      createElement(BarList, {
        label: "bun test is the slowest check",
        valueLabel: "p95",
        items: [
          { key: "test", label: "bun test", value: 42, marker: { label: "p50", value: 30 }, basis: "on 12 runs" },
          { key: "lint", label: "lint", value: 7 },
        ],
      }),
    );
    const text = words(markup);
    for (const label of ["bun test", "p95 42 · p50 30", "lint", "p95 7"]) expect(text).toContain(label);
    expect(markup).toContain('data-marker="p50"');
    expect(markup).toContain('aria-label="bun test: p95 42 · p50 30, on 12 runs"');
    expect(markup).toContain(">on 12 runs</text>");
  });

  test("Histogram: bucket counts in words, and each marked value with an arrow and a label", () => {
    const markup = html(
      createElement(Histogram, {
        label: "Most runs end within a minute",
        buckets: [
          { from: 0, to: 30, count: 12 },
          { from: 30, to: 60, count: 5 },
          { from: 60, to: 120, count: 1 },
        ],
        markers: [
          { label: "median", value: 20 },
          { label: "p90", value: 70 },
          { label: "far", value: 500 },
        ],
        noun: (n: number) => (n === 1 ? "run" : "runs"),
      }),
    );
    const text = words(markup);
    for (const label of ["0 to 30: 12 runs", "30 to 60: 5 runs", "60 to 120: 1 run", "median 20", "p90 70", "far 500"]) expect(text).toContain(label);
    for (const key of ["median", "p90", "far"]) expect(markup).toMatch(new RegExp(`data-marker="${key}"[^]*?<path d="M`));
  });

  test("Histogram's marker labels never overlap, however close their values", () => {
    const placed: Placed[] = placeMarkers(
      [
        { key: "p50", x: 100, text: "p50 1.2s" },
        { key: "p95", x: 104, text: "p95 1.3s" },
        { key: "max", x: 108, text: "max 1.4s" },
        { key: "far", x: 400, text: "far 9s" },
      ],
      320,
    );
    for (const a of placed) {
      for (const b of placed) {
        if (a === b || a.lane !== b.lane) continue;
        expect(a.right <= b.left || b.right <= a.left).toBe(true);
      }
      expect(a.left).toBeGreaterThanOrEqual(0);
      expect(a.right).toBeLessThanOrEqual(320);
    }
    expect(new Set(placed.slice(0, 3).map((m) => m.lane)).size).toBe(3);
  });

  test("StackedBar: each segment's word, value and share", () => {
    const markup = html(createElement(StackedBar, { label: "Most reviews pass", segments: [{ series: status("pass", 0), value: 6 }, { series: status("fail", 1), value: 2 }] }));
    const text = words(markup);
    for (const label of ["pass: 6 (75%)", "fail: 2 (25%)", "pass", "fail", "6 (75%)", "2 (25%)"]) expect(text).toContain(label);
  });

  test("RateTile: the rate, its numerator and denominator in words, and 'not measured' with nothing to divide by", () => {
    const measured = html(createElement(RateTile, { title: "First-pass rate", numerator: 3, denominator: 4, of: "tasks", did: "passed their first review" }));
    expect(words(measured)).toContain("75%");
    expect(words(measured)).toContain("3 of 4 tasks passed their first review");
    const few = html(createElement(RateTile, { title: "First-pass rate", numerator: 3, denominator: 4, of: "tasks", did: "passed", few: "few tasks" }));
    expect(words(few)).toContain("3 of 4 tasks passed, few tasks");
    const empty = html(createElement(RateTile, { title: "First-pass rate", numerator: 0, denominator: 0, of: "tasks", did: "passed their first review" }));
    expect(words(empty)).toContain("not measured");
    expect(words(empty)).not.toContain("%");
  });

  test("ChartCard: title, subtitle, chart, legend with values, note and the menu", () => {
    const markup = html(
      createElement(
        ChartCard,
        {
          title: "Tokens per day",
          subtitle: "by model, last 30 days",
          table: { columns: ["Day", "Tokens"], rows: [["Dec 1", 1500]] },
          legend: [
            { series: MODELS[0]!, value: "1,500" },
            { series: MODELS[1]!, value: "300" },
          ],
          note: "4 runs not measured",
        },
        createElement("p", null, "the chart"),
      ),
    );
    const text = words(markup);
    for (const label of ["Tokens per day", "by model, last 30 days", "the chart", "opus", "1,500", "sonnet", "300", "4 runs not measured", "View as table", "Download CSV"]) expect(text).toContain(label);
    expect(markup).toContain("tmb-card");
  });
});

describe("series are told apart by pattern and word, not by colour alone", () => {
  test("the first four patterns are solid, diagonal hatch, dots and outline, and there is one for every legend entry", () => {
    expect([...SERIES_PATTERNS].slice(0, 4)).toEqual(["solid", "hatch", "dots", "outline"]);
    expect(new Set(SERIES_PATTERNS).size).toBe(SERIES_PATTERNS.length);
    expect(SERIES_PATTERNS.length).toBeGreaterThanOrEqual(MAX_LEGEND_ENTRIES);
  });

  test("neighbouring slots, status series among them, and the other series each have a pattern of their own", () => {
    const series = [...Array.from({ length: MAX_NAMED_SERIES }, (_, slot) => (slot % 3 === 1 ? status(slot % 2 ? "failed" : "passed", slot) : { key: `s${slot}`, label: `series ${slot}`, slot })), MODELS[2]!];
    const looks: { pattern: string }[] = seriesLooks(series);
    expect(new Set(looks.map((l) => l.pattern)).size).toBe(MAX_LEGEND_ENTRIES);
  });

  test("a series' look comes from its slot alone, whichever series stand beside it and in whatever order", () => {
    const all = named(12, "model");
    const alone = new Map(all.map((s) => [s.key, seriesLook(s)]));
    for (const shown of [all, [...all].reverse(), all.filter((_, i) => i % 3 === 0)]) {
      for (const look of seriesLooks(shown) as { key: string }[]) expect(look).toEqual(alone.get(look.key));
    }
  });

  test("slots past the patterns repeat one in another tint, no two looks alike under 28 apart and none drawn at another size", () => {
    const many = named(28, "model");
    const looks: { pattern: string; colour: string }[] = seriesLooks(many);
    expect(new Set(looks.map((l) => `${l.pattern} ${l.colour}`)).size).toBe(28);
    const drawn = new Map<string, Set<string>>();
    for (const [, pattern, rest] of html(createElement(Legend, { entries: many.slice(0, MAX_LEGEND_ENTRIES).map((series) => ({ series })) })).matchAll(/<pattern[^>]*?data-pattern="([^"]+)"([^>]*)>/g)) drawn.set(pattern!, (drawn.get(pattern!) ?? new Set()).add(rest!));
    expect(drawn.get("solid")!.size).toBe(1);
    expect(html(createElement(ColumnChart, { label: "x", series: many, categories: [{ key: "d", label: "Dec 1", values: { s0: 1, s1: 1 } }] }))).not.toContain("scale(");
  });

  test("a chart whose marks take focus is a group, so a screen reader reaches them; one with none is an image", () => {
    const chart = (values: Record<string, number>) => html(createElement(ColumnChart, { label: "x", series: [MODELS[0]!], categories: [{ key: "d", label: "Dec 1", values }] }));
    expect(chart({ opus: 2 })).toMatch(/<svg role="group"[^]*tabindex="0"/);
    expect(chart({})).toContain('<svg role="img"');
    expect(chart({})).not.toContain("tabindex");
    const buckets = (count: number) => html(createElement(Histogram, { label: "x", buckets: [{ from: 0, to: 1, count }], markers: [] }));
    expect(buckets(1)).toContain('<svg role="group"');
    expect(buckets(0)).toContain('<svg role="img"');
    expect(html(createElement(BarList, { label: "x", items: [{ key: "a", label: "a", value: 1 }] }))).toContain('<svg role="group"');
    expect(html(createElement(StackedBar, { label: "x", segments: [{ series: status("pass"), value: 1 }] }))).toContain('<svg role="group"');
  });

  test("past the series a chart names, the first keep their place and the rest fold into one other series", () => {
    const many = named(MAX_LEGEND_ENTRIES + 3, "tool");
    const folded = foldSeries(many);
    expect(folded.series.map((s: Series) => s.key)).toEqual([...many.slice(0, MAX_NAMED_SERIES).map((s) => s.key), "other"]);
    expect(folded.series.at(-1)).toEqual({ key: "other", label: "other", other: true });
    expect(folded.drawnKey("s0")).toBe("s0");
    expect(folded.drawnKey(`s${MAX_LEGEND_ENTRIES + 2}`)).toBe("other");
    expect(foldSeries(many.slice(0, MAX_NAMED_SERIES)).series).toEqual(many.slice(0, MAX_NAMED_SERIES));
    expect(foldSeries(many.slice(0, MAX_NAMED_SERIES + 1)).series.at(-1)).toMatchObject({ other: true });
  });

  test("a ColumnChart given more series than the legend's limit stacks the rest as one other series", () => {
    const many = named(MAX_LEGEND_ENTRIES + 3, "tool");
    const values = Object.fromEntries(many.map((s) => [s.key, 1]));
    const markup = html(createElement(ColumnChart, { label: "x", series: many, categories: [{ key: "d", label: "Dec 1", values }] }));
    expect(markup.match(/data-pattern=/g)).toHaveLength(MAX_LEGEND_ENTRIES);
    expect(new Set([...markup.matchAll(/data-pattern="([^"]+)"/g)].map((m) => m[1])).size).toBe(MAX_LEGEND_ENTRIES);
    expect(markup).toContain('aria-label="Dec 1, other: 4"');
    expect(markup).not.toContain(`tool ${MAX_LEGEND_ENTRIES - 1}`);
  });

  test("a StackedBar given more segments than the legend's limit draws the rest as one other segment", () => {
    const segments = Array.from({ length: MAX_LEGEND_ENTRIES + 2 }, (_, i) => ({ series: { key: `s${i}`, label: `cause ${i}`, slot: i }, value: 1 }));
    const markup = html(createElement(StackedBar, { label: "x", segments }));
    expect(markup.match(/data-segment=/g)).toHaveLength(MAX_LEGEND_ENTRIES);
    expect(new Set([...markup.matchAll(/data-pattern="([^"]+)"/g)].map((m) => m[1])).size).toBe(MAX_LEGEND_ENTRIES);
    expect(markup).toMatch(/data-segment="other"[^]*?>other<[^]*?>3 \(30%\)</);
  });

  test("two series of one chart differ in the markup by their pattern and their legend word", () => {
    const markup = html(createElement(Legend, { entries: [{ series: MODELS[0]!, value: "10" }, { series: MODELS[1]!, value: "20" }] }));
    expect(markup).toMatch(/data-series="opus"[^]*?data-swatch="solid"[^]*?data-pattern="solid"[^]*?>opus<[^]*?>10</);
    expect(markup).toMatch(/data-series="sonnet"[^]*?data-swatch="hatch"[^]*?data-pattern="hatch"[^]*?<line[^]*?>sonnet<[^]*?>20</);
    const chart = html(createElement(ColumnChart, { label: "x", series: MODELS, categories: [{ key: "d", label: "Dec 1", values: { opus: 1, sonnet: 1, other: 1 } }] }));
    expect(chart).toContain('data-pattern="dense-dots"');
    expect(chart).toMatch(/<circle /);
  });

  test("ordinary series take the teal steps and the grey, status series their status's tone", () => {
    expect(seriesLook(MODELS[0]!).colour).toBe("var(--tmb-chart-series-0)");
    expect(seriesLook(MODELS[2]!).colour).toBe("var(--tmb-chart-other)");
    expect(seriesLook(status("failed")).colour).toBe("var(--tone-bad)");
  });

  test("a status series shows the Badge's icon and word for its status", () => {
    const markup = html(createElement(Legend, { entries: [{ series: status("passed", 0) }, { series: status("failed", 1) }] }));
    for (const key of ["passed", "failed"]) {
      const { icon, word, tone } = statusLook(key);
      const iconSvg = html(createElement(icon, { size: 12 }));
      const pathData = /<path d="([^"]+)"/.exec(iconSvg)![1]!;
      expect(markup).toMatch(new RegExp(`data-series="${key}"[^]*?tmb-tone-${tone}[^]*?${pathData.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^]*?>${word}<`));
    }
  });

  test("the legend shows at most its limit of entries and counts the rest", () => {
    const many = named(MAX_LEGEND_ENTRIES + 3, "tool").map((series) => ({ series }));
    const markup = html(createElement(Legend, { entries: many }));
    expect(markup.match(/data-series=/g)).toHaveLength(MAX_LEGEND_ENTRIES);
    expect(markup).toContain("and 3 more");
  });
});

describe("the rows as a table and as CSV", () => {
  let report: CardReport;
  beforeAll(async () => {
    const proc = Bun.spawn(["bun", RENDER, "card"], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`charts-render.ts card exited ${code}: ${err}`);
    report = JSON.parse(out) as CardReport;
  });

  test("View as table swaps the chart for a table whose caption takes focus and which holds every row", () => {
    expect(report.before).toEqual({ table: false, svg: true });
    expect(report.menuItems).toEqual(["View as table", "Download CSV"]);
    expect(report.after).toMatchObject({ table: true, svg: false, focus: "caption", caption: "Tokens per day: by model, last 30 days" });
    expect(report.after.rows).toEqual([
      ["Day", "Model", "Tokens"],
      ["Dec 1", 'opus "big", fast', "1200"],
      ["Dec 2", "line\nbreak", "300"],
    ]);
  });

  test("Download CSV gives the same rows, quoting commas, quotes and line breaks", () => {
    expect(report.fileName).toBe("tokens-per-day.csv");
    expect(report.csv).toBe('Day,Model,Tokens\r\nDec 1,"opus ""big"", fast",1200\r\nDec 2,"line\nbreak",300\r\n');
  });

  test("a cell is quoted only when it needs to be", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell(12)).toBe("12");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("a\rb")).toBe('"a\rb"');
    expect(toCsv({ columns: ["a"], rows: [] })).toBe("a\r\n");
  });
});

describe("bars grow once on first show", () => {
  let motion: MotionReport;
  let calm: MotionReport;
  beforeAll(async () => {
    const run = async (mode: string) => {
      const proc = Bun.spawn(["bun", RENDER, mode], { stdout: "pipe", stderr: "pipe" });
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      if (code !== 0) throw new Error(`charts-render.ts ${mode} exited ${code}: ${err}`);
      return JSON.parse(out) as MotionReport;
    };
    [motion, calm] = await Promise.all([run("motion"), run("calm")]);
  });

  const atFull = (transform: string) => transform === "none" || transform === "scaleY(1)";

  test("on first show the bars start collapsed and grow to their full size", () => {
    expect(motion.firstShow.length).toBeGreaterThan(0);
    expect(motion.firstShow.some((t) => !atFull(t))).toBe(true);
    expect(motion.grown.every(atFull)).toBe(true);
  });

  test("a re-render with new data, new days included, does not replay the growth", () => {
    for (const sample of motion.afterNewData) {
      expect(sample.length).toBeGreaterThan(motion.grown.length);
      expect(sample.every(atFull)).toBe(true);
    }
  });

  test("under reduced motion the bars show at their final size at once", () => {
    expect(calm.firstShow.length).toBeGreaterThan(0);
    expect(calm.firstShow.every(atFull)).toBe(true);
  });

  test("on the server, without reduced motion, the first render starts collapsed", () => {
    const markup = html(createElement(ColumnChart, { label: "x", series: [MODELS[0]!], categories: [{ key: "d", label: "Dec 1", values: { opus: 1 } }] }));
    expect(markup).toContain("scaleY(0)");
  });
});
