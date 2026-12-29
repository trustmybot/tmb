// The blade cursor: its shape and colours are the logo's, one attribute both hides the system's cursor on the element
// under the mouse and shows the drawn blade, no move changes the root, so the browser never works out the whole page anew, the rule that hides outranks every other cursor rule, and the drawn blade follows the mouse alone.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import tailwind from "bun-plugin-tailwind";
import { readFileSync } from "node:fs";
import path from "node:path";

setDefaultTimeout(30_000);

const ROOT = path.join(import.meta.dir, "..", "..", "..");
const WEB = path.join(ROOT, "src", "dashboard", "web");
const HIDING = ":root [data-blade-cursor-drawn]";

type Style = { setProperty(name: string, value: string): void; getPropertyValue(name: string): string; getPropertyPriority(name: string): string; transform: string };
type El = {
  style: Style;
  animate: unknown;
  closest(selector: string): El | null;
  querySelector(selector: string): El | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  hasAttribute(name: string): boolean;
  getAttributeNames(): string[];
  dispatchEvent(event: unknown): boolean;
  remove(): void;
};
type Dom = {
  document: {
    documentElement: El;
    body: El & { innerHTML: string };
    createElement(tag: string): El;
    getElementById(id: string): El | null;
    querySelectorAll(selector: string): Iterable<El>;
    elementFromPoint(x: number, y: number): El | null;
  };
  PointerEvent: new (type: string, init?: { bubbles?: boolean; clientX?: number; clientY?: number; pointerType?: string }) => unknown;
  Event: new (type: string) => unknown;
  getComputedStyle: unknown;
  matchMedia: unknown;
};
type BladeModule = { BLADE_PATH: string; readCursorTokens(rules: unknown[]): void; followWithBlade(blade: El): () => void };
const dom = globalThis as unknown as Dom;
let blade: BladeModule;

const skin = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
const token = (name: string) => new RegExp(`${name}: ([^;]+);`).exec(skin)?.[1] ?? "";
const COLOURS = token("--tmb-blade-colours").split(" ");

const logo = readFileSync(path.join(WEB, "assets", "trustmybot-mark-dark.svg"), "utf8");
const logoBlades = [...logo.matchAll(/<path d="([^"]+)" fill="(#[0-9a-f]{6})"/g)].map(([, d, fill]) => ({ d: d!, fill: fill! }));

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  blade = (await import(path.join(WEB, "ui", "BladeCursor.tsx"))) as BladeModule;
});
afterAll(() => GlobalRegistrator.unregister());

