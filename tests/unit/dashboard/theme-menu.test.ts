// The dashboard's Theme button and menu: a column of setting tiles of which at most one has its
// panel of choices open beside it, the background and font choices cached in localStorage with a fallback for
// an unknown value, index.html applying them before first paint, and the digital rain's even brightness.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { escapeRegExp, inlineScript } from "./html-text.ts";
import type { ClosingReport, ScrimHole, ThemeMenuReport } from "./theme-menu-render.ts";
import { stepNamed } from "./steps-fixtures.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const RENDER = path.join(import.meta.dir, "theme-menu-render.ts");

let report: ThemeMenuReport;
let closing: ClosingReport;
let closingCalm: ClosingReport;
let closingCalmMidway: ClosingReport;
let closingStalled: ClosingReport;

async function render(mode?: string): Promise<string> {
  const proc = Bun.spawn(["bun", RENDER, ...(mode ? [mode] : [])], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`theme-menu-render.ts ${mode ?? ""} exited ${code}: ${err}`);
  return out;
}

beforeAll(async () => {
  const [steps, animated, calm, calmMidway, stalled] = await Promise.all([render(), render("closing"), render("closing-calm"), render("closing-calm-midway"), render("closing-stalled")]);
  report = JSON.parse(steps) as ThemeMenuReport;
  closing = JSON.parse(animated) as ClosingReport;
  closingCalm = JSON.parse(calm) as ClosingReport;
  closingCalmMidway = JSON.parse(calmMidway) as ClosingReport;
  closingStalled = JSON.parse(stalled) as ClosingReport;
});

const step = (name: string) => stepNamed(report.steps, name);

describe("the Theme menu", () => {
  test("never has more than one row expanded, whatever the pointer, keyboard or tap did", () => {
    for (const s of report.steps) {
      expect(s.expanded.length).toBeLessThanOrEqual(1);
      expect(s.groups.length).toBe(s.expanded.length);
    }
  });

  test("opens on the tiles alone, with focus moved into the menu", () => {
    expect(step("closed")).toMatchObject({ open: "false", expanded: [] });
    expect(step("open")).toMatchObject({ open: "true", expanded: [], groups: [], focus: "panel" });
  });

  test("pointing at a tile shows that setting's label and choices and no other's", () => {
    expect(step("point at Font")).toMatchObject({ expanded: ["font"], groups: ["Font: JetBrains Mono, Geist, System*"] });
    expect(step("point at Background").expanded).toEqual(["background"]);
    expect(step("point at Background").groups[0]).toStartWith("Background: Static, Digital rain");
    expect(step("pointer leaves the menu")).toMatchObject({ expanded: [], groups: [] });
  });

  test("focusing a tile by keyboard, or moving with the arrow keys, expands that tile's row only", () => {
    expect(step("focus Appearance")).toMatchObject({ expanded: ["colorMode"], focus: "tile:colorMode" });
    expect(step("arrow up to Font")).toMatchObject({ expanded: ["font"], focus: "tile:font" });
  });

  test("Tab from a tile reaches its own choices before the next tile", () => {
    expect(step("focus Appearance").tabOrder).toEqual(["Background: Digital rain", "Font: System", "Appearance: System (light)", "Light", "Dark", "System", "Docks: Always shown", "Account and machine: Shown"]);
    expect(step("point at Background").tabOrder.slice(0, 2)).toEqual(["Background: Digital rain", "Static"]);
  });

  test("tapping a tile on touch expands it and collapses the row that was open", () => {
    expect(step("tap Background").expanded).toEqual(["background"]);
  });

  test("marks the chosen option with aria-pressed, not colour alone", () => {
    expect(step("pick Geist").groups).toEqual(["Font: JetBrains Mono, Geist*, System"]);
  });

  test("an Appearance choice switches the colour mode, plainly where View Transitions are missing", () => {
    expect(step("point at Appearance").colorMode).toBeNull();
    expect(step("pick Dark")).toMatchObject({ colorMode: "dark", groups: ["Appearance: Light, Dark*, System"] });
  });

  test("Escape and an outside click close it and return focus to the button", () => {
    expect(step("Escape")).toMatchObject({ open: "false", expanded: [], focus: "button" });
    expect(step("open again").open).toBe("true");
    expect(step("outside click")).toMatchObject({ open: "false", expanded: [], focus: "button" });
  });

  test("closes once focus leaves it for the page, and leaves focus where it went", () => {
    expect(step("open to leave").open).toBe("true");
    expect(step("focus leaves for the page")).toMatchObject({ open: "false", expanded: [] });
    expect(step("focus leaves for the page").focus).not.toBe("panel");
  });

  test("the header's Theme button is a named glass control with aria-expanded", async () => {
    const { AppHeader } = await import(path.join(WEB, "ui", "index.ts"));
    const html = renderToStaticMarkup(createElement(AppHeader, { home: "#/overview" }));
    const button = /<button[^>]*tmb-settings-menu-trigger[^>]*>/.exec(html)?.[0] ?? "";
    expect(button).toContain('aria-label="Theme settings"');
    expect(button).toContain('aria-expanded="false"');
    expect(button).toMatch(/class="[^"]*tmb-control/);
  });

  test("the closed Theme button takes its fill from tmb-control alone, as the Help button beside it does, not the darker fill of tmb-glass", async () => {
    const { AppHeader } = await import(path.join(WEB, "ui", "index.ts"));
    const { PageHelp } = await import(path.join(WEB, "shared", "index.ts"));
    const html = renderToStaticMarkup(createElement(AppHeader, { home: "#/overview", help: createElement(PageHelp, { steps: [] }) }));
    const classes = (button: RegExp) => (/class="([^"]*)"/.exec(button.exec(html)?.[0] ?? "")?.[1] ?? "").split(" ");
    const theme = classes(/<button[^>]*tmb-settings-menu-trigger[^>]*>/);
    const help = classes(/<button[^>]*data-tour="tour-button"[^>]*>/);
    for (const control of [theme, help]) {
      expect(control).toContain("tmb-control");
      expect(control).not.toContain("tmb-glass");
    }
    const skin = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
    const rules = [...skin.matchAll(/([^{}]*\.tmb-settings-menu-trigger[^{}]*)\{([^}]*)\}/g)].filter(([, selector]) => !selector!.includes("scrim"));
    expect(rules.length).toBeGreaterThan(0);
    for (const [, , body] of rules) expect(body).not.toMatch(/background|backdrop-filter|(?<![-\w])filter/);
  });
});

