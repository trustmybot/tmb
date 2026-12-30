// Every dashboard view takes its colours and radii from the skin: no hard-coded colour and no radius
// outside the family in the views, shared pieces and ui; the graph's colours come from one named
// palette with a day and a night value, each told apart in words or by shape too; and the skin's
// running shimmer, hover highlight glow and tab bar labels keep their reported defects fixed.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ComponentType, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const CODE = path.join(WEB, "views", "code");
const SKIN = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
/** The one file allowed to name the graph's colours; it names them as skin tokens. */
const PALETTE_FILE = path.join(CODE, "graphStyle.ts");

const global = globalThis as { window?: unknown };
afterEach(() => {
  delete global.window;
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.(tsx?|css)$/.test(name) ? [full] : [];
  });
}

/** The code without its comments, so a comment naming an issue such as `owner/repo#133` is not read as a colour. */
const code = (text: string) => text.replace(/\/\*[^]*?\*\//g, "").replace(/(^|[\s;])\/\/.*$/gm, "$1");

const HEX = /(?<![\w&/-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const FUNCTION_COLOUR = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[\d.]/g;
const NAMED_COLOUR = /(?:fill|stroke|color|background)(?:=|:\s*)["'](?:white|black|red|green|blue|gray|grey|orange|yellow|purple)["']/g;
/** Tailwind's radius utilities that are in the family (theme/skin.css maps each to card, control, inner or chip), or none. */
const RADIUS_OK = /^rounded(?:-(?:[trbl]|tl|tr|bl|br|s|e|ss|se|es|ee))?(?:-(?:none|xs|sm|md|lg|xl|2xl|3xl|4xl|card|control|inner|chip))?$/;
const RADIUS_CLASS = /(?<![\w-])(?:[\w-]+:)*(rounded(?:-[\w[\]().%-]+)?)/g;
const RADIUS_STYLE = /\b(?:borderRadius|border-radius)\s*[:=]/g;
/** The chip's radius, never a radius computed in place. */
const SVG_RADIUS = /\b(?:rx|ry)=(?:\{(?!CHIP_RADIUS\})[^}]*\}|["'][^"']*["'])/g;

const SCANNED = ["views", "shared", "ui"].flatMap((dir) => sources(path.join(WEB, dir)));

describe("the views, shared pieces and ui take every colour and radius from the skin", () => {
  test("the scan reads the code graph's views, the issue and task pages, and the shared pieces", () => {
    const names = SCANNED.map((f) => path.relative(WEB, f));
    for (const name of ["views/code/DepGraph.tsx", "views/code/FolderTreemap.tsx", "views/issues/Comments.tsx", "views/tasks/TaskPage.tsx", "shared/Avatar.tsx", "ui/DigitalRain.tsx"]) {
      expect(names).toContain(name);
    }
  });

  test("no hard-coded colour, outside the named palette file", () => {
    const found = SCANNED.filter((f) => f !== PALETTE_FILE).flatMap((f) => {
      const text = code(readFileSync(f, "utf8"));
      return [...text.matchAll(HEX), ...text.matchAll(FUNCTION_COLOUR), ...text.matchAll(NAMED_COLOUR)].map((m) => `${path.relative(WEB, f)}: ${m[0]}`);
    });
    expect(found).toEqual([]);
  });

  test("no radius outside the card, control, inner and chip family", () => {
    const found = SCANNED.flatMap((f) => {
      const text = code(readFileSync(f, "utf8"));
      const classes = [...text.matchAll(RADIUS_CLASS)].map((m) => m[1]!).filter((c) => !RADIUS_OK.test(c));
      const styles = [...text.matchAll(RADIUS_STYLE), ...text.matchAll(SVG_RADIUS)].map((m) => m[0]);
      return [...classes, ...styles].map((c) => `${path.relative(WEB, f)}: ${c}`);
    });
    expect(found).toEqual([]);
  });

  test("the scan itself catches what it forbids", () => {
    const sample = code(`const a = '#0d9488'; const b = 'rgb(1 2 3)'; <rect rx={3} />; <rect rx={radius - stroke / 2} />; <rect rx={CHIP_RADIUS} />; className="rounded-full rounded-[5px]"; // tmb#133`);
    expect(sample.match(HEX)).toEqual(["#0d9488"]);
    expect(sample.match(FUNCTION_COLOUR)).toHaveLength(1);
    expect(sample.match(SVG_RADIUS)).toEqual(["rx={3}", "rx={radius - stroke / 2}"]);
    expect([...sample.matchAll(RADIUS_CLASS)].map((m) => m[1]).filter((c) => !RADIUS_OK.test(c!))).toEqual(["rounded-full", "rounded-[5px]"]);
    expect(code("href='#/code' // see owner/repo#133").match(HEX)).toBeNull();
  });

  test("the radius utilities the views use all map to the family in the skin", () => {
    for (const size of ["xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl"]) {
      expect(SKIN).toMatch(new RegExp(`--radius-${size}: var\\(--radius-(?:card|control|inner|chip)\\);`));
    }
  });
});

/** Each light-dark() token's day and night values, by name, and those of each token that is another's alias. */
function tokens(): Map<string, { day: string; night: string }> {
  const out = new Map<string, { day: string; night: string }>();
  for (const m of SKIN.matchAll(/(--[\w-]+):\s*light-dark\(\s*(#[0-9a-fA-F]{6}|rgb\([^)]*\)),\s*(#[0-9a-fA-F]{6}|rgb\([^)]*\))\s*\);/g)) {
    out.set(m[1]!, { day: m[2]!, night: m[3]! });
  }
  for (const m of SKIN.matchAll(/(--[\w-]+):\s*var\((--[\w-]+)\);/g)) {
    const source = out.get(m[2]!);
    if (source) out.set(m[1]!, source);
  }
  return out;
}

/** The legend the page's edge kinds call for: one entry per dash pattern in DepGraph.tsx's DASH, "" for a solid line, naming every kind drawn with it. */
async function expectedEdgeLegend(): Promise<{ label: string; dash: string }[]> {
  const { FILE_EDGE_KINDS } = (await import(path.join(CODE, "types.ts"))) as { FILE_EDGE_KINDS: readonly string[] };
  const table = /const DASH\b[^=]*= \{([^}]*)\}/.exec(readFileSync(path.join(CODE, "DepGraph.tsx"), "utf8"))?.[1] ?? "";
  const dashes = new Map([...table.matchAll(/(\w+): '([^']*)'/g)].map((m) => [m[1]!, m[2]!]));
  expect([...dashes.keys()].sort()).toEqual([...FILE_EDGE_KINDS].sort());
  const kindsByDash = Map.groupBy(FILE_EDGE_KINDS, (kind) => dashes.get(kind)!);
  return [...kindsByDash].map(([dash, kinds]) => ({ dash, label: kinds.map((kind) => kind[0]!.toUpperCase() + kind.slice(1)).join(", ") }));
}

describe("the code graph's colours come from one named palette with a day and a night value", () => {
  test("each palette entry is a skin token, and each graph token the skin defines takes its value from the skin", async () => {
    const { GRAPH_PALETTE } = await import(PALETTE_FILE);
    for (const value of Object.values(GRAPH_PALETTE) as string[]) {
      const name = /^var\((--(?:tmb|fgColor)-[\w-]+)\)$/.exec(value)?.[1] ?? value;
      expect({ name, defined: name.startsWith("--fgColor-") || SKIN.includes(`${name}:`) }).toEqual({ name, defined: true });
    }
    for (const m of SKIN.matchAll(/(--tmb-graph-[\w-]+):\s*([^;]+);/g)) {
      expect(m[2]).toMatch(/var\(--(?:tmb|tone|fgColor)-|light-dark\(/);
    }
    const hard = tokens().get("--tmb-graph-edge");
    expect(hard?.day).not.toEqual(hard?.night);
  });

  test("the language swatches step down one teal, so the language's name, not a hue, tells two apart", async () => {
    const { LANGUAGE_SWATCHES, languageSwatch } = await import(PALETTE_FILE);
    for (const swatch of LANGUAGE_SWATCHES) expect(SKIN).toContain(`.${swatch} {`);
    expect(languageSwatch(0)).toBe("tmb-lang-0");
    expect(languageSwatch(99)).toBe(LANGUAGE_SWATCHES.at(-1));
  });

  test("the file graph names each language beside its swatch and each edge kind beside its line style", async () => {
    global.window = { location: { hash: "#/code" }, addEventListener() {}, removeEventListener() {} };
    const { DepGraph } = await import(path.join(CODE, "DepGraph.tsx"));
    const { graphQuery } = await import(path.join(CODE, "navigation.tsx"));
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
    client.setQueryData([`graph/files?${graphQuery({}, null)}`], {
      commit: "abc",
      files: [
        { path: "src/a.ts", purpose: "", concepts: [] },
        { path: "src/b.ts", purpose: "", concepts: [] },
        { path: "jobs/send.py", purpose: "", concepts: [] },
      ],
      edges: [
        { src: 0, dst: 1, kind: "imports", weight: 1 },
        { src: 2, dst: 0, kind: "calls", weight: 1 },
      ],
    });
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(DepGraph, { focus: "src/a.ts", repo: null })));
    const languages = /<ul[^>]*aria-label="Languages"[^]*?<\/ul>/.exec(html)?.[0] ?? "";
    expect(languages).toMatch(/data-lang="ts"[^]*?tmb-lang-swatch tmb-lang-0[^]*?>ts</);
    expect(languages).toMatch(/data-lang="py"[^]*?tmb-lang-swatch tmb-lang-1[^]*?>py</);
    const kinds = /aria-label="Edge kinds"[^]*?<\/div>/.exec(html)?.[0] ?? "";
    const legend = [...kinds.matchAll(/<span><svg[^>]*><path([^>]*)>[^]*?<\/svg>([^<]*)<\/span>/g)].map((m) => ({
      label: m[2]!,
      dash: /stroke-dasharray="([^"]+)"/.exec(m[1]!)?.[1] ?? "",
    }));
    const expected = await expectedEdgeLegend();
    expect(legend).toEqual(expected);
    expect(kinds.match(/stroke-dasharray="[^"]+"/g)).toHaveLength(expected.filter((entry) => entry.dash !== "").length);
    expect(html).not.toContain("rounded-full");
  });

  test("the treemap tells a folder from a file by its outline and its legend, not by fill alone", async () => {
    global.window = { location: { hash: "#/code" }, addEventListener() {}, removeEventListener() {} };
    const { FolderTreemap, CELL_LOOK } = await import(path.join(CODE, "FolderTreemap.tsx"));
    expect(CELL_LOOK.dir.dash).toBeTruthy();
    expect(CELL_LOOK.file.dash).toBeUndefined();
    const data = {
      path: "",
      children: [
        { kind: "dir", path: "src", name: "src", files: 3, functions: 10, area: null },
        { kind: "file", path: "main.ts", name: "main.ts", lang: "TypeScript", codeType: "code", functions: 4, notParsed: null, area: null },
      ],
    };
    const html = renderToStaticMarkup(createElement(FolderTreemap, { data, repo: null }));
    const legend = /<ul[^>]*aria-label="Cell kinds"[^]*?<\/ul>/.exec(html)?.[0] ?? "";
    expect(legend).toContain("Folder: tinted, dashed outline, name ends in /");
    expect(legend).toContain("File: plain, solid outline");
    expect(html).toMatch(/data-path="src"[^]*?stroke-dasharray="4 3"/);
    expect(html).toContain(">src/<");
  });
});

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgba = (v: string): [number[], number] => {
  if (v.startsWith("#")) return [hex(v), 1];
  const [r, g, b, a] = v.replace(/rgb\(|\)/g, "").split(/[\s/]+/).filter(Boolean).map(Number);
  return [[r!, g!, b!], a ?? 1];
};
const over = (top: number[], alpha: number, under: number[]) => top.map((c, i) => c * alpha + under[i]! * (1 - alpha));
const luminance = (c: number[]) => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe("an issue's status circle", () => {
  /** Primer's own token for each priority. */
  const PRIMER = { urgent: "--fgColor-sponsors", high: "--fgColor-danger", medium: "--fgColor-severe", low: "--fgColor-accent", none: "--fgColor-muted" };
  const HEX_OF = { day: (name: string) => primerText(name, "light"), night: (name: string) => primerText(name, "dark") };
  /** A token's colour in one mode, through the Primer token it reuses. */
  const colour = (name: string, mode: "day" | "night"): number[] => {
    const value = new RegExp(`\\n\\s*${name}:\\s*([^;]+);`).exec(SKIN)![1]!;
    const reused = /^var\((--fgColor-[\w-]+)\)$/.exec(value)?.[1];
    if (reused) return HEX_OF[mode](reused);
    const [, day, night] = /^light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)$/.exec(value)!;
    return hex(mode === "day" ? day! : night!);
  };

  test("has Primer's own colour for each priority and for none, each at 3:1 or more on the list's surface, by day and by night", () => {
    for (const mode of ["day", "night"] as const) {
      const t = tokens();
      const [page] = rgba(t.get("--tmb-bg")![mode]);
      const [surface, alpha] = rgba(t.get("--tmb-surface")![mode]);
      const card = over(surface, alpha, page);
      for (const [priority, primer] of Object.entries(PRIMER)) {
        const drawn = colour(`--tmb-priority-${priority}`, mode);
        expect({ priority, mode, drawn }).toEqual({ priority, mode, drawn: HEX_OF[mode](primer) });
        expect({ priority, mode, reads: contrast(drawn, card) >= 3 }).toEqual({ priority, mode, reads: true });
      }
    }
  });

  test("reuses no Primer token the skin gives a colour of its own", () => {
    const reused = [...SKIN.matchAll(/--tmb-priority-\w+: var\((--fgColor-\w+)\);/g)].map((m) => m[1]!);
    expect(reused).toEqual(["--fgColor-sponsors", "--fgColor-severe", "--fgColor-muted"]);
    const skinned = /:root\[data-color-mode\]\[data-light-theme\]\[data-dark-theme\] \{[^}]*\}/.exec(SKIN)![0];
    for (const name of reused) expect(skinned).not.toContain(`${name}:`);
  });
});

describe("the charts take every colour and opacity from chart tokens with a day and a night value", () => {
  const CHARTS = ["BarList.tsx", "BoxPlot.tsx", "CalendarHeatmap.tsx", "ChartCard.tsx", "ColumnChart.tsx", "Donut.tsx", "Heatmap.tsx", "Histogram.tsx", "KpiTile.tsx", "LineChart.tsx", "parts.tsx", "RateTile.tsx", "ScatterPlot.tsx", "series.ts", "Sparkline.tsx", "squarify.ts", "StackedBar.tsx", "Treemap.tsx"];

  test("the colour and radius scan reads every chart file", () => {
    const names = SCANNED.map((f) => path.relative(WEB, f));
    for (const name of CHARTS) expect(names).toContain(`ui/charts/${name}`);
  });

  test("each chart token has a day and a night value", () => {
    const chartTokens = [...new Set([...SKIN.matchAll(/(--tmb-chart-[\w-]+):/g)].map((m) => m[1]!))];
    expect(chartTokens.length).toBeGreaterThanOrEqual(8);
    const dayNight = tokens();
    const night = /\[data-color-mode="dark"\] \{[^}]*\}/.exec(SKIN)?.[0] ?? "";
    const autoNight = /@media \(prefers-color-scheme: dark\) \{\s*\[data-color-mode="auto"\] \{[^}]*\}/.exec(SKIN)?.[0] ?? "";
    for (const name of chartTokens) {
      const paired = dayNight.get(name);
      const overridden = night.includes(`${name}:`) && autoNight.includes(`${name}:`);
      expect({ name, dayAndNight: paired !== undefined ? paired.day !== paired.night : overridden }).toEqual({ name, dayAndNight: true });
    }
  });

  test("a chart's text stays readable on the strongest step of the heatmap, by day and by night", () => {
    const t = tokens();
    const over = (step: string, ground: number[]) => {
      const [r, g, b, a] = [...step.matchAll(/[\d.]+/g)].map((m) => Number(m[0]));
      return [r!, g!, b!].map((c, i) => c * a! + ground[i]! * (1 - a!));
    };
    const strongest = t.get("--tmb-chart-heat-5")!;
    const text = t.get("--tmb-chart-marker")!;
    const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    const luminance = (c: number[]) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
    const ratio = (a: number[], b: number[]) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi! + 0.05) / (lo! + 0.05);
    };
    expect(ratio(rgb(text.day), over(strongest.day, [255, 255, 255]))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(rgb(text.night), over(strongest.night, [24, 30, 38]))).toBeGreaterThanOrEqual(4.5);
  });

  test("every chart token a chart names is defined in the skin", () => {
    const named = CHARTS.flatMap((f) => [...readFileSync(path.join(WEB, "ui", "charts", f), "utf8").matchAll(/--tmb-chart-[\w-]+/g)].map((m) => m[0]));
    expect(named.length).toBeGreaterThan(0);
    for (const name of new Set(named)) expect({ name, defined: SKIN.includes(`${name}:`) }).toEqual({ name, defined: true });
  });
});