describe("the blade's drawing", () => {
  test("is the logo's top blade, moved so that its long tip is at 0,0", () => {
    const [root, right, tip, left] = [...logoBlades[0]!.d.matchAll(/([\d.]+) ([\d.]+)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
    const from = (p: { x: number; y: number }) => `${+(p.x - tip!.x).toFixed(2)} ${+(p.y - tip!.y).toFixed(2)}`;
    expect(blade.BLADE_PATH).toBe(`M${from(tip!)} ${from(left!)} ${from(root!)}${from(right!)}z`);
  });

  test("runs through the logo's six colours in the order of its blades", () => {
    expect(COLOURS).toEqual(logoBlades.map((b) => b.fill));
  });
});

describe("the skin's cursor rules", () => {
  let css: string;
  beforeAll(async () => {
    const built = await Bun.build({ entrypoints: [path.join(WEB, "styles.css")], root: ROOT, plugins: [tailwind], throw: true });
    css = await built.outputs[0]!.text();
  });

  test("the hiding rule is important in the first layer that sets a cursor, and no other rule's cursor is as strong", () => {
    const order = /@layer theme, ?base, ?components, ?utilities;/.exec(css);
    expect(order).not.toBeNull();
    const layersBefore = [...css.slice(0, order!.index).matchAll(/@layer ([\w-]+)/g)].map(([, name]) => name);
    expect(layersBefore).toEqual(["properties"]);
    const layer = skin.slice(skin.indexOf("@layer theme {"), skin.indexOf("@layer base {", skin.indexOf("@layer theme {")));
    expect(layer).toContain(HIDING);
    expect(layer).toMatch(/::after \{\s*cursor: none !important;/);
    expect(skin.replace(layer, "")).not.toMatch(/cursor:[^;]*!important/);
  });

  test("the attribute that hides the system's cursor is the one that shows the drawn blade, never under forced colours", () => {
    const guarded = skin.slice(skin.indexOf("@media not (forced-colors: active) {"), skin.indexOf("@layer base {", skin.indexOf("@media not (forced-colors: active) {")));
    expect(guarded).toMatch(/\.tmb-blade-cursor\[data-blade-cursor-drawn\] \{\s*display: block;/);
    expect(guarded).toContain(HIDING);
    expect(skin.replace(guarded, "")).not.toContain("data-blade-cursor-drawn");
  });

  test("the hover highlight's wave and the blade's colour read one period", () => {
    expect(css.match(/--tmb-hover-highlight-period: ?[\d.]+/g)).toHaveLength(1);
  });

  test("a rule that sets a redrawn cursor reads its token, nested ones too, and others stay", () => {
    const rule = (cursor: string, cssRules: unknown[] = []) => {
      const style = dom.document.createElement("i").style;
      style.setProperty("cursor", cursor);
      return { style, cssRules };
    };
    const [hand, busy, inner] = [rule("pointer"), rule("progress"), rule("not-allowed")];
    blade.readCursorTokens([hand, { cssRules: [busy, inner] }]);
    expect([hand, busy, inner].map((r) => r.style.getPropertyValue("cursor"))).toEqual(["var(--tmb-cursor-pointer, pointer)", "progress", "var(--tmb-cursor-not-allowed, not-allowed)"]);
  });
});

describe("following the mouse", () => {
  type Run = { frames: { fill: string[] }; timing: { duration: number; direction: string; iterations: number }; isCancelled: boolean };
  let runs: Run[];
  let media: string[];
  let stop: () => void;
  let drawn: El;
  let under: El | null;
  const real = { getComputedStyle: dom.getComputedStyle, matchMedia: dom.matchMedia };
  const root = () => dom.document.documentElement;
  /** Whether the drawn blade shows, the still image does, or the page has the system's cursors. */
  const state = () => (drawn.hasAttribute("data-blade-cursor-drawn") ? "drawn" : root().hasAttribute("data-blade-cursor") ? "still" : null);
  /** The elements without the system's cursor. */
  const hidden = () => [...dom.document.querySelectorAll("[data-blade-cursor-drawn]")].filter((of) => of !== drawn).map((of) => of.getAttribute("id"));
  const el = (id: string) => dom.document.getElementById(id)!;

  /** A cursor as the browser computes it under the skin: inherited from the nearest element that sets one, none while the blade is drawn. */
  const cursorOf = (of: El) => {
    if (of.hasAttribute("data-blade-cursor-drawn")) return "none";
    return of.closest("[data-sets]")?.getAttribute("data-sets") ?? 'url("blade") 4 4, auto';
  };
  const mouse = (type: string, target: El, x = 0, y = 0, pointerType = "mouse") => target.dispatchEvent(new dom.PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerType }));

  beforeEach(() => {
    runs = [];
    media = [];
    under = null;
    dom.matchMedia = (query: string) => ({ matches: media.some((m) => query.includes(m)) });
    dom.getComputedStyle = (of: El) => ({ cursor: cursorOf(of), userSelect: "none", getPropertyValue: (name: string) => token(name) });
    dom.document.elementFromPoint = () => under;
    dom.document.body.innerHTML = `
      <p id="plain">plain</p>
      <div id="row" data-sets='url("blade") 4 4, pointer'><span id="name">name</span><button id="inner" data-sets="pointer">inner</button></div>
      <button id="other" data-sets="pointer">other</button>
      <button id="off" data-sets="pointer" aria-disabled="true"><b id="offText">off</b></button>
      <div id="blade" aria-hidden="true"></div>`;
    drawn = el("blade");
    stop = blade.followWithBlade(drawn);
    drawn.querySelector("path:last-of-type")!.animate = (frames: Run["frames"], timing: Run["timing"]) => {
      const run = { frames, timing, isCancelled: false };
      runs.push(run);
      return { cancel: () => (run.isCancelled = true) };
    };
  });
  afterEach(() => {
    stop();
    dom.getComputedStyle = real.getComputedStyle;
    dom.matchMedia = real.matchMedia;
  });

  const frame = () => new Promise((resolve) => setTimeout(resolve, 60));

  test("is the still image on plain areas, and drawn with its tip at the mouse over a clickable one", () => {
    mouse("pointerover", el("plain"), 5, 5);
    expect(state()).toBe("still");
    mouse("pointerover", el("name"), 50, 60);
    expect([state(), drawn.style.transform]).toEqual(["drawn", "translate3d(46px, 56px, 0)"]);
    mouse("pointermove", el("name"), 70, 80);
    expect(drawn.style.transform).toBe("translate3d(66px, 76px, 0)");
    expect(hidden()).toEqual(["name"]);
    mouse("pointerover", el("plain"), 5, 5);
    expect([state(), runs[0]!.isCancelled, hidden()]).toEqual(["still", true, []]);
  });

  test("a move changes nothing on the root, whatever it comes over, and hides the cursor on the one element under it", () => {
    const attributes = () => root().getAttributeNames().map((name) => [name, root().getAttribute(name)]);
    mouse("pointerover", el("plain"), 5, 5);
    const before = attributes();
    for (const id of ["name", "inner", "row", "other", "offText", "plain", "name"]) {
      mouse("pointerover", el(id), 50, 60);
      mouse("pointermove", el(id), 51, 61);
      expect(attributes()).toEqual(before);
      expect(hidden()).toEqual(state() === "drawn" ? [id] : []);
    }
  });

  test("runs its colour from the brightest and back, one highlight period each way", () => {
    mouse("pointerover", el("name"));
    expect(runs[0]).toMatchObject({ frames: { fill: COLOURS }, timing: { duration: 1600, direction: "alternate", iterations: Infinity } });
  });

  test("keeps the colour running inside one item, a clickable inside it too, and starts it again on the next", () => {
    mouse("pointerover", el("name"));
    mouse("pointerover", el("inner"));
    mouse("pointerover", el("row"));
    expect([state(), runs.length]).toEqual(["drawn", 1]);
    mouse("pointerover", el("other"));
    expect([state(), runs.length, runs[0]!.isCancelled, runs[1]!.isCancelled]).toEqual(["drawn", 2, true, false]);
  });

  test("takes the priority from an important inline cursor, which would outrank the hiding rule", () => {
    el("name").setAttribute("style", "cursor: pointer !important");
    mouse("pointerover", el("name"));
    expect([el("name").style.getPropertyValue("cursor"), el("name").style.getPropertyPriority("cursor")]).toEqual(["pointer", ""]);
  });

  test("stays still over a disabled control", () => {
    mouse("pointerover", el("offText"));
    expect([state(), runs.length]).toEqual(["still", 0]);
  });

  test("goes when the mouse leaves the window, and gives the system its cursors back when stopped", () => {
    mouse("pointerover", el("name"));
    root().dispatchEvent(new dom.PointerEvent("pointerleave"));
    expect([state(), runs[0]!.isCancelled]).toEqual(["still", true]);
    mouse("pointerover", el("name"));
    stop();
    expect([state(), runs[1]!.isCancelled]).toEqual([null, true]);
    mouse("pointerover", el("name"));
    expect(state()).toBeNull();
  });

  test.each(["touch", "pen"])("shows no blade for %s, and returns with the mouse", (pointerType) => {
    mouse("pointerover", el("name"));
    mouse("pointerdown", el("name"), 0, 0, pointerType);
    expect([state(), runs[0]!.isCancelled]).toEqual([null, true]);
    mouse("pointermove", el("name"));
    expect(state()).toBe("drawn");
  });

  test("holds its colour still under reduced motion, and leaves forced colours the system's cursors", () => {
    media = ["prefers-reduced-motion"];
    mouse("pointerover", el("name"));
    expect([state(), runs.length]).toEqual(["drawn", 0]);
    mouse("pointerover", el("plain"));
    media = ["forced-colors"];
    mouse("pointerover", el("name"));
    expect([state(), runs.length]).toEqual(["still", 0]);
  });

  test("follows what comes under a still mouse by a scroll or a change of the page", async () => {
    mouse("pointerover", el("plain"), 5, 5);
    under = el("other");
    dom.document.body.dispatchEvent(new dom.Event("scroll"));
    await frame();
    expect(state()).toBe("drawn");
    under = el("plain");
    el("other").remove();
    await frame();
    expect(state()).toBe("still");
  });
});