describe("the Theme menu's layer", () => {
  const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
  const rule = (selector: string) => [...css.matchAll(new RegExp(`\\n\\s*${escapeRegExp(selector)} \\{([^}]*)\\}`, "g"))].map((m) => m[1]).join("");

  test("sits above every other layer of the page but the product tour and the blade cursor, from a portal on the body", () => {
    const tourZ = Number(/z-index:\s*(\d+)/.exec(rule(".tmb-tour"))?.[1]);
    const layerZ = Number(/z-index:\s*(\d+)/.exec(rule(".tmb-settings-menu-layer"))?.[1]);
    const cursorZ = Number(/z-index:\s*(\d+)/.exec(rule(".tmb-blade-cursor"))?.[1]);
    const others = [...css.matchAll(/z-index:\s*(-?\d+)/g)].map((m) => Number(m[1])).filter((z) => z !== layerZ && z !== tourZ && z !== cursorZ);
    expect(others.length).toBeGreaterThan(0);
    expect(layerZ).toBeGreaterThan(Math.max(...others));
    expect(tourZ).toBeGreaterThan(layerZ);
    expect(cursorZ).toBeGreaterThan(tourZ);
    expect(readFileSync(path.join(WEB, "ui", "SettingsMenu.tsx"), "utf8")).toMatch(/createPortal\([\s\S]*tmb-settings-menu-layer[\s\S]*document\.body\s*,?\s*\)/);
  });

  test("draws its tiles and their panels of choices on an opaque surface, so nothing behind reads through", () => {
    const popover = /--tmb-popover:\s*light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/i.exec(css);
    expect(popover).not.toBeNull();
    for (const selector of [".tmb-settings-menu-sub-trigger", ".tmb-settings-menu-sub-panel"]) {
      expect(rule(selector)).toMatch(/background:\s*var\(--tmb-popover\);/);
      expect(rule(selector)).not.toContain("backdrop-filter");
    }
  });
});

