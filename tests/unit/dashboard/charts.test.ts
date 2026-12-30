// The dashboard's chart building blocks: each draws from its props alone with every value and label
// in words, tells series apart by pattern and word rather than colour, shows a status series with
// the Badge's icon and word, offers its rows as a table and a CSV, and grows its bars only once.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CardReport, FullReport, MotionReport, RowsReport, ScatterReport } from "./charts-render.ts";

setDefaultTimeout(30_000);

const RENDER = path.join(import.meta.dir, "charts-render.ts");
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
// The web's .tsx is imported at run time, as the other dashboard tests do: the root typecheck has no JSX or DOM.
const { BarList, BoxPlot, CalendarHeatmap, changeWords, ChartCard, ChartTableView, ColumnChart, csvCell, Donut, Heatmap, Histogram, KpiTile, Legend, LineChart, logTicks, MAX_LEGEND_ENTRIES, MAX_NAMED_SERIES, MAX_SLICES, placeMarkers, RateTile, ScatterPlot, shortNames, SERIES_PATTERNS, seriesLook, Sparkline, squarify, StackedBar, tileLines, toCsv, Treemap } = await import(path.join(WEB, "ui", "index.ts"));
const { groupSeriesIntoOther, seriesLooks } = await import(path.join(WEB, "ui", "charts", "series.ts"));
const { figureColumns, sortedPlaces } = await import(path.join(WEB, "ui", "charts", "tableSort.ts"));
const { shiftInside, textWidth } = await import(path.join(WEB, "ui", "charts", "parts.tsx"));
const { spareHeightOf } = await import(path.join(WEB, "ui", "charts", "spareHeight.ts"));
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

/** What charts-render.ts saw of the charts in a page, in one of its modes. */
async function rendered<T>(mode: string): Promise<T> {
  const proc = Bun.spawn(["bun", RENDER, mode], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`charts-render.ts ${mode} exited ${code}: ${err}`);
  return JSON.parse(out) as T;
}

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