/** Yellow-green to green: the hues before the logo's teal, at a strength the eye reads as a colour. */
const isGreen = (c: number[]) => {
  const [r, g, b] = c as [number, number, number];
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  if (chroma < 12 || g !== Math.max(r, g, b)) return false;
  const hue = 120 + (60 * (b - r)) / chroma;
  return hue >= 60 && hue <= 165;
};
/** Every hex and rgb colour written in `text`, as it is written and as its channels. */
const coloursIn = (text: string): { written: string; rgb: number[] }[] => [
  ...[...text.matchAll(/#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?\b/g)].map((m) => ({ written: m[0], rgb: hex(m[0]) })),
  ...[...text.matchAll(/\brgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/g)].map((m) => ({ written: m[0], rgb: m.slice(1, 4).map(Number) })),
];

describe("the dashboard has one green, the logo's teal", () => {
  const PRIMER_FILE = path.join(WEB, "theme", "primer-tokens.css");
  const RAIN_FILE = path.join(WEB, "theme", "palette.ts");

  test("the success tone is the teal token that plain bars and the accent read", () => {
    const t = tokens();
    expect(SKIN).toContain("--tone-ok: var(--tmb-teal);");
    expect(SKIN).toContain("--tone-accent: var(--tmb-teal);");
    expect(t.get("--tone-ok")).toEqual(t.get("--tmb-chart-series-0")!);
    for (const name of ["--fgColor-success", "--fgColor-open", "--bgColor-success-emphasis", "--bgColor-open-emphasis", "--borderColor-success-emphasis"]) {
      expect(SKIN).toContain(`${name}: var(--tone-ok);`);
    }
    expect(/\.tmb-live-pulse \{[^}]*\}/.exec(SKIN)?.[0]).toContain("color: var(--tone-ok);");
  });

  test("no green but the teal is written in the page's code, outside Primer's generated file and the digital rain's palette", () => {
    const found = sources(WEB)
      .filter((f) => f !== PRIMER_FILE && f !== RAIN_FILE)
      .flatMap((f) => coloursIn(code(readFileSync(f, "utf8"))).filter((c) => isGreen(c.rgb)).map((c) => `${path.relative(WEB, f)}: ${c.written}`));
    expect(found).toEqual([]);
  });

  test("every green token of Primer's generated file takes the skin's value", () => {
    const skinned = /:root\[data-color-mode\]\[data-light-theme\]\[data-dark-theme\] \{[^]*?\n\}/.exec(SKIN)?.[0] ?? "";
    const greens = [...readFileSync(PRIMER_FILE, "utf8").matchAll(/(--[\w-]+):([^;]+);/g)].filter((m) => coloursIn(m[2]!).some((c) => isGreen(c.rgb))).map((m) => m[1]!);
    expect(greens).toContain("--fgColor-success");
    expect([...new Set(greens)].filter((name) => !skinned.includes(`  ${name}: `))).toEqual([]);
  });

  test("the green scan tells the greens it forbids from the teal", () => {
    for (const green of ["#3fb950", "#1a7f37", "#2ea043", "#7ee787", "#4ac26b66", "rgb(63 185 80 / 0.2)"]) expect({ green, caught: coloursIn(green).some((c) => isGreen(c.rgb)) }).toEqual({ green, caught: true });
    for (const teal of ["#0d9488", "#2dd4bf", "rgb(45 212 191 / 0.2)"]) expect({ teal, caught: coloursIn(teal).some((c) => isGreen(c.rgb)) }).toEqual({ teal, caught: false });
  });

  test("the teal keeps 3:1 as a bar or dot and its text 4.5:1 on a card, a badge and the page, by day and by night", () => {
    const t = tokens();
    const darkened = /--tone-ok-text: light-dark\(color-mix\(in srgb, var\(--tmb-teal\) (\d+)%, black\), var\(--tmb-teal\)\);/.exec(SKIN);
    expect(darkened).not.toBeNull();
    const fillAlpha = Number(/\.tmb-tinted \{[^}]*background-color: rgb\(from var\(--tone\) r g b \/ (\d+)%\)/.exec(SKIN)?.[1]) / 100;
    for (const mode of ["day", "night"] as const) {
      const teal = hex(t.get("--tone-ok")![mode]);
      const text = mode === "day" ? over(teal, Number(darkened![1]) / 100, [0, 0, 0]) : teal;
      const [page] = rgba(t.get("--tmb-bg")![mode]);
      const [surface, surfaceAlpha] = rgba(t.get("--tmb-surface")![mode]);
      const card = over(surface, surfaceAlpha, page);
      const badge = over(teal, fillAlpha, card);
      for (const under of [page, card]) expect(contrast(teal, under)).toBeGreaterThanOrEqual(3);
      for (const under of [page, card, badge]) expect(contrast(text, under)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("a success status keeps an icon and a word of its own, and a pattern apart from fail and warning in one bar", async () => {
    const { STATUS } = (await import(path.join(WEB, "shared", "status.ts"))) as { STATUS: Record<string, { tone: string; icon: unknown; word: string }> };
    const looks = Object.values(STATUS);
    const ok = looks.filter((l) => l.tone === "ok");
    expect(ok.length).toBeGreaterThan(0);
    for (const look of ok) {
      expect(look.word).not.toBe("");
      expect(looks.filter((l) => l.icon === look.icon)).toEqual([look]);
    }
    const { statusSeries } = await import(path.join(WEB, "views", "insights", "mappings.ts"));
    const { seriesLooks } = await import(path.join(WEB, "ui", "charts", "series.ts"));
    const bar = seriesLooks(["passed", "failed", "not_run"].map((key, slot) => statusSeries(key, slot))) as { pattern: string; tone: string }[];
    expect(bar.map((s) => [s.tone, s.pattern])).toEqual([["ok", "solid"], ["bad", "hatch"], ["warn", "dots"]]);
  });
});

describe("what grows with a list is painted without an image, which Chrome would keep a picture of as tall as the list", () => {
  const IMAGE = /gradient\(|url\(|image/;
  const background = (selector: string) => /(?<![-\w])background: ([^;]+);/.exec(new RegExp(`\\n  ${selector} \\{([^}]*)\\}`).exec(code(SKIN))![1]!)![1]!;

  test("a card is one plain colour, its surface over its veil", () => {
    expect(background("\\.tmb-card").replace(/\s+/g, " ")).toBe(
      "light-dark( color-mix(in srgb, var(--tmb-surface-opaque) var(--tmb-surface-share-day), var(--tmb-card-veil)), color-mix(in srgb, var(--tmb-surface-opaque) var(--tmb-surface-share-night), var(--tmb-card-veil)) )",
    );
    expect(SKIN).toContain("--tmb-surface-opaque: rgb(from var(--tmb-surface) r g b / 1);");
    const { day, night } = tokens().get("--tmb-surface")!;
    expect([share("--tmb-surface-share-day"), share("--tmb-surface-share-night")]).toEqual([rgba(day)[1], rgba(night)[1]]);
  });

  test("the page is its plain colour, and the fixed backdrop alone draws the glow", () => {
    expect(background("body")).toBe("var(--tmb-bg)");
    expect(background("\\.tmb-backdrop")).toBe("var(--tmb-backdrop-fill)");
    expect(/\.tmb-backdrop \{[^}]*\}/.exec(SKIN)?.[0]).toContain("position: fixed;");
  });

  test("the pane under every page holds no image", () => {
    const fills = [...code(SKIN).matchAll(/--tmb-pane-fill: ([^;]+);/g)].map((m) => m[1]!);
    expect(fills).toHaveLength(3);
    expect(fills.filter((fill) => IMAGE.test(fill))).toEqual([]);
  });
});

describe("a card over the painting of the starry night", () => {
  /** The brightest pixel of the scan: a card does not blur what is behind it. */
  const BRIGHTEST = [246, 255, 254];

  test("keeps plain and muted text at 4.5:1 over the painting's brightest pixel, on a veil denser than the painting's scrim", () => {
    const scrim = Number(/--tmb-painting-scrim: (\d+)%;/.exec(SKIN)?.[1]) / 100;
    expect(SKIN).toContain("--tmb-painting-veil: rgb(from var(--tmb-bg) r g b / var(--tmb-painting-scrim));");
    expect(SKIN.match(/--tmb-card-veil: var\(--tmb-painting-card-veil\);/g)).toHaveLength(2);
    const [, own, tint] = /--tmb-painting-card-veil: rgb\(from color-mix\(in srgb, var\(--tmb-bg\) (\d+)%, (rgb\([\d ]+\))\) r g b \/ var\(--tmb-painting-card-fill\)\);/.exec(SKIN)!;
    expect(/\.tmb-card \{[^}]*\}/.exec(SKIN)?.[0]).toContain("var(--tmb-card-veil)");
    expect(/\.tmb-painting::after \{\s*content[^}]*\}/.exec(SKIN)?.[0]).toContain("background: var(--tmb-painting-veil);");
    const t = tokens();
    const [page] = rgba(t.get("--tmb-bg")!.night);
    const [surface, surfaceAlpha] = rgba(t.get("--tmb-surface")!.night);
    const card = over(surface, surfaceAlpha, over(over(page, Number(own) / 100, rgba(tint!)[0]), share("--tmb-painting-card-fill"), over(page, scrim, BRIGHTEST)));
    const primer = readFileSync(path.join(WEB, "theme", "primer-tokens.css"), "utf8");
    for (const name of ["--fgColor-default", "--fgColor-muted"]) {
      const text = new RegExp(`\\[data-color-mode="dark"\\][^]*?${name}: (#[0-9a-f]{6});`).exec(primer)![1]!;
      expect(contrast(hex(text), card)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

/** A `--name: N%` token as a share. */
const share = (name: string) => Number(new RegExp(`${name}: (\\d+)%;`).exec(SKIN)?.[1]) / 100;
const primerText = (name: string, mode: "light" | "dark") =>
  hex(new RegExp(`\\[data-color-mode="${mode}"\\][^]*?${name}: (#[0-9a-f]{6});`).exec(readFileSync(path.join(WEB, "theme", "primer-tokens.css"), "utf8"))![1]!);

describe("a card over the digital rain", () => {
  /** How much more than the gap beside it, of 255, a card may change between two frames. */
  const FLASH_TOLERANCE = 1;
  /** The strongest share the wash's teal reaches, at the centre of its top left glow. */
  const WASH = { day: 0.36, night: 0.24 };
  const RAIN_RULE = /:root\[data-background="rain"\] \{[^}]*\}/.exec(SKIN)?.[0] ?? "";
  const rainOpacity = { day: Number(/:root \{[^]*?--tmb-rain-opacity: ([\d.]+);/.exec(SKIN)![1]), night: Number(/\[data-color-mode="dark"\] \{[^}]*--tmb-rain-opacity: ([\d.]+);/.exec(SKIN)![1]) };

  /** The page under a card, with and without a glyph's brightest pixel on it, and the card drawn over each. */
  async function levels(mode: "day" | "night", glyph: "teal" | "green") {
    const { RAIN_PALETTE } = (await import(path.join(WEB, "theme", "palette.ts"))) as { RAIN_PALETTE: Record<"day" | "night", Record<"teal" | "green", string>> };
    const t = tokens();
    const [page] = rgba(t.get("--tmb-bg")![mode]);
    const teal = hex(t.get("--tmb-teal")![mode]);
    const [surface, surfaceAlpha] = rgba(t.get("--tmb-surface")![mode]);
    const veil = over(teal, share("--tmb-rain-card-tint"), page);
    const card = (under: number[]) => over(surface, surfaceAlpha, over(veil, share("--tmb-rain-card-fill"), under));
    const bare = over(hex("#2dd4bf"), WASH[mode], page);
    const lit = over(hex(RAIN_PALETTE[mode][glyph]), rainOpacity[mode], bare);
    return { bare, lit, card, nested: (under: number[]) => over(surface, surfaceAlpha, card(under)) };
  }

  test("nothing on the page filters its backdrop, whichever class asks for it", () => {
    const rule = /:root\[data-background="rain"\] \*,\n:root\[data-background="rain"\] \*::before,\n:root\[data-background="rain"\] \*::after \{[^}]*\}/.exec(SKIN)?.[0] ?? "";
    expect(rule).toContain("  backdrop-filter: none !important;");
    expect(rule).toContain("-webkit-backdrop-filter: none !important;");
    const others = [...code(SKIN).replace(code(rule), "").matchAll(/backdrop-filter:[^;]*!important/g)];
    expect(others).toEqual([]);
  });

  test("a passing glyph changes a card by no more than the gap beside it plus the tolerance, by day and by night", async () => {
    for (const mode of ["day", "night"] as const) {
      for (const glyph of ["teal", "green"] as const) {
        const { bare, lit, card, nested } = await levels(mode, glyph);
        const change = (a: number[], b: number[]) => Math.max(...a.map((c, i) => Math.abs(c - b[i]!)));
        for (const surface of [card, nested]) expect(change(surface(lit), surface(bare))).toBeLessThanOrEqual(change(lit, bare) + FLASH_TOLERANCE);
      }
    }
  });

  test("keeps plain and muted text at 4.5:1 over a glyph at the wash's strongest, on a card and on a card inside it", async () => {
    expect(RAIN_RULE).toContain("--tmb-card-veil: rgb(from color-mix(in srgb, var(--tmb-teal) var(--tmb-rain-card-tint), var(--tmb-bg)) r g b / var(--tmb-rain-card-fill));");
    expect(SKIN).toMatch(/:root\[data-background="rain"\] \.tmb-card \.tmb-card \{\s*--tmb-card-veil: transparent;/);
    for (const mode of ["day", "night"] as const) {
      for (const glyph of ["teal", "green"] as const) {
        const { lit, card, nested } = await levels(mode, glyph);
        for (const name of ["--fgColor-default", "--fgColor-muted"]) {
          const text = primerText(name, mode === "day" ? "light" : "dark");
          for (const under of [card(lit), nested(lit)]) expect(contrast(text, under)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});

describe("a card over the aurora by night", () => {
  /** The aurora's brightest pixel, a star, sampled on the rendered page over 30 seconds: a card does not blur it. */
  const BRIGHTEST = [143, 145, 147];

  test("keeps plain and muted text at 4.5:1 over its brightest pixel", () => {
    expect(SKIN).toContain("--tmb-aurora-veil: rgb(from var(--tmb-bg) r g b / var(--tmb-aurora-card-fill));");
    expect(SKIN.match(/\[data-background="aurora"\] \{\s*--tmb-card-veil: var\(--tmb-aurora-veil\);/g)).toHaveLength(2);
    const t = tokens();
    const [page] = rgba(t.get("--tmb-bg")!.night);
    const [surface, surfaceAlpha] = rgba(t.get("--tmb-surface")!.night);
    const card = over(surface, surfaceAlpha, over(page, share("--tmb-aurora-card-fill"), BRIGHTEST));
    for (const name of ["--fgColor-default", "--fgColor-muted"]) expect(contrast(primerText(name, "dark"), card)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("text outside a card, set directly on the background", async () => {
  const { RAIN_PALETTE } = (await import(path.join(WEB, "theme", "palette.ts"))) as { RAIN_PALETTE: Record<"day" | "night", Record<"teal" | "green", string>> };
  type Mode = "day" | "night";
  const MODES = ["day", "night"] as const;
  const BACKGROUNDS = ["static", "rain", "aurora", "stars"] as const;
  const WHITE = [255, 255, 255];
  /** The pixel furthest from the page's own colour in each moving scene, sampled on the rendered page over 30 seconds. */
  const SAMPLED = { aurora: { day: [162, 207, 249], night: [143, 145, 147] }, stars: { day: [125, 150, 171], night: [94, 101, 102] } };
  /** The strongest share the wash's teal reaches, at the centre of its top left glow. */
  const WASH = { day: 0.36, night: 0.24 };
  const page = (mode: Mode) => rgba(tokens().get("--tmb-bg")![mode])[0];
  const opacity = (token: string, mode: Mode = "night") => Number(new RegExp(`${mode === "day" ? ":root" : '\\[data-color-mode="dark"\\]'} \\{[^}]*?${token}: ([\\d.]+);`).exec(SKIN)![1]);

  /** The background's extremes. The rain's, and the brightest that night's painting or aurora can show, follow from their opacity and scrim tokens, so weakening one fails here too. */
  function extremes(background: (typeof BACKGROUNDS)[number], mode: Mode): number[][] {
    const bare = page(mode);
    const washed = over(hex("#2dd4bf"), WASH[mode], bare);
    if (background === "static") return [bare, washed];
    if (background === "rain") return [bare, ...Object.values(RAIN_PALETTE[mode]).map((glyph) => over(hex(glyph), opacity("--tmb-rain-opacity", mode), washed))];
    const brightest = mode === "day" ? [] : background === "stars" ? [over(bare, share("--tmb-painting-scrim"), WHITE)] : background === "aurora" ? [over(WHITE, opacity("--tmb-aurora-opacity"), bare)] : [];
    return [bare, SAMPLED[background][mode], ...brightest];
  }
  const pane = (mode: Mode, under: number[]) => {
    const [surface, alpha] = rgba(tokens().get("--tmb-surface")![mode]);
    return over(surface, alpha, over(page(mode), share("--tmb-aurora-card-fill"), under));
  };
  const onPane = (background: string, mode: Mode) => background === "aurora" && mode === "night";
  function mutedInk(background: string, mode: Mode): number[] {
    const rules = background === "static" ? [...SKIN.matchAll(/:root \{[^]*?\n\}/g)] : [...SKIN.matchAll(new RegExp(`:root\\[data-background="${background}"\\] \\{[^}]*\\}`, "g"))];
    const pair = rules.map((r) => /--tmb-page-muted: light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/.exec(r[0])).find(Boolean);
    return hex(pair![mode === "day" ? 1 : 2]!);
  }

  test.each(BACKGROUNDS.flatMap((background) => MODES.map((mode) => [background, mode] as const)))("muted and plain text keep 4.5:1 on the darkest and the lightest part: %s by %s", (background, mode) => {
    const inks = { muted: mutedInk(background, mode), plain: primerText("--fgColor-default", mode === "day" ? "light" : "dark") };
    for (const extreme of extremes(background, mode)) {
      const under = onPane(background, mode) ? pane(mode, extreme) : extreme;
      for (const [ink, colour] of Object.entries(inks)) expect({ ink, under, readable: contrast(colour, under) >= 4.5 }).toEqual({ ink, under, readable: true });
    }
  });

  test("the page takes its background's muted ink, and a card keeps its own", () => {
    expect(/\.tmb-column \{[^}]*\}/.exec(SKIN)?.[0]).toContain("--fgColor-muted: var(--tmb-page-muted);");
    expect(/\.tmb-card \{[^}]*\}/.exec(SKIN)?.[0]).toContain("--fgColor-muted: var(--tmb-card-muted);");
    expect(SKIN).toContain("--tmb-card-muted: var(--fgColor-muted);");
  });

  test("every page lies once on the cards' glass over the dark aurora, and only there", () => {
    const users = [...new Bun.Glob("**/*.tsx").scanSync(WEB)].filter((file) => readFileSync(path.join(WEB, file), "utf8").includes("tmb-pane"));
    expect(users).toEqual(["App.tsx"]);
    expect(readFileSync(path.join(WEB, "App.tsx"), "utf8")).toMatch(/<main ref=\{main\} className="tmb-pane /);
    expect(/\.tmb-pane::before \{[^}]*\}/.exec(SKIN)?.[0]).toContain("background: var(--tmb-pane-fill);");
    const fills = [...SKIN.matchAll(/([^{}]*)\{[^{}]*--tmb-pane-fill: color-mix\(in srgb, var\(--tmb-surface-opaque\) var\(--tmb-surface-share-night\), var\(--tmb-aurora-veil\)\);/g)].map((m) => m[1]!.trim());
    expect(fills).toEqual(['[data-color-mode="dark"][data-background="aurora"]', '[data-color-mode="auto"][data-background="aurora"]']);
  });

  test("a running badge's word keeps 4.5:1 on its chip over every background's extremes", () => {
    const rule = /\[data-status-tone\]:not\(\.tmb-card \*\) \{\s*background-color: rgb\(from color-mix\(in srgb, var\(--tone\) (\d+)%, var\(--tmb-bg\)\) r g b \/ var\(--tmb-chip-fill\)\);/.exec(SKIN);
    expect(rule).not.toBeNull();
    const t = tokens();
    for (const mode of MODES) {
      const chip = over(rgba(t.get("--tone-run")![mode])[0], Number(rule![1]) / 100, page(mode));
      for (const background of ["rain", "aurora", "stars"] as const) {
        for (const extreme of extremes(background, mode)) {
          const under = over(chip, share("--tmb-chip-fill"), extreme);
          for (const name of ["--tone-run-text", "--tone-run-shine"]) expect({ background, mode, name, readable: contrast(rgba(t.get(name)![mode])[0], under) >= 4.5 }).toEqual({ background, mode, name, readable: true });
        }
      }
    }
  });
});

describe("the skin's reported defects stay fixed", () => {
  test("the running badge's word keeps 4.5:1 against the badge's fill at the shimmer's trough and peak, by day and by night", () => {
    const t = tokens();
    const fillAlpha = Number(/\.tmb-tinted \{[^}]*background-color: rgb\(from var\(--tone\) r g b \/ (\d+)%\)/.exec(SKIN)?.[1]) / 100;
    expect(fillAlpha).toBeGreaterThan(0);
    expect(SKIN).toMatch(/--tmb-shimmer-base: var\(--tone-text\)/);
    expect(SKIN).toMatch(/--tmb-shimmer-peak: var\(--tone-run-shine\)/);
    for (const mode of ["day", "night"] as const) {
      const [bg] = rgba(t.get("--tmb-bg")![mode]);
      const [surface, surfaceAlpha] = rgba(t.get("--tmb-surface")![mode]);
      const card = over(surface, surfaceAlpha, bg);
      const fill = over(rgba(t.get("--tone-run")![mode])[0], fillAlpha, card);
      const trough = contrast(rgba(t.get("--tone-run-text")![mode])[0], fill);
      const peak = contrast(rgba(t.get("--tone-run-shine")![mode])[0], fill);
      expect({ mode, trough: trough >= 4.5, peak: peak >= 4.5 }).toEqual({ mode, trough: true, peak: true });
      expect({ mode, waveShows: peak / trough >= 1.5 }).toEqual({ mode, waveShows: true });
    }
  });

  test("the shimmer's keyframes name no colour, which a running animation would keep after a change of the colour mode", () => {
    const frames = /@keyframes tmb-shimmer-wave \{[^]*?\n\}/.exec(SKIN)![0];
    expect(frames).toContain("--tmb-shimmer-rise: 100%;");
    expect(frames).not.toMatch(/color|--tone|shimmer-(?:base|peak)/);
    expect(/\.tmb-shimmer-char \{[^}]*\}/.exec(SKIN)![0]).toContain("color: color-mix(in srgb, var(--tmb-shimmer-peak) var(--tmb-shimmer-rise), var(--tmb-shimmer-base));");
  });

  test("text over the hover highlight's darkest square keeps 4.5:1 in every tone, by day and by night", () => {
    const t = tokens();
    const clip = /\.tmb-hover-highlight-clip \{[^}]*\}/.exec(SKIN)?.[0] ?? "";
    const dark = /--tmb-hover-highlight-dark: light-dark\(rgb\(from var\(--tone\) r g b \/ (\d+)%\), rgb\(from var\(--tone\) r g b \/ (\d+)%\)\);/.exec(clip);
    expect(dark).not.toBeNull();
    const alpha = { day: Number(dark![1]) / 100, night: Number(dark![2]) / 100 };
    const primer = readFileSync(path.join(WEB, "theme", "primer-tokens.css"), "utf8");
    const fg = (name: string, block: string) => new RegExp(`${block}[^]*?${name}: (#[0-9a-f]{6});`).exec(primer)![1]!;
    const text = {
      day: [fg("--fgColor-default", '\\[data-color-mode="light"\\]'), fg("--fgColor-muted", '\\[data-color-mode="light"\\]')],
      night: [fg("--fgColor-default", '\\[data-color-mode="dark"\\]'), fg("--fgColor-muted", '\\[data-color-mode="dark"\\]')],
    };
    for (const mode of ["day", "night"] as const) {
      const [bg] = rgba(t.get("--tmb-bg")![mode]);
      const [surface, surfaceAlpha] = rgba(t.get("--tmb-surface")![mode]);
      const card = over(surface, surfaceAlpha, bg);
      for (const tone of ["--tone-ok", "--tone-run", "--tone-bad", "--tone-warn", "--tone-neutral"]) {
        const square = over(rgba(t.get(tone)![mode])[0], alpha[mode], card);
        for (const colour of text[mode]) {
          const ratio = contrast(hex(colour), square);
          expect({ mode, tone, colour, readable: ratio >= 4.5 }).toEqual({ mode, tone, colour, readable: true });
        }
      }
    }
  });

  test("the hover highlight's levels stay calm: no square stronger than a fifth of its tone", () => {
    const clip = /\.tmb-hover-highlight-clip \{[^}]*\}/.exec(SKIN)?.[0] ?? "";
    const alphas = [...clip.matchAll(/\/ (\d+)%\)/g)].map((m) => Number(m[1]));
    expect(alphas.length).toBe(8);
    for (const a of alphas) expect(a).toBeLessThanOrEqual(20);
  });

  test("a tab bar label wraps onto a second line rather than being cut", () => {
    const label = /\.tmb-tab > span:last-child \{[^}]*\}/.exec(SKIN)?.[0] ?? "";
    expect(label).not.toMatch(/text-overflow|white-space:\s*nowrap/);
    expect(label).toMatch(/text-wrap:\s*balance/);
  });

  test.each([375, 360])("in a window %ipx wide, every tab bar name fits its tile whole and stands apart from the next", async (width) => {
    const { TABS } = await import(path.join(WEB, "App.tsx"));
    const rule = (selector: string) => new RegExp(`${selector} \\{[^}]*\\}`).exec(SKIN)![0];
    const px = (css: string, property: string) => Number(new RegExp(`${property}:[^;]*?([\\d.]+)px;`).exec(css)![1]);
    const [nav, bar, tab] = [rule("  \\.tmb-nav"), rule("  \\.tmb-tabbar"), rule("  \\.tmb-tab")];
    const narrow = /@media \(max-width: (\d+)px\) \{\s*\.tmb-tab \{[^}]*letter-spacing: (-[\d.]+)em/.exec(SKIN)!;
    const spacing = width <= Number(narrow[1]) ? Number(narrow[2]) : Number(/letter-spacing: (-[\d.]+)em/.exec(tab)![1]);
    const BAR_BORDERS = 2;
    const tile = (width - 2 * px(nav, "padding-inline") - 2 * px(bar, "padding") - BAR_BORDERS) / TABS.length;
    const JETBRAINS_MONO_ADVANCE = 0.6;
    const CLEAR_GAP_PX = 4;
    const oneWordALine = /@media \(max-width: (\d+)px\) \{\s*\.tmb-tab > span:last-child \{\s*width: min-content;/.exec(SKIN)!;
    expect(width).toBeLessThanOrEqual(Number(oneWordALine[1]));
    expect(SKIN).toMatch(/\.tmb-tab > span:last-child \{[^}]*overflow-wrap: break-word;/);
    const nameWidths = TABS.map(([, name]: readonly [string, string]) => Math.max(...name.split(" ").map((word) => word.length)) * px(tab, "font-size") * (JETBRAINS_MONO_ADVANCE + spacing));
    expect(tab).toContain("border-block:");
    expect(Math.max(...nameWidths)).toBeLessThanOrEqual(tile);
    const gaps = nameWidths.slice(1).map((own: number, i: number) => tile - (own + nameWidths[i]) / 2);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(CLEAR_GAP_PX);
  });

  test("the language swatch takes its radius from the chip", () => {
    const swatch = /\.tmb-lang-swatch \{[^}]*\}/.exec(SKIN)?.[0] ?? "";
    expect(swatch).toMatch(/border-radius: [^;]*var\(--radius-chip\)/);
  });
});

/** The narrowest a glass bar's drop shadow may draw inside its box, so it reads to the bar's full width. */
const BAR_SHADOW_MIN_SPREAD_PX = -4;
/** The faintest a glass bar's border may be, so its edge reads as clearly as the selected tab's below it. */
const BAR_LINE_MIN_ALPHA = { day: 0.4, night: 0.3 };

/** A box-shadow value's layers, split at the commas outside any brackets. */
function shadowLayers(value: string): string[] {
  const layers: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    else if (value[i] === ")") depth--;
    else if (value[i] === "," && depth === 0) {
      layers.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  return [...layers, value.slice(start).trim()];
}

const alphaOf = (colour: string) => Number(/\/\s*([\d.]+)\s*\)$/.exec(colour)?.[1] ?? 1);

describe("a glass bar's visible edge is its box, in day and night mode", () => {
  const glassBar = /\.tmb-glass-bar \{[^}]*\}/.exec(SKIN)?.[0] ?? "";
  const barShadow = /--tmb-bar-shadow:([^;]+);/.exec(SKIN)?.[1] ?? "";

  test("the glass bar draws its border and shadow from the bar tokens", () => {
    expect(glassBar).toMatch(/border: 1px solid var\(--tmb-bar-line\);/);
    expect(glassBar).toMatch(/box-shadow: var\(--tmb-bar-shadow\);/);
  });

  test("the bar's border is at or above the minimum alpha by day and by night", () => {
    const line = tokens().get("--tmb-bar-line");
    expect(line).toBeDefined();
    expect(alphaOf(line!.day)).toBeGreaterThanOrEqual(BAR_LINE_MIN_ALPHA.day);
    expect(alphaOf(line!.night)).toBeGreaterThanOrEqual(BAR_LINE_MIN_ALPHA.night);
  });

  test("no drop shadow draws narrower than the bar past the limit, and one sits tight at its edge", () => {
    const drops = shadowLayers(barShadow).filter((layer) => !/\binset\b/.test(layer));
    expect(drops.length).toBeGreaterThan(0);
    const spreads = drops.map((layer) => {
      const lengths = [...layer.replace(/light-dark\([^]*\)$/, "").matchAll(/(-?[\d.]+)(?:px)?(?=\s|$)/g)].map((m) => Number(m[1]));
      return lengths[3] ?? 0;
    });
    for (const spread of spreads) expect(spread).toBeGreaterThanOrEqual(BAR_SHADOW_MIN_SPREAD_PX);
    expect(spreads.some((spread) => spread >= 0)).toBe(true);
  });

  test("the shadow layer reader splits only at top-level commas and reads a negative spread", () => {
    const layers = shadowLayers("inset 0 1px 0 rgb(1 2 3 / 0.5), 0 18px 44px -19px light-dark(rgb(1 2 3 / 0.4), rgb(0 0 0 / 0.5))");
    expect(layers).toHaveLength(2);
    expect(layers[1]).toStartWith("0 18px 44px -19px");
    expect(alphaOf("rgb(12 60 54 / 0.46)")).toBe(0.46);
  });
});

describe("a word's help and the product tour", () => {
  test("keep their text at 4.5:1 on their panels, in Light and Dark, whatever the dimmed page behind", () => {
    const panel = readFileSync(path.join(WEB, "shared", "HelpToggletip.tsx"), "utf8");
    expect(panel).toMatch(/const PANEL =\s*'[^']*\bbg-\(--tmb-popover\)/);
    const popover = /\.tmb-tour-popover \{[^}]*\}/.exec(SKIN)?.[0] ?? "";
    expect(popover).toContain("background: var(--tmb-calendar-glass);");
    expect(popover).toContain("color: var(--fgColor-default);");
    const glass = Number(/--tmb-calendar-glass: rgb\(from var\(--tmb-popover\) r g b \/ (\d+)%\);/.exec(SKIN)![1]) / 100;
    const under = tokens().get("--tmb-popover")!;
    for (const [mode, theme] of [["day", "light"], ["night", "dark"]] as const) {
      for (const name of ["--fgColor-default", "--fgColor-muted"]) expect(contrast(primerText(name, theme), hex(under[mode]))).toBeGreaterThanOrEqual(4.5);
      for (const behind of [[0, 0, 0], [255, 255, 255]]) expect(contrast(primerText("--fgColor-default", theme), over(hex(under[mode]), glass, behind))).toBeGreaterThanOrEqual(4.5);
    }
  });
});

/** Each class that draws or restyles an underline on hover or focus, such as `hover:underline` or `group-hover:[&_span]:decoration-solid`. */
const underlinesWhenPointedAt = (text: string) => text.match(/[^\s'"`]*(?:hover|focus)[^\s'"`]*:(?:underline|decoration-)[^\s'"`]*/g) ?? [];

describe("a link that is pointed at or focused", () => {
  test("the check reads each form of a hover or focus underline, and no class that takes one away", () => {
    expect(underlinesWhenPointedAt('"text-fg hover:underline focus-visible:underline"')).toEqual(["hover:underline", "focus-visible:underline"]);
    expect(underlinesWhenPointedAt("'group-hover:underline hover:[&_span]:decoration-solid'")).toEqual(["group-hover:underline", "hover:[&_span]:decoration-solid"]);
    expect(underlinesWhenPointedAt("'underline hover:no-underline hover:text-fg'")).toEqual([]);
  });

  test("no source of the dashboard's pages holds a hover or focus underline class", () => {
    const sources = readdirSync(WEB, { recursive: true, encoding: "utf8" }).filter((file) => /\.(tsx?|css|html)$/.test(file));
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.flatMap((file) => underlinesWhenPointedAt(readFileSync(path.join(WEB, file), "utf8")).map((found) => `${file}: ${found}`))).toEqual([]);
  });

  test("the skin has one highlight for it, which takes the line at rest away, and none of its hover or focus rules draws a line", () => {
    const rules = [...SKIN.replaceAll(/\/\*[^]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector!.trim(), body: body! }));
    const pointedAt = rules.filter(({ selector }) => /:hover|:focus/.test(selector));
    expect(pointedAt.filter(({ body }) => /text-decoration[^;]*(?:underline|solid)/.test(body))).toEqual([]);
    const highlights = pointedAt.filter(({ body }) => body.includes("background-color: var(--tmb-soft-highlight)"));
    expect(highlights).toHaveLength(1);
    for (const link of [".tmb-link:is(", ".tmb-soft-highlight:is(", ".tmb-plain-link:is("]) expect(highlights[0]!.selector).toContain(link);
    expect(highlights[0]!.body).toContain("text-decoration-line: none;");
  });
});

test("a tab group wider than its place scrolls sideways with no scrollbar drawn and fades at the edge that hides more", () => {
  expect(SKIN).toMatch(/\.tmb-segments \{[^}]*overflow: auto hidden;[^}]*scrollbar-width: none;/);
  expect(SKIN).toMatch(/\.tmb-segments::-webkit-scrollbar \{\s*display: none;/);
  expect(SKIN).toMatch(/\.tmb-segments:is\(\[data-more-before\], \[data-more-after\]\) \{\s*mask-image: linear-gradient/);
});

test("the page tabs of a narrow screen scroll in the same row as a tab group, so no scroll bar stands under them", async () => {
  const { SideTabRow } = (await import(path.join(WEB, "ui", "SideNav.tsx"))) as { SideTabRow: ComponentType<{ label: string; tabs: unknown[]; active: string; hrefOf: (key: string) => string }> };
  const row = renderToStaticMarkup(createElement(SideTabRow, { label: "Pages", tabs: [["tasks", "Tasks", () => null]], active: "tasks", hrefOf: (key) => `#/${key}` }));
  const classes = /<nav[^>]*class="([^"]*)"/.exec(row)![1]!.split(" ");
  expect(classes).toContain("tmb-segments");
  expect(classes.filter((name) => name.startsWith("overflow"))).toEqual([]);
});

describe("glass blurs only what moves behind it", () => {
  /** The skin's innermost rules, each with its selector. */
  const rules = [...SKIN.replace(/\/\*[^]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector!.trim(), body: body! }));
  const blurring = rules.filter(({ body }) => /(?<!-webkit-)backdrop-filter: (?!none)/.test(body)).map(({ selector }) => selector);

  test("no card, list, header, search box or pane holds a backdrop-filter", () => {
    expect(blurring).toContain(".tmb-glass-bar:is(.tmb-dock, .tmb-tabbar, .tmb-dock-handle > *)");
    const onThePage = /\.tmb-(?:card|pane|search|row|glass-bar)(?![\w-]|:is\()/;
    expect(blurring.filter((selector) => onThePage.test(selector))).toEqual([]);
  });

  test("a label or a settings button has one only while it shows", () => {
    expect(blurring.filter((selector) => selector.includes(".tmb-glass") && !selector.startsWith(".tmb-glass-bar"))).toEqual([".tmb-glass:not(.tmb-scrollspy-label, [inert] *),\n  .tmb-scrollspy-tick:is(:hover, :focus-visible) .tmb-glass"]);
  });

  test("a component blurs by a class only over the page, as a dialog's or a drawer's backdrop", () => {
    const users = SCANNED.filter((f) => /backdrop-blur/.test(code(readFileSync(f, "utf8")))).map((f) => path.relative(WEB, f));
    expect(users.toSorted()).toEqual(["shared/Dialog.tsx", "shared/Drawer.tsx"]);
  });
});