describe("an opened setting's panel", () => {
  const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
  const rule = (selector: string) => [...css.matchAll(new RegExp(`\\n\\s*${escapeRegExp(selector)} \\{([^}]*)\\}`, "g"))].map((m) => m[1]).join("");
  const group = (props: Record<string, unknown>, component: "ChoiceGroup" | "ChoicesGroup") =>
    import(path.join(WEB, "ui", "index.ts")).then((ui) => renderToStaticMarkup(createElement(ui[component], props)));
  const buttons = (html: string) => html.match(/<button[\s\S]*?<\/button>/g) ?? [];

  test("lists its options one per line, top to bottom, scrolling inside the panel when they do not fit", () => {
    const list = rule(".tmb-settings-menu-sub-panel > .tmb-settings-menu-group");
    expect(list).toMatch(/flex-direction:\s*column;/);
    expect(list).not.toContain("flex-wrap");
    expect(list).toMatch(/overflow-y:\s*auto;/);
    expect(rule(".tmb-settings-menu-item")).toMatch(/width:\s*100%;/);
  });

  test("sets each count at the right edge in tabular figures", () => {
    const count = rule(".tmb-menu-count");
    expect(count).toMatch(/margin-left:\s*auto;/);
    expect(count).toMatch(/font-variant-numeric:\s*tabular-nums;/);
  });

  test("is as wide as its longest option within the skin's named bounds and the window", () => {
    for (const bound of ["min", "max"]) {
      expect(css).toMatch(new RegExp(`--tmb-setting-panel-${bound}: \\d+rem;`));
      expect(rule(".tmb-settings-menu-sub-panel")).toContain(`${bound}-width: min(var(--tmb-setting-panel-${bound}), var(--tmb-setting-panel-room));`);
    }
    expect(rule(".tmb-settings-menu-positioner")).toMatch(/width:\s*max-content;/);
  });

  test("marks the chosen option by a check where one can hold, and every option by a checkbox where several can", async () => {
    const one = buttons(await group({ label: "Mode", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }], value: "b", onPick: () => {} }, "ChoiceGroup"));
    const several = buttons(await group({ label: "Model", allLabel: "All", choices: [{ value: "a", label: "A", count: 3 }], chosen: ["a"], onChange: () => {} }, "ChoicesGroup"));
    for (const [open, chosen] of [one, several]) {
      expect(open).toContain('aria-pressed="false"');
      expect(open).not.toContain("<svg");
      expect(chosen).toContain('aria-pressed="true"');
    }
    expect(one[1]).toContain("octicon-check");
    for (const option of several) expect(option).toContain('data-menu-mark="checkbox"');
    expect(several.join("")).not.toContain("<svg");
  });

  describe("fills only the window", () => {
    type Stretch = { top: number; height: number; lead: number };
    const stretch = async (place: { tileTop: number; firstTileTop: number; bottom: number; least: number }): Promise<Stretch> =>
      (await import(path.join(WEB, "ui", "SettingsMenu.tsx"))).panelStretch(place);

    test("level with its tile, from under the control to the bottom edge", async () => {
      expect(await stretch({ tileTop: 300, firstTileTop: 200, bottom: 900, least: 224 })).toEqual({ top: 200, height: 700, lead: 100 });
    });

    test("from the window's top edge when too little is left under the control", async () => {
      expect(await stretch({ tileTop: 720, firstTileTop: 677, bottom: 900, least: 224 })).toEqual({ top: 8, height: 892, lead: 712 });
      expect((await stretch({ tileTop: 676, firstTileTop: 676, bottom: 900, least: 224 })).top).toBe(676);
    });

    test("when its tile is scrolled above the window or below it", async () => {
      expect(await stretch({ tileTop: -100, firstTileTop: -200, bottom: 900, least: 224 })).toEqual({ top: 8, height: 892, lead: 0 });
      expect(await stretch({ tileTop: 1000, firstTileTop: 950, bottom: 900, least: 224 })).toEqual({ top: 8, height: 892, lead: 892 });
    });

    test("and gives up the space above it before its list scrolls", () => {
      expect(rule(".tmb-settings-menu-positioner::before")).toMatch(/flex:\s*0 9999 var\(--tmb-setting-panel-lead\);/);
      expect(rule(".tmb-settings-menu-hover-bridge")).toMatch(/flex:\s*0 1 auto;\s*min-height:\s*0;/);
    });
  });
});