describe("Treemap", () => {
  const tiles = [
    { key: "dashboard", label: "dashboard", value: 600, basis: "on 12 runs" },
    { key: "engine", label: "engine", value: 300, href: "#/issues/1" },
    { key: "none", label: "no area", value: 99, apart: true, onOpen: () => {} },
    { key: "tiny", label: "host-adapters", value: 1 },
  ];
  const markup = html(createElement(Treemap, { label: "dashboard used the most", tiles, apartLabel: "Dashed: no area" }));

  test("each tile carries its name and value as text, and its label says what it rests on", () => {
    expect(markup).toContain('role="group" aria-label="dashboard used the most"');
    for (const text of [">dashboard</text>", ">600</text>", ">engine</text>", ">300</text>", 'aria-label="dashboard: 600, on 12 runs"']) expect(markup).toContain(text);
    expect(markup.match(/data-tile=/g)).toHaveLength(4);
    expect(markup.match(/tabindex="0"/gi)).toHaveLength(4);
  });

  test("a tile opens a page as a link, does something as a button, or is neither", () => {
    expect(markup).toMatch(/<a href="#\/issues\/1"[^>]*aria-label="engine: 300"/);
    expect(markup).toMatch(/<g role="button"[^>]*aria-label="no area: 99"/);
    expect(markup).toMatch(/<g role="img"[^>]*aria-label="dashboard/);
  });

  test("a tile that stands apart is told by a dashed outline the key names, and a tile too small for its name is named under the chart", () => {
    expect(markup).toMatch(/data-tile="none"[^]*?stroke-dasharray:4 3/);
    expect(markup).toMatch(/data-apart-key=""[^]*Dashed: no area/);
    expect(markup).toMatch(/Tiles too small for a name: <?[^<]*host-adapters 1/);
    expect(markup).not.toContain(">host-adapters</text>");
  });

  test("with no value there is no tile and nothing to focus", () => {
    const empty = html(createElement(Treemap, { label: "x", tiles: [{ key: "a", label: "a", value: 0 }] }));
    expect(empty).toContain('role="img"');
    expect(empty).not.toContain("data-tile");
  });

  test("a tile shows as many whole lines as it has room for, and no name cut to nothing", () => {
    expect(tileLines("dashboard", "1.2M", 200, 60)).toEqual(["dashboard", "1.2M"]);
    expect(tileLines("dashboard", "1.2M", 200, 24)).toEqual(["dashboard"]);
    expect(tileLines("dashboard", "1.2M", 24, 60)).toEqual([]);
    expect(tileLines("dashboard", "1.2M", 200, 10)).toEqual([]);
  });

  test("squarify fills the whole rectangle, each cell's area its share", () => {
    const cells = squarify([{ value: 6 }, { value: 3 }, { value: 1 }, { value: 0 }], { x: 0, y: 0, w: 100, h: 50 }) as { value: number; w: number; h: number }[];
    expect(cells).toHaveLength(3);
    for (const cell of cells) expect(cell.w * cell.h).toBeCloseTo((cell.value / 10) * 5000, 6);
  });
});

describe("Donut", () => {
  const slices = (values: number[]) => values.map((value, slot) => ({ series: { key: `m${slot}`, label: `m${slot}`, slot }, value }));
  const donut = (values: number[]) => html(createElement(Donut, { label: "Share of runs", slices: slices(values), unit: "runs" }));

  test("each slice says its name, value and share, with the total as text in the middle", () => {
    const markup = donut([30, 10]);
    expect(words(markup)).toContain("m0: 30 of 40 runs, 75%");
    expect(words(markup)).toContain("m1: 10 of 40 runs, 25%");
    expect(markup).toMatch(/data-donut-total="">40</);
  });

  test("past the first five the rest are one other slice, and no two slices share a pattern", () => {
    const markup = donut([30, 20, 15, 10, 9, 8, 8]);
    expect(markup.match(/data-slice=/g)).toHaveLength(MAX_SLICES + 1);
    expect(words(markup)).toContain("other: 16 of 100 runs, 16%");
    const given = [30, 20, 15, 10, 9, 8, 8].map((_, slot) => ({ key: `m${slot}`, slot }));
    const patterns = seriesLooks(groupSeriesIntoOther(given, MAX_SLICES).series).map((look: { pattern: string }) => look.pattern);
    expect(new Set(patterns).size).toBe(patterns.length);
  });

  test("every slice is named on the page, beside it or in the legend, however small", () => {
    const text = donut([960, 10, 10, 10, 10]).replace(/aria-label="[^"]*"/g, "");
    for (const name of ["m0", "m1", "m2", "m3", "m4"]) expect(text).toContain(`>${name}<`);
  });
});

describe("BoxPlot", () => {
  const boxed = { key: "opus", label: "opus", median: 20, mean: 25, q1: 10, q3: 40, p10: 5, p90: 80, values: null, basis: "40 runs" };
  const few = { key: "haiku", label: "haiku", median: 6, mean: 7, q1: null, q3: null, p10: null, p90: null, values: [3, 6, 12], basis: "3 runs" };
  const plot = (rows: object[]) => html(createElement(BoxPlot, { label: "Tokens per run", rows, fewLabel: "few runs" }));

  test("a row's quartiles, median, average and whiskers are drawn and said in words, with a key for each mark", () => {
    const markup = plot([boxed]);
    for (const mark of ["data-box", "data-median", "data-mean", "data-whiskers"]) expect(markup).toContain(mark);
    expect(words(markup)).toContain("opus: median 20, average 25, middle half 10 to 40, 10th to 90th percentile 5 to 80, on 40 runs");
    for (const key of ["box: middle half", "line: median", "diamond: average", "whiskers: 10th to 90th percentile"]) expect(markup).toContain(key);
  });

  test("without its outer percentiles a row has no whiskers and says none", () => {
    const markup = plot([{ ...boxed, p10: null, p90: null }]);
    expect(markup).toContain("data-box");
    expect(markup).not.toContain("data-whiskers");
    expect(words(markup)).not.toContain("percentile");
  });

  test("a row on few values draws each as a point, no box, and says few runs", () => {
    const markup = plot([few]);
    expect(markup.match(/data-point/g)).toHaveLength(3);
    expect(markup).not.toContain("data-box");
    expect(words(markup)).toContain("haiku: few runs, each a point: 3, 6, 12, on 3 runs");
  });

  test("the axis runs between round numbers around the values, and a zero is drawn without a broken position", () => {
    expect(logTicks(3, 45)).toEqual([2, 5, 10, 20, 50]);
    expect(logTicks(10, 10)).toEqual([10, 20]);
    expect(plot([{ ...few, values: [0, 6] }])).not.toMatch(/NaN|Infinity/);
  });
});

describe("BarList of changes", () => {
  const items = [
    { key: "opus", label: "opus", value: 50, basis: "20 and 30 runs" },
    { key: "sonnet", label: "sonnet", value: -25 },
    { key: "haiku", label: "haiku", value: 0, verdict: "no clear difference" },
  ];
  const markup = () => html(createElement(BarList, { label: "Change", items, diverging: true }));

  test("more runs right of the zero line and fewer left of it, each in words with an arrow", () => {
    expect(changeWords(50)).toBe("\u2191 50% more");
    expect(changeWords(-25)).toBe("\u2193 25% fewer");
    expect(words(markup())).toContain("opus: \u2191 50% more, 20 and 30 runs");
    expect([...markup().matchAll(/data-direction="(\w+)"/g)].map((m) => m[1])).toEqual(["more", "fewer", "none"]);
    expect(markup().match(/data-zero-line/g)).toHaveLength(3);
  });

  test("a verdict stands in place of the change, and no tone says better or worse", () => {
    expect(words(markup())).toContain("haiku: no clear difference");
    expect(markup()).not.toMatch(/tone|success|danger/);
  });

  test("a reach sets the axis, so that two lists share one scale", () => {
    expect(markup()).toContain("50% fewer");
    const wide = html(createElement(BarList, { label: "Change", items, diverging: true, reach: 118 })).replace(/<!-- -->/g, "");
    expect(wide).toContain("120% more");
    expect(wide).not.toContain("120% fewer");
  });
});

describe("BarList with intervals", () => {
  test("each rate draws its whisker on the axis given, and one of zero keeps its words", () => {
    const items = [
      { key: "a", label: "passed", value: 0.5, interval: { low: 0.25, high: 0.75 }, basis: "5 of 10 tasks" },
      { key: "b", label: "reopened", value: 0, interval: { low: 0, high: 0.3 }, basis: "0 of 10 tasks" },
    ];
    const markup = html(createElement(BarList, { label: "Rates", items, max: 1, format: (v: number) => `${v * 100}%` }));
    expect(markup.match(/data-whisker/g)).toHaveLength(2);
    expect(markup).toContain('data-whisker="" d="M159.75 ');
    expect(words(markup)).toContain("reopened: 0%, 0 of 10 tasks");
  });
});

describe("ColumnChart's axis ticks", () => {
  const ticks = (values: Record<string, number>[], of: Record<string, unknown> = {}) => {
    const series = Object.keys(values[0]!).map((key, slot) => ({ key, label: key, slot }));
    const markup = html(createElement(ColumnChart, { label: "Values per day", series, categories: values.map((held, i) => ({ key: `d${i}`, label: `Day ${i}`, values: held })), ...of }));
    return [...markup.matchAll(/data-tick="([^"]+)"/g)].map((m) => Number(m[1]));
  };

  test("counts get whole-number ticks only, every one up to a small highest value", () => {
    expect(ticks([{ n: 1 }, { n: 0 }])).toEqual([0, 1]);
    expect(ticks([{ n: 2 }])).toEqual([0, 1, 2]);
    expect(ticks([{ n: 3 }])).toEqual([0, 1, 2, 3]);
    expect(ticks([{ n: 0 }])).toEqual([0, 1]);
    for (let highest = 1; highest <= 60; highest++) expect(ticks([{ n: highest }]).every(Number.isInteger)).toBe(true);
  });

  test("the highest value is a stack's total, or a grouped chart's highest column", () => {
    expect(ticks([{ a: 1, b: 1 }])).toEqual([0, 1, 2]);
    expect(ticks([{ a: 1, b: 1 }], { grouped: true })).toEqual([0, 1]);
  });

  test("rates keep fractional ticks, and so do whole amounts of money that ask for them", () => {
    expect(ticks([{ rate: 0.4 }, { rate: 1 }])).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    expect(ticks([{ amount: 1 }], { fractionalTicks: true })).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
  });
});

describe("LineChart", () => {
  const point = (key: string, value: number | null, of: Record<string, unknown> = {}) => ({ key, label: key, value, interval: value === null ? null : { low: value / 2, high: value * 2 }, counts: [12], few: false, words: `${key}: ${value} tokens`, ...of });
  const points = [point("1.0.0", 100), point("1.1.0", 150, { few: true, counts: [3] }), point("1.2.0", null, { counts: [0] })];
  const chart = (of: Record<string, unknown> = {}) => html(createElement(LineChart, { label: "Tokens by version", points, counts: ["runs"], fewLabel: "few runs", ...of }));

  test("a point per value with its whisker, words and count, none for a value not measured, on one axis from zero", () => {
    const markup = chart();
    expect(markup.match(/data-point="/g)).toHaveLength(2);
    expect(markup.match(/data-whisker/g)).toHaveLength(2);
    expect(words(markup)).toContain("1.0.0: 100 tokens");
    expect([...markup.matchAll(/data-count="runs"[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(["12", "3", "0"]);
    expect(markup).toContain('data-tick="0"');
    expect(markup.match(/tabindex="0"/g)).toHaveLength(2);
  });

  test("a point on few rows is hollow, says so under it and is keyed in words", () => {
    expect([...chart().matchAll(/data-point="(\w+)"/g)].map((m) => m[1])).toEqual(["filled", "hollow"]);
    expect(chart()).toMatch(/data-few-words=""[^>]*>few runs</);
    expect(words(chart())).toContain("hollow point: few runs");
    expect(chart()).toContain("whisker: 95% interval");
  });

  test("points are joined only when the axis is time", () => {
    expect(chart()).not.toContain("data-join");
    expect(chart({ overTime: true })).toContain("data-join");
  });

  test("a second line is dashed with square points, named in words, and the axis reaches its top", () => {
    const markup = chart({ overTime: true, name: "closed issues", against: { name: "all issues", values: [200, 900, null] } });
    expect(markup).toMatch(/data-against=""[^>]*stroke-dasharray/);
    expect(markup.match(/data-against-point/g)).toHaveLength(2);
    expect(words(markup)).toContain("joined over time: closed issues");
    expect(markup).toContain("square on a dashed line: all issues");
    expect(Math.max(...[...markup.matchAll(/data-tick="(\d+)"/g)].map((m) => Number(m[1])))).toBeGreaterThanOrEqual(900);
    expect(chart()).not.toContain("data-against");
  });

  test("the axis counts in the steps given, and ends where it is told to", () => {
    const ticks = (markup: string) => [...markup.matchAll(/data-tick="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(ticks(chart({ steps: [60, 120, 300] }))).toEqual([0, 120, 240, 360]);
    expect(ticks(chart({ points: [point("a", 0.4)], max: 1 })).at(-1)).toBe(1);
  });

  /** The texts of each row under the axis, every one with the place of its middle. */
  const rowsUnder = (markup: string) => {
    const rows = new Map<string, { x: number; text: string }[]>();
    for (const [, attributes, text] of markup.matchAll(/<text ((?:data-point-label|data-count|data-few-words)="[^>]*)>([^<]*)</g)) {
      const [name] = /^[\w-]+="[^"]*"/.exec(attributes!)!;
      rows.set(name, [...(rows.get(name) ?? []), { x: Number(/ x="([\d.]+)"/.exec(attributes!)![1]), text: text! }]);
    }
    return rows;
  };

  test("many points keep only the texts that stand apart, the same points in every row, all inside the chart; every point stays, with its words", () => {
    const many = Array.from({ length: 101 }, (_, i) => point(`0.1.0-dev.${300 + i}`, 0.5, { short: String(300 + i), counts: [i % 7 ? 12 : 1234, i % 40], few: i % 3 === 0 }));
    const markup = chart({ points: many, counts: ["runs", "tasks"] });
    const rows = [...rowsUnder(markup).values()];
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const row of rows) {
      const edges = row.flatMap(({ x, text }) => [x - textWidth(text) / 2, x + textWidth(text) / 2]);
      expect(edges).toEqual(edges.toSorted((a, b) => a - b));
      for (let i = 2; i < edges.length; i += 2) expect(edges[i]! - edges[i - 1]!).toBeGreaterThanOrEqual(6);
      expect(edges[0]).toBeGreaterThan(textWidth("tasks"));
    }
    const places = rowsUnder(markup).get('data-point-label=""')!.map(({ x }) => x);
    expect(rowsUnder(markup).get('data-count="runs"')!.map(({ x }) => x)).toEqual(places);
    expect(markup.match(/data-point="/g)).toHaveLength(101);
    expect(words(markup)).toContain("0.1.0-dev.301: 0.5 tokens");
  });

  test("a row whose texts cannot stand apart even at those points is left out, with its name", () => {
    const many = Array.from({ length: 101 }, (_, i) => point(String(i), 1, { counts: [3, 123_456_789] }));
    const markup = chart({ points: many, counts: ["runs", "tokens"] });
    expect(markup).toContain('data-count="runs"');
    expect(markup).not.toContain('data-count="tokens"');
    expect(markup).not.toContain(">tokens<");
  });

  test("a version is shortened to the part that tells it from the others", () => {
    expect(shortNames(["0.1.0-dev.398.gh651", "0.1.0-dev.467.gh869"])).toEqual(["398", "467"]);
    expect(shortNames(["1.0.0", "1.0.0-dev.3"])).toEqual(["0", "0-dev"]);
    expect(shortNames(["0.1.0"])).toEqual(["0"]);
    expect(shortNames([])).toEqual([]);
  });
});

describe("ScatterPlot", () => {
  const groups = [{ key: "ok", label: "passed first time" }, { key: "bad", label: "reworked" }, { key: "none", label: "no check result" }];
  const point = (key: string, x: number, y: number, group = "ok") => ({ key, label: `Task ${key}`, x, y, group, href: `#/tasks/${key}`, words: `${x} runs, ${y} output tokens` });
  const chart = (points: unknown[]) => html(createElement(ScatterPlot, { label: "Runs and tokens", points, groups, xLabel: "runs per task", yLabel: "output tokens" }));
  const shapes = (markup: string) => [...markup.matchAll(/data-shape-name="(\w+)"/g)].map((m) => m[1]);
  const placeOf = (markup: string, key: string) => new RegExp(`data-scatter-point="${key}"[^>]*? d="M([\\d.]+)[ ,]([\\d.]+)`).exec(markup)!.slice(1).map(Number) as [number, number];

  test("each point is one path, whose shape says its group, keyed in words, and the one link names its point with its values", () => {
    const markup = chart([point("a", 1, 100), point("b", 5, 5000, "bad"), point("c", 1, 900, "none")]);
    expect(shapes(markup)).toEqual(["circle", "diamond", "triangle"]);
    expect(markup.match(/<path data-scatter-point/g)).toHaveLength(3);
    expect(markup.match(/<a /g)).toHaveLength(1);
    expect(markup).toContain('href="#/tasks/a"');
    const text = words(markup.replace(/<!-- -->/g, ""));
    for (const part of ["Task a: 1 runs, 100 output tokens", "circle: passed first time, 1", "diamond: reworked, 1", "triangle: no check result, 1", "runs per task", "output tokens"]) expect(text).toContain(part);
  });

  test("a group keeps its shape whichever groups the points hold", () => {
    expect(shapes(chart([point("b", 5, 5000, "bad")]))).toEqual(["diamond"]);
  });

  test("both axes are logs: ten times as many tokens is the same step anywhere", () => {
    const markup = chart([point("a", 1, 10), point("b", 2, 100), point("c", 4, 1000)]);
    const [a, b, c] = ["a", "b", "c"].map((key) => placeOf(markup, key));
    expect(a![1] - b![1]).toBeCloseTo(b![1] - c![1], 3);
    expect(b![0] - a![0]).toBeCloseTo(c![0] - b![0], 3);
  });

  test("points with the same count stand side by side, and the chart is one tab stop", () => {
    const markup = chart(Array.from({ length: 5 }, (_, i) => point(String(i), 1, 100)));
    expect(new Set(Array.from({ length: 5 }, (_, i) => placeOf(markup, String(i))[0])).size).toBe(5);
    expect(markup.match(/tabindex="0"/g)).toHaveLength(1);
    expect(markup).not.toContain('tabindex="-1"');
  });

  describe("on the page", () => {
    let report: ScatterReport;
    beforeAll(async () => void (report = await rendered<ScatterReport>("scatter")));
    const linksTo = (stop: string, pressed = stop) => ({ stop: `#/tasks/${stop}`, pressed: `#/tasks/${pressed}`, links: stop === pressed ? 1 : 2 });

    test("a second link lies over the point whose hit area holds the pointer, with its tooltip, and goes when none does", () => {
      expect(report.rest).toMatchObject({ ...linksTo("a"), tip: null });
      expect(report.hovered).toMatchObject({ ...linksTo("a", "d"), tip: "Task d: 1000 runs" });
      expect(report.left).toMatchObject({ ...linksTo("a"), tip: null });
    });

    test("of two points whose hit areas overlap, the later one is linked", () => {
      expect(report.overlap).toMatchObject(linksTo("a", "c"));
    });

    test("a press gives the point the focus, and the arrow keys, Home and End move the link, its tooltip and the focus", () => {
      expect(report.pressed).toMatchObject({ ...linksTo("d"), hasFocus: true });
      for (const [key, point] of Object.entries({ Home: "a", ArrowRight: "b", ArrowDown: "c", ArrowLeft: "b", End: "d" })) {
        expect(report.keys[key]).toMatchObject({ ...linksTo(point, "d"), tip: expect.stringContaining(`Task ${point}: `), hasFocus: true });
      }
    });

    test("with the focus on one point and the mouse over another, Enter opens the first and a press the second", () => {
      expect(report.data.apart).toMatchObject({ ...linksTo("d", "b"), tip: "Task b: 10 runs", hasFocus: true });
    });

    test("new data leaves the focus, the tooltip and the links on their points, wherever these stand among the others", () => {
      expect(report.data.shifted).toMatchObject({ ...linksTo("d", "b"), tip: "Task b: 11 runs", hasFocus: true });
    });

    test("a point that is gone gives up the tooltip and the focus, and takes neither back when it returns", () => {
      for (const at of [report.data.hoveredGone, report.data.hoveredBack]) expect(at).toMatchObject({ ...linksTo("d"), tip: null, hasFocus: true });
      expect(report.data.focused).toMatchObject({ ...linksTo("c"), tip: "Task c: 10.4 runs", hasFocus: true });
      for (const at of [report.data.focusedGone, report.data.focusedBack]) expect(at).toMatchObject({ ...linksTo("a"), tip: null, hasFocus: false });
    });

    test("moving over the chart draws no point again and asks once where the picture stands", () => {
      expect([report.pointsRedrawn, report.boxReads]).toEqual([0, 1]);
    });
  });
});

describe("a long BarList draws the rows near the window alone", () => {
  let report: RowsReport;
  beforeAll(async () => void (report = await rendered<RowsReport>("rows")));
  const rowKeys = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `r${from + i}`);

  test("a short list is drawn whole", () => {
    expect(report.short).toEqual(rowKeys(0, 60));
  });

  test("the rows in the window are drawn at their places, with the first and the last, on a picture as tall as with every row", () => {
    const { top, middle, diverging } = report;
    expect(top.keys).toEqual(expect.arrayContaining([...rowKeys(0, 27), "r999"]));
    expect(middle.keys).toEqual(expect.arrayContaining(["r0", ...rowKeys(500, 527), "r999"]));
    for (const drawn of [top, middle, diverging]) expect(drawn.keys.length).toBeLessThan(65);
    expect([top.height, middle.height]).toEqual(["44000", "44000"]);
    expect(diverging.height).toBe(String(1000 * 58 + 18));
    expect(report.places).toEqual({ r0: "11", r100: "4411", r500: "22011", r999: String(999 * 44 + 11) });
  });

  test("the row with the focus keeps it wherever the page is, with its neighbours", () => {
    expect(report.focusKept).toBe(true);
    expect(report.focused.keys.slice(-4)).toEqual(["r499", "r500", "r501", "r999"]);
  });

  test("a tooltip goes with its row, and stays when another row goes", () => {
    expect(report.tips).toEqual({ onBar: "row 10: 990", rowGone: null, onLast: "row 999: 1", otherRowGone: "row 999: 1" });
  });

  test("where the rows beside the focus or at the end hold nothing to stop at, the nearest that do are drawn", () => {
    expect(report.noStops).toEqual(expect.arrayContaining(["r299", "r300", "r301", "r400", "r700", "r999"]));
  });

  test("a bar grows when first seen, in its turn among those drawn with it, and never again", () => {
    expect(report.middle.bars["r519"]).toBe("scaleX(0)");
    expect(report.middle.bars["r500"]).not.toBe("scaleX(0)");
    expect(new Set(rowKeys(500, 527).map((key) => report.back.bars[key]))).toEqual(new Set(["none"]));
  });

  test("every row is drawn for paper, its bar at full size, and only those near the window after it", () => {
    expect([report.printing, report.ungrown]).toEqual([1000, 0]);
    expect(report.printed).toBeLessThan(65);
  });
});

describe("Heatmap", () => {
  const markup = html(
    createElement(Heatmap, {
      label: "dashboard with Feature used the most",
      rows: [{ key: "dashboard", label: "dashboard" }, { key: "", label: "no area" }],
      columns: [{ key: "bug", label: "Bug" }, { key: "feature", label: "Feature" }],
      cells: [
        { row: "dashboard", column: "bug", text: "12k", note: "3 runs", detail: "12k on 3 runs, few runs", step: 1, few: true },
        { row: "dashboard", column: "feature", text: "90k", note: "20 runs", detail: "90k on 20 runs", step: 5 },
        { row: "", column: "bug", text: "not measured", short: "n/m", detail: "tokens not measured", step: null },
      ],
      stepLabels: ["up to 18k", "18k to 36k", "36k to 54k", "54k to 72k", "72k to 90k"],
      fewLabel: "hatched edge: few runs",
    }),
  );

  test("each cell prints its value and its count, and its label names its row and column", () => {
    for (const text of [">12k</text>", ">3 runs</text>", ">90k</text>", ">not measured</text>", 'aria-label="dashboard, Feature: 90k on 20 runs"', 'aria-label="no area, Bug: tokens not measured"', ">Bug</text>", ">no area</text>"]) expect(markup).toContain(text);
    expect(markup.match(/data-cell=/g)).toHaveLength(3);
  });

  test("a pair with no rows is an empty outline with no text and no focus", () => {
    expect(markup.match(/data-empty-cell=/g)).toHaveLength(1);
    expect(markup.match(/tabindex="0"/gi)).toHaveLength(3);
  });

  test("strength is one step of the ramp, each named in the key; a cell not measured has none, and few runs is a hatch and a word", () => {
    expect(markup).toMatch(/aria-label="dashboard, Feature[^>]*>(?:<rect[^>]*fill:var\(--tmb-chart-heat-5\))/);
    expect(markup).toMatch(/aria-label="no area, Bug[^>]*><rect[^>]*fill:transparent/);
    expect(markup.match(/data-step=/g)).toHaveLength(5);
    expect(markup).toContain("72k to 90k");
    expect(markup.match(/data-few=/g)).toHaveLength(1);
    expect(markup).toContain("hatched edge: few runs");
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

  test("every slot of one turn of the patterns has a pattern of its own, drawn unlike any other and never at another size", () => {
    const turn = SERIES_PATTERNS.length - 1;
    const looks: { pattern: string }[] = seriesLooks([...named(turn, "model"), MODELS[2]!]);
    expect(new Set(looks.map((l) => l.pattern)).size).toBe(SERIES_PATTERNS.length);
    const tiles = looks.map((_, slot) => html(createElement(Legend, { entries: [{ series: slot === turn ? MODELS[2]! : named(turn, "model")[slot]! }] })).match(/<pattern[^]*?<\/pattern>/)![0].replace(/ (?:id|data-pattern)="[^"]*"/g, "").replace(/var\([^)]*\)/g, ""));
    expect(new Set(tiles).size).toBe(SERIES_PATTERNS.length);
    expect(tiles.join("")).not.toContain("scale(");
  });

  test("no chart draws two series with one pattern: of two slots a whole turn apart the later is grouped into other, the first keeping its look", () => {
    const turn = SERIES_PATTERNS.length - 1;
    const clash = [{ key: "a", label: "a", slot: 2 }, { key: "b", label: "b", slot: 2 + turn }, { key: "c", label: "c", slot: 5 }];
    expect(seriesLook(clash[0]!).pattern).toBe(seriesLook(clash[1]!).pattern);
    const grouped = groupSeriesIntoOther(clash);
    expect(grouped.series.map((s: Series) => s.key)).toEqual(["a", "c", "other"]);
    expect(["a", "b", "c"].map(grouped.drawnKey)).toEqual(["a", "other", "c"]);
    const patternsOf = (markup: string) => [...markup.matchAll(/data-pattern="([^"]+)"/g)].map((m) => m[1]);
    const chart = patternsOf(html(createElement(ColumnChart, { label: "x", series: clash, categories: [{ key: "d", label: "Dec 1", values: { a: 1, b: 2, c: 3 } }] })));
    expect(chart).toHaveLength(3);
    expect(new Set(chart).size).toBe(3);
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

  test("past the series a chart names, the first keep their place and the rest are grouped into one other series", () => {
    const many = named(MAX_LEGEND_ENTRIES + 3, "tool");
    const grouped = groupSeriesIntoOther(many);
    expect(grouped.series.map((s: Series) => s.key)).toEqual([...many.slice(0, MAX_NAMED_SERIES).map((s) => s.key), "other"]);
    expect(grouped.series.at(-1)).toEqual({ key: "other", label: "other", other: true });
    expect(grouped.drawnKey("s0")).toBe("s0");
    expect(grouped.drawnKey(`s${MAX_LEGEND_ENTRIES + 2}`)).toBe("other");
    expect(groupSeriesIntoOther(many.slice(0, MAX_NAMED_SERIES)).series).toEqual(many.slice(0, MAX_NAMED_SERIES));
    expect(groupSeriesIntoOther(many.slice(0, MAX_NAMED_SERIES + 1)).series.at(-1)).toMatchObject({ other: true });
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

describe("a chart card in full screen", () => {
  let report: FullReport;
  beforeAll(async () => void (report = await rendered<FullReport>("full")));
  const inPage = { role: null, modal: null, button: "Full screen", places: 0, chartHeight: "200", kept: true };
  const inFull = { role: "dialog", modal: "true", name: "Tokens", button: "Exit full screen", places: 1, kept: true };

  test("opens as a modal dialog named by its title, its chart as tall as the room its card has left, the focus still on the button", () => {
    expect(report.start).toMatchObject(inPage);
    expect(report.opened).toMatchObject({ ...inFull, focus: "Exit full screen", chartHeight: "840" });
  });

  test("Escape closes an open menu first and gives its button the focus, then leaves full screen and gives the focus back", () => {
    expect(report.menuOpen).toMatchObject({ ...inFull, menuOpen: true });
    expect(report.menuClosed).toMatchObject({ ...inFull, menuOpen: false, focus: "Tokens options" });
    expect(report.left).toMatchObject({ ...inPage, focus: "Full screen" });
  });

  test("what was chosen in it stays on leaving, and the table and its sort go in and out with the card", () => {
    expect([report.opened.figure, report.left.figure, report.reopened.figure]).toEqual(["tokens", "amount", "amount"]);
    expect(report.openedAsTable).toMatchObject({ ...inFull, table: true, sorted: "none" });
    expect(report.leftAsTable).toMatchObject({ role: null, table: true, sorted: "ascending", focus: "Full screen", kept: true });
    expect(report.reopened).toMatchObject({ ...inFull, table: false });
  });

  test("a card whose rows go while it is in full screen stays there, with the button to leave", () => {
    expect(report.noChart).toMatchObject(inFull);
    expect(report.chartBack).toMatchObject({ ...inFull, figure: "amount" });
  });

  test("the height left is shared by the rows of charts, those beside each other as one, and is none where the content already fills it", () => {
    expect(spareHeightOf(900, 400, [{ top: 100, grown: 0 }])).toBe(500);
    expect(spareHeightOf(900, 900, [{ top: 100, grown: 500 }])).toBe(500);
    expect(spareHeightOf(900, 400, [{ top: 100, grown: 0 }, { top: 100, grown: 0 }, { top: 300, grown: 0 }])).toBe(250);
    expect(spareHeightOf(900, 1200, [{ top: 100, grown: 0 }])).toBe(0);
    expect(spareHeightOf(900, 400, [])).toBe(0);
  });
});

describe("the rows as a table and as CSV", () => {
  let report: CardReport;
  beforeAll(async () => void (report = await rendered<CardReport>("card")));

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

  test("a heading sorts the table by its column, up, then down, then back to the chart's order, with aria-sort and an arrow for the direction", () => {
    expect(report.byTokens).toEqual([
      { sorts: ["none", "none", "ascending"], arrow: "octicon-arrow-up", first: ["Dec 2", "Dec 1"] },
      { sorts: ["none", "none", "descending"], arrow: "octicon-arrow-down", first: ["Dec 1", "Dec 2"] },
      { sorts: ["none", "none", "none"], arrow: "octicon-arrow-both", first: ["Dec 1", "Dec 2"] },
    ]);
  });

  test("figures sort by their size however they are written, and words such as not measured stay after them both ways", () => {
    const order = (cells: (string | number)[], direction = "asc") => sortedPlaces({ columns: ["Value"], rows: cells.map((cell) => [cell]) }, { column: "Value", direction }).map((place: number) => cells[place]!);
    expect(order(["1,204", 9, "12"])).toEqual([9, "12", "1,204"]);
    expect(order(["60%", "7%", "+12.5%", "\u22123%"])).toEqual(["\u22123%", "7%", "+12.5%", "60%"]);
    expect(order(["+3 pp", "\u221210 pp"])).toEqual(["\u221210 pp", "+3 pp"]);
    expect(order(["USD 12.40", "USD 4.85 to 5", "EUR 90"])).toEqual(["EUR 90", "USD 4.85 to 5", "USD 12.40"]);
    expect(order(["1 h 5 min", "42 s", "350 ms", "5 min 20 s"])).toEqual(["350 ms", "42 s", "5 min 20 s", "1 h 5 min"]);
    expect(order(["not measured", 2, 10])).toEqual([2, 10, "not measured"]);
    expect(order(["not measured", 2, 10], "desc")).toEqual([10, 2, "not measured"]);
    expect(order(["run 10", "run 9", "Alpha"])).toEqual(["Alpha", "run 9", "run 10"]);
    expect(sortedPlaces({ columns: ["Value"], rows: [[2], [1]] }, { column: "Gone", direction: "asc" })).toEqual([0, 1]);
  });

  test("a column of figures stands at the right with its heading, words for a missing one among them, and names and texts at the left", () => {
    const table = { columns: ["Day", "Runs", "Rate", "Covers"], rows: [["1", 3, "60%", "2 of 3 runs"], ["2", "1,204", "not measured", "all"]] };
    expect(figureColumns(table)).toEqual([false, true, true, false]);
    expect(figureColumns({ columns: ["Version", "Rate"], rows: [["a", "60%"], ["b", "50% (too few to compare)"]] })).toEqual([false, false]);
    const markup = html(createElement(ChartTableView, { caption: "", table }));
    expect([...markup.matchAll(/<td class="([^"]*)"/g)].map((cell) => cell[1]!.includes("text-right"))).toEqual([false, true, true, false, false, true, true, false]);
    expect([...markup.matchAll(/data-sort-target=""[^>]*class="([^"]*)"/g)].map((button) => button[1]!.includes("justify-end"))).toEqual([false, true, true, false]);
  });

  test("a row with a link gives its first cell the link, named by its words and where it leads", () => {
    const table = { columns: ["Model", "Runs"], rows: [["opus", 3], ["haiku", 1]], rowLinks: [{ href: "#/runs?model=opus", name: "Opens its runs" }, undefined] };
    const markup = html(createElement(ChartTableView, { caption: "", table }));
    expect(markup.match(/<a [^>]*>[^<]*<\/a>/g)).toEqual(['<a href="#/runs?model=opus" aria-label="opus. Opens its runs" class="tmb-link">opus</a>']);
  });

  test("a table wider than its card shows a cue on each side that holds more columns, and none when it fits", () => {
    expect(report.cues).toEqual({ wide: ["after"], scrolled: ["before", "after"], atEnd: ["before"], fits: [] });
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
    [motion, calm] = await Promise.all([rendered<MotionReport>("motion"), rendered<MotionReport>("calm")]);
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

describe("Sparkline", () => {
  const point = (key: string, value: number | null) => ({ key, value, words: `${key}: ${value}` });
  const draw = (points: unknown[]) => html(createElement(Sparkline, { label: "From 1 to 4", points }));

  test("the line breaks where nothing was measured, and never draws that as zero", () => {
    const markup = draw([point("a", 1), point("b", 2), point("c", null), point("d", 3), point("e", 4)]);
    expect(markup.match(/data-stretch/g)).toHaveLength(2);
    expect(markup.match(/data-spark-point/g)).toHaveLength(4);
    expect(markup).not.toContain('data-spark-point="c"');
    expect(markup.match(/data-newest/g)).toHaveLength(1);
  });

  test("a point alone between two gaps is a dot, and one point alone draws no line", () => {
    expect(draw([point("a", 1), point("b", null), point("c", 3), point("d", 4)]).match(/data-lone-point/g)).toHaveLength(1);
    expect(draw([point("a", 1)])).not.toContain("data-stretch");
  });

  test("it is one tab stop, its newest point, and each point says its own words", () => {
    const markup = draw([point("a", 1), point("b", 2)]);
    expect(markup.match(/tabindex="0"/g)).toHaveLength(1);
    expect(markup).toMatch(/aria-label="b: 2" tabindex="0"/);
    expect(markup).toContain('aria-label="a: 1"');
  });
});

describe("KpiTile", () => {
  const props = { title: "Reopen rate", href: "#/insights/quality", value: "12.5%", basis: "on 40 tasks", sparkline: { label: "Over time", points: [{ key: "a", value: 1, words: "a: 1" }, { key: "b", value: 2, words: "b: 2" }] } };
  const tile = (of: Record<string, unknown> = {}) => html(createElement(KpiTile, { ...props, ...of }));

  test("the value is plain text beside its line, its name links to what explains it, and its count and interval are in words", () => {
    const markup = tile({ interval: "95% interval 5% to 26%" });
    expect(markup).toMatch(/data-kpi-value="">12\.5%</);
    expect(markup).toMatch(/href="#\/insights\/quality"[^>]*>Reopen rate</);
    expect(markup).toContain("data-sparkline");
    for (const text of ["on 40 tasks", "95% interval 5% to 26%"]) expect(words(markup)).toContain(text);
  });

  test("on too few rows it says few runs, keeps its value and draws no line", () => {
    const markup = tile({ few: "few runs" });
    expect(words(markup)).toContain("few runs");
    expect(markup).toContain("12.5%");
    expect(markup).not.toContain("data-sparkline");
  });
});

describe("CalendarHeatmap", () => {
  const day = (date: string, closed: number | null, step: number | null = null) => ({ day: date, label: date.slice(5), text: closed === null ? null : String(closed), detail: `${date}: ${closed ?? "not measured"}`, step });
  const strip = (days: unknown[]) => html(createElement(CalendarHeatmap, { label: "Most on 12-09", days, stepLabels: ["1", null, "2"] }));
  const at = (markup: string, date: string) => {
    const [, x, y] = new RegExp(`aria-label="${date}: [^"]*"[^>]*><rect x="([\\d.]+)" y="([\\d.]+)"`).exec(markup)!;
    return [Number(x), Number(y)] as const;
  };

  test("a column is a week from Monday, and every day says its count in its label", () => {
    const markup = strip([day("2026-12-12", 0), day("2026-12-13", 1, 1), day("2026-12-14", 3, 3), day("2026-12-19", 2, 2)]);
    const [saturday, sunday] = [at(markup, "2026-12-12"), at(markup, "2026-12-13")];
    expect(saturday[0]).toBe(sunday[0]);
    expect(sunday[1]).toBeGreaterThan(saturday[1]);
    expect(at(markup, "2026-12-14")[0]).toBeGreaterThan(sunday[0]);
    for (const text of [">0</text>", ">1</text>", ">3</text>"]) expect(markup).toContain(text);
  });

  test("a day not measured is a dashed outline with no count and says so, apart from a measured 0", () => {
    const markup = strip([day("2026-12-07", null), day("2026-12-08", 0)]);
    expect(markup.match(/stroke-dasharray/g)).toHaveLength(1);
    expect(markup).toContain("A dashed outline is a day not measured.");
    expect(markup).toContain('aria-label="2026-12-07: not measured"');
    expect(strip([day("2026-12-08", 0)])).not.toContain("not measured");
  });

  test("more weeks than fit go on in a strip below, and the chart is one tab stop", () => {
    const days = Array.from({ length: 7 * 40 }, (_, i) => day(new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10), 1, 1));
    const markup = strip(days);
    expect(at(markup, days.at(-1)!.day)[1]).toBeGreaterThan(2 * at(markup, days[6]!.day)[1]);
    expect(markup.match(/tabindex="0"/g)).toHaveLength(1);
  });

  test("the key leaves out a strength no count can fall in", () => {
    expect([...strip([day("2026-12-08", 1, 1)]).matchAll(/data-step="(\d)"/g)].map((m) => m[1])).toEqual(["1", "3"]);
  });
});

test("a tooltip past either edge of the window moves back inside it, and one within stays", () => {
  expect([shiftInside(1300, 1620, 1512), shiftInside(-40, 280, 1512), shiftInside(100, 420, 1512)]).toEqual([-116, 48, 0]);
});
