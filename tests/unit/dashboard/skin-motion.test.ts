// The dashboard skin's motion on data: one status map giving every badge an icon and its word, a
// shimmer on running badges alone, the spotlight's tone per row and card, search boxes that expand
// from a Search button, and numbers that count up once and clock digits of one width.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CalmReport, SkinMotionReport } from "./skin-motion-render.ts";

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
const textOf = (html: string) => html.replace(/<[^>]+>/g, "");

describe("the status map", () => {
  test("gives every status a known tone, an icon and a word", () => {
    for (const [value, look] of Object.entries(status.STATUS)) {
      expect(status.TONES).toContain(look.tone);
      expect(typeof look.icon === "function" || typeof look.icon === "object").toBe(true);
      expect(look.word.trim().length, value).toBeGreaterThan(0);
    }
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
  test("takes a row's own tone, else its status badge's, else its card's, else green", async () => {
    const { GlobalRegistrator } = await import("@happy-dom/global-registrator");
    const registered = !GlobalRegistrator.isRegistered;
    if (registered) GlobalRegistrator.register();
    try {
      type Node = { getAttribute(name: string): string | null };
      const document = (globalThis as unknown as { document: { body: { innerHTML: string }; getElementById(id: string): Node | null } }).document;
      const { spotTarget } = await import(path.join(WEB, "ui", "Spotlight.tsx"));
      document.body.innerHTML = `
      <div id="card" data-spot-host>
        <div id="plain" data-spot-row><span id="a">a</span></div>
        <div id="running" data-spot-row><span data-status-tone="run">running</span><span id="b">b</span></div>
        <div id="failed" data-spot-row data-spot-tone="bad"><span data-status-tone="ok">done</span><span id="c">c</span></div>
        <div id="inner" data-spot-host><span id="d">d</span></div>
      </div>
      <div id="toned" data-spot-host data-spot-tone="warn"><span id="e">e</span></div>`;
      const at = (host: string, target: string) => spotTarget(document.getElementById(host)!, document.getElementById(target)!);
      expect(at("card", "a")).toMatchObject({
        tone: "ok",
        row: document.getElementById("plain"),
      });
      expect(at("card", "b").tone).toBe("run");
      expect(at("card", "c").tone).toBe("bad");
      expect(at("card", "d")).toBeNull();
      expect(at("toned", "e")).toMatchObject({ tone: "warn", row: null });
    } finally {
      if (registered) await GlobalRegistrator.unregister();
    }
  });

  test("is one round glow in one relative colour, drawn under the content and never catching the pointer", () => {
    const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
    const rule = (selector: string) => css.match(new RegExp(`\\n\\s*${selector.replace(".", "\\.")} \\{([^}]*)\\}`))?.[1] ?? "";
    expect(rule(".tmb-spot")).toContain("pointer-events: none");
    expect(rule(".tmb-spot")).toContain("z-index: -1");
    expect(rule(".tmb-spot-glow")).toContain("border-radius: 50%");
    expect(rule(".tmb-spot-glow")).toContain("rgb(from var(--tone) r g b");
    expect(rule(".tmb-spot-glow")).toMatch(/radial-gradient\(\s*circle closest-side,\s*var\(--tmb-spot-color\),[^]*transparent 100%/);
    expect(rule(".tmb-spot-glow")).not.toContain("color-mix");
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

  test("a running time shows plain digits that still tick each second", () => {
    expect(calm.slidingElapsed).toBe(false);
    expect(calm.elapsed).toMatch(/^01:0[5-6]$/);
    expect(calm.elapsedLater).toMatch(/^01:0[6-7]$/);
    expect(calm.elapsedLater).not.toBe(calm.elapsed);
  });

  test("a running badge is still and the spotlight never lights", () => {
    expect(calm.shimmer).toBe(false);
    expect(calm.badgeText).toBe("running");
    expect(calm.spotLitAfterMove).toBe(false);
  });
});