describe("the page's help under the open Theme menu", () => {
  const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
  const hidden = /\n\s*:root\[data-theme-menu-open\] \.tmb-page-help \{([^}]*)\}/.exec(css)?.[1] ?? "";

  test("is inert, so it takes no focus, from the moment the menu opens until it closes", () => {
    expect(step("closed").pageHelp).toEqual({ inert: false, rootMarked: false, expanded: "false" });
    for (const s of report.steps.filter((s) => s.open === "true")) expect(s.pageHelp).toMatchObject({ inert: true, rootMarked: true });
    expect(step("focus the page help under the menu")).toMatchObject({ focus: "panel", pageHelp: { expanded: "false" } });
  });

  test("returns and works again once the menu closes by Escape or an outside click", () => {
    for (const name of ["Escape", "outside click"]) expect(step(name).pageHelp).toMatchObject({ inert: false, rootMarked: false });
    expect(step("focus the page help")).toMatchObject({ focus: "page help", pageHelp: { inert: false, expanded: "false" } });
    expect(step("click the page help")).toMatchObject({ focus: "tour", pageHelp: { inert: false, expanded: "true" } });
    expect(step("Escape in the tour")).toMatchObject({ focus: "page help", pageHelp: { expanded: "false" } });
  });

  test("stays aside while the menu's close animation runs, and returns once its tiles are gone", () => {
    expect(closing.opened).toMatchObject({ open: "true", rootMarked: true, helpInert: true });
    expect(closing.closing).toMatchObject({ open: "false", rootMarked: true, helpInert: true });
    expect(Number(closing.closing.gooOpacity)).toBeGreaterThan(0);
    expect(closing.closing.tileOpacities.some((o) => Number(o) > 0)).toBe(true);
    expect(closing.released).toMatchObject({ open: "false", rootMarked: false, helpInert: false, gooOpacity: "0", tileOpacities: ["0", "0", "0", "0", "0"] });
    expect(closing.releasedAfterMs).toBeGreaterThan(0);
  });

  test("returns when reduced motion switches on while the menu closes, without waiting for the deadline", () => {
    expect(closingCalmMidway.closing).toMatchObject({ open: "false", rootMarked: true, helpInert: true });
    expect(closingCalmMidway.released).toMatchObject({ open: "false", rootMarked: false, helpInert: false, gooOpacity: null });
    expect(closingCalmMidway.releasedAfterMs).toBeLessThan(closingCalmMidway.deadlineMs / 2);
    expect(closingCalmMidway.helpExpandedOnClick).toBe("true");
  });

  test("returns by the close deadline when the close animation never reports its end", () => {
    expect(closingStalled.closing).toMatchObject({ open: "false", rootMarked: true, helpInert: true });
    expect(closingStalled.released).toMatchObject({ open: "false", rootMarked: false, helpInert: false });
    expect(Number(closingStalled.released?.gooOpacity)).toBeGreaterThan(0);
    expect(closingStalled.releasedAfterMs).toBeGreaterThanOrEqual(closingStalled.deadlineMs - 50);
    expect(closingStalled.releasedAfterMs).toBeLessThanOrEqual(closingStalled.deadlineMs + 1000);
  });

  test("keeps the close deadline as one constant derived from the close animation's duration", () => {
    const source = readFileSync(path.join(WEB, "ui", "SettingsMenu.tsx"), "utf8");
    expect(source).toMatch(/const CLOSE_S = [\d.]+;/);
    expect(source).toMatch(/export const CLOSE_DEADLINE_MS = CLOSE_S \* /);
    expect(source).toMatch(/duration: open \? [\d.]+ : CLOSE_S/);
    expect(source).toMatch(/setTimeout\(closed, CLOSE_DEADLINE_MS\)/);
    expect(closing.deadlineMs).toBeGreaterThan(closing.releasedAfterMs ?? Infinity);
  });

  test("returns at once when the menu closes under reduced motion", () => {
    expect(closingCalm.opened).toMatchObject({ open: "true", rootMarked: true, helpInert: true });
    expect(closingCalm.closing).toMatchObject({ open: "false", rootMarked: false, helpInert: false });
    expect(closingCalm.releasedAfterMs).toBe(0);
  });

  test("is hidden and takes no pointer while the root carries the menu's open state", () => {
    expect(hidden).toMatch(/visibility:\s*hidden;/);
    expect(hidden).toMatch(/opacity:\s*0;/);
    expect(hidden).toMatch(/pointer-events:\s*none;/);
  });

  test("follows the menu's open state alone, with no position shared between the two", () => {
    expect(hidden).not.toMatch(/\d+(px|rem)|top|left|right|inset|transform/);
    expect(readFileSync(path.join(WEB, "ui", "SettingsMenu.tsx"), "utf8")).not.toContain("tmb-page-help");
  });
});

describe("the scrim under the open Theme menu", () => {
  const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
  const block = (selector: string) => [...css.matchAll(new RegExp(`\\n\\s*${escapeRegExp(selector)} \\{([^}]*)\\}`, "g"))].map((m) => m[1]).join("");

  test("covers the page in the menu's layer, under its tiles, and takes the pointer only while the menu is open", () => {
    for (const s of report.steps) {
      expect(s.scrim.present).toBe(s.open === "true");
      expect(s.scrim.takesPointer).toBe(s.open === "true");
      if (s.open === "true") expect(s.scrim.underPanel).toBe(true);
    }
    expect(block(".tmb-settings-menu-scrim")).toMatch(/position:\s*fixed;/);
    expect(block(".tmb-settings-menu-scrim")).toMatch(/inset:\s*0;/);
    expect(block(".tmb-settings-menu-scrim")).not.toContain("z-index");
    expect(block(".tmb-settings-menu-scrim[data-open]")).toMatch(/pointer-events:\s*auto;/);
  });

  test("takes no pointer while the menu's close animation runs", () => {
    expect(closing.opened).toMatchObject({ scrimPresent: true, scrimTakesPointer: true });
    expect(closing.closing).toMatchObject({ scrimPresent: true, scrimTakesPointer: false });
  });

  test("leaves the Theme button uncovered, so the pointer reaches it, with the hole's look kept", () => {
    const hole = report.scrimHole as ScrimHole;
    expect(hole.hole).toEqual({ left: `${hole.button.left}px`, top: `${hole.button.top}px`, right: `${hole.button.right}px`, bottom: `${hole.button.bottom}px` });
    const clip = /clip-path:\s*polygon\(([\s\S]*?)\);/.exec(block(".tmb-settings-menu-scrim"))?.[1] ?? "";
    const [rule, ...points] = clip.split(/,(?![^(]*\))/).map((part) => part.trim());
    expect(rule).toBe("evenodd");
    const length = (value: string, full: number) => {
      const side = /var\(--tmb-scrim-hole-(\w+),\s*([^)]+)\)/.exec(value);
      const resolved = side ? (hole.hole[side[1] as keyof ScrimHole["hole"]] ?? side[2]!) : value;
      return resolved.endsWith("%") ? (parseFloat(resolved) / 100) * full : parseFloat(resolved);
    };
    const polygon = points.map((point) => {
      const [x, y] = point.split(/\s+(?![^(]*\))/);
      return { x: length(x!, hole.viewport.width), y: length(y!, hole.viewport.height) };
    });
    const takesPointerAt = (x: number, y: number) => {
      let inside = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const a = polygon[i]!;
        const b = polygon[j]!;
        if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
      }
      return inside;
    };
    const { left, top, right, bottom } = hole.button;
    for (const [x, y] of [[(left + right) / 2, (top + bottom) / 2], [left + 1, top + 1], [right - 1, bottom - 1]] as const) expect(takesPointerAt(x, y)).toBe(false);
    for (const [x, y] of [[left - 2, (top + bottom) / 2], [(left + right) / 2, bottom + 2], [10, 10], [hole.viewport.width / 2, hole.viewport.height / 2]] as const) expect(takesPointerAt(x, y)).toBe(true);
    expect(block(".tmb-settings-menu-scrim")).toMatch(/mask-image:\s*var\(--tmb-scrim-hole\);/);
  });

  test("the Theme button shows its hover state while the menu is open, as its open state alone does not take on the hover look", () => {
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(",").map((s) => s.trim()), body: m[2]! }));
    const hover = rules.filter((r) => r.selectors.includes(".tmb-settings-menu-trigger:hover")).map((r) => r.body).join("");
    expect(hover).toMatch(/(?<!-)color:/);
    expect(hover).toMatch(/border-color:/);
    const whileOpen = rules.filter((r) => r.selectors.some((s) => /\.tmb-settings-menu-trigger[^\s]*\[aria-expanded/.test(s))).map((r) => r.body).join("");
    expect(whileOpen).not.toMatch(/color:/);
  });

  test("one click on the Theme button while the menu is open closes it once and leaves it closed", () => {
    expect(step("open for the button")).toMatchObject({ open: "true", scrim: { takesPointer: true } });
    expect(step("click the button while open")).toMatchObject({ open: "false", focus: "button" });
    expect(step("after clicking the button while open")).toMatchObject({ open: "false", focus: "button", scrim: { present: false } });
    expect(report.buttonClickWhileOpen.expandedChanges).toEqual(["false"]);
  });

  test("a click on the scrim closes the menu and returns focus to the button, as an outside click does", () => {
    expect(step("open for the scrim")).toMatchObject({ open: "true", scrim: { present: true, takesPointer: true } });
    expect(step("click the scrim")).toMatchObject({ open: "false", expanded: [], focus: "button" });
  });

  test("takes its colour and blur from the skin's tokens, the colour from the page's own background", () => {
    expect(block(".tmb-settings-menu-scrim")).toMatch(/background:\s*var\(--tmb-scrim\);/);
    expect(block(".tmb-settings-menu-scrim")).toMatch(/(?<!-webkit-)backdrop-filter:\s*blur\(var\(--tmb-scrim-blur\)\);/);
    expect(css).toMatch(/--tmb-scrim:\s*rgb\(from var\(--tmb-bg\) r g b \/ \d+%\);/);
    expect(css).toMatch(/--tmb-scrim-blur:\s*\d+px;/);
  });

  test("is not the only sign the menu is open: the button still says so in aria-expanded and its icon", () => {
    for (const s of report.steps.filter((s) => s.scrim.present)) expect(s.open).toBe("true");
  });
});

describe("the background and font settings", () => {
  test("an unknown or missing stored background falls back to Static, a known one is kept, a choice is stored and applied", () => {
    expect(report.settings.background).toEqual({ unknown: "static", missing: "static", kept: "aurora", storedAfterSet: "rain", attributeAfterSet: "rain" });
  });

  test("an unknown or missing stored font falls back to JetBrains Mono, a known one is kept, a choice is stored and applied", () => {
    expect(report.settings.font).toEqual({ unknown: "jetbrains-mono", missing: "jetbrains-mono", kept: "geist", storedAfterSet: "system", attributeAfterSet: "system" });
  });

  test("an unknown or missing stored docks choice falls back to shown, a known one is kept, a choice is stored and applied", () => {
    expect(report.settings.docks).toEqual({ unknown: "shown", missing: "shown", kept: "hide", storedAfterSet: "shown", attributeAfterSet: "shown" });
  });

  test("an unknown or missing stored account and machine choice falls back to shown, a known one is kept, a choice is stored and applied", () => {
    expect(report.settings.identity).toEqual({ unknown: "shown", missing: "shown", kept: "hidden", storedAfterSet: "shown", attributeAfterSet: "shown" });
  });

  test("the menu offers every setting's values, by name", async () => {
    const { BACKGROUND_CHOICES, FONT_CHOICES, COLOR_MODE_CHOICES, DOCKS_CHOICES, IDENTITY_CHOICES } = await import(path.join(WEB, "ui", "index.ts"));
    const { BACKGROUND, FONT, COLOR_MODE, DOCKS, IDENTITY } = await import(path.join(WEB, "theme", "index.ts"));
    const values = (choices: { value: string }[]) => choices.map((c) => c.value).sort();
    expect(values(BACKGROUND_CHOICES)).toEqual([...BACKGROUND.values].sort());
    expect(values(FONT_CHOICES)).toEqual([...FONT.values].sort());
    expect(values(COLOR_MODE_CHOICES)).toEqual([...COLOR_MODE.values].sort());
    expect(values(DOCKS_CHOICES)).toEqual([...DOCKS.values].sort());
    expect(values(IDENTITY_CHOICES)).toEqual([...IDENTITY.values].sort());
    expect(IDENTITY_CHOICES.map((c: { label: string }) => c.label)).toEqual(["Shown", "Hidden"]);
    expect(DOCKS_CHOICES.map((c: { label: string }) => c.label)).toEqual(["Automatically hide", "Always shown"]);
    expect(COLOR_MODE_CHOICES.map((c: { value: string; label: string }) => [c.value, c.label])).toEqual([["light", "Light"], ["dark", "Dark"], ["auto", "System"]]);
    expect(BACKGROUND_CHOICES.map((c: { label: string }) => c.label)).toEqual(["Static", "Digital rain", "Aurora", "Starry night"]);
    expect(FONT_CHOICES.map((c: { label: string }) => c.label)).toEqual(["JetBrains Mono", "Geist", "System"]);
  });
});

describe("index.html's first-paint script", () => {
  const page = readFileSync(path.join(WEB, "index.html"), "utf8");
  const script = inlineScript(page);

  function firstPaint(stored: Record<string, string>, project: Record<string, string> | null = null): Record<string, string> {
    const attributes: Record<string, string> = {};
    const localStorage = { getItem: (key: string) => stored[key] ?? null };
    const document = { getElementById: (id: string) => (id === "tmb-theme" ? { textContent: JSON.stringify(project) } : null), documentElement: { setAttribute: (name: string, value: string) => (attributes[name] = value) } };
    new Function("localStorage", "document", script)(localStorage, document);
    return attributes;
  }

  test("applies the project's values the page was served with, whatever the browser stored", () => {
    const project = { color_mode: "dark", background: "rain", font: "geist", docks: "shown", identity: "hidden" };
    const applied = { "data-color-mode": "dark", "data-background": "rain", "data-font": "geist", "data-docks": "shown", "data-identity": "hidden" };
    expect(firstPaint({}, project)).toEqual(applied);
    expect(firstPaint({ "tmb-color-mode": "light", "tmb-background": "aurora", "tmb-font": "system", "tmb-docks": "hide", "tmb-identity": "shown" }, project)).toEqual(applied);
  });

  test("falls back to the stored choice for each value the page was served without, or with one it does not know", () => {
    expect(firstPaint({ "tmb-background": "stars", "tmb-font": "geist" }, { color_mode: "dark", font: "Comic Sans" })).toEqual({ "data-color-mode": "dark", "data-background": "stars", "data-font": "geist" });
  });

  test("applies each stored choice before the app loads", () => {
    expect(firstPaint({ "tmb-color-mode": "dark", "tmb-background": "stars", "tmb-font": "geist", "tmb-docks": "shown" })).toEqual({
      "data-color-mode": "dark",
      "data-background": "stars",
      "data-font": "geist",
      "data-docks": "shown",
    });
  });

  test("leaves an unknown stored value unapplied, so the stylesheet's default shows", () => {
    expect(firstPaint({ "tmb-background": "lava-lamp", "tmb-font": "Comic Sans", "tmb-color-mode": "sepia", "tmb-docks": "sometimes" })).toEqual({});
  });

  test("accepts exactly the values the settings accept", async () => {
    const { BACKGROUND, FONT, COLOR_MODE, DOCKS, IDENTITY } = await import(path.join(WEB, "theme", "index.ts"));
    for (const setting of [BACKGROUND, FONT, COLOR_MODE, DOCKS, IDENTITY]) {
      for (const value of setting.values) {
        const attribute = setting.key.replace(/^tmb-/, "");
        expect(firstPaint({ [setting.key]: value })).toEqual({ [`data-${attribute}`]: value });
        expect(firstPaint({}, { [attribute.replaceAll("-", "_")]: value })).toEqual({ [`data-${attribute}`]: value });
      }
    }
  });
});

describe("the digital rain", () => {
  test("every glyph's brightness depends on its age alone: full at the head, falling, never above it", async () => {
    const { trailAlpha } = await import(path.join(WEB, "ui", "DigitalRain.tsx"));
    expect(trailAlpha(0)).toBe(1);
    for (let age = 1; age < 26; age++) {
      expect(trailAlpha(age)).toBeLessThan(trailAlpha(age - 1));
      expect(trailAlpha(age)).toBeGreaterThanOrEqual(0);
    }
  });
});
