// Drives the dashboard's expanding search box in a DOM of its own process, as theme-menu-render.ts
// does, and prints what a user would see after each step as JSON.
//
// Usage: bun skin-motion-render.ts [calm | hover-highlight | lit | buttons]
// With buttons, it prints what a mouse or the keyboard lights on a button alone, a disabled one, a tab group and a menu.
// With calm, the DOM prefers reduced motion, and it prints what the counting numbers, the running
// badge, the clock, the running times and how often each rendered, and the hover highlight show then. With hover-highlight, it prints the tone and item the
// hover highlight takes for each point in a page of cards and rows. With lit, it prints the hover highlight's state as a mouse enters a
// card's row, moves inside it frame by frame, scrolls, goes to the next row and leaves, as the keyboard focuses a row, and all again under reduced motion.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type SearchStep = {
  step: string;
  open: boolean;
  button: string | null;
  field: string | null;
  value: string | null;
  focus: string;
};
export type CalmReport = { count: string | null; countLater: string | null; shimmer: boolean; badgeText: string; slidingClock: boolean; clock: string | null; highlightLitOnEnter: boolean; slidingElapsed: boolean; elapsed: string | null; elapsedLater: string | null; steadyElapsed: string | null; renders: { turning: number; steady: number } };
export type SkinMotionReport = { steps: SearchStep[] };
export type HoverHighlightReport = Record<string, { tone: string; item: string } | null>;
export type ButtonsReport = { highlights: number; lit: Record<string, string[]> };
export type LitGlow = { tone: string | null; lit: boolean; top: string; height: string; groups: string[]; rings: number; squaresOutsideRings: number; source: string; squares: string[] };
export type LitStep = { hidden: boolean; glows: LitGlow[] };
export type LitReport = {
  listeners: string[];
  inside: { renders: number; framesAsked: number; framesWaiting: number; sourceBeforeFrame: string; mutations: number };
  framesAfterLeaving: number;
  steps: Record<"before" | "entered" | "moved" | "scrolled" | "passing" | "nextRow" | "head" | "left" | "faded" | "clicked" | "headFocused" | "focused" | "blurred" | "hoveredFocus" | "focusKept" | "removed" | "swept" | "calmEntered" | "calmLeft", LitStep>;
};

type El = {
  tagName: string;
  value?: string;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  dispatchEvent(event: unknown): boolean;
  appendChild(child: El): void;
  click(): void;
};
type EventInit = { bubbles: boolean; key?: string };
type Dom = {
  document: {
    body: El;
    activeElement: El | null;
    createElement(tag: string): El;
  };
  PointerEvent: new (type: string, init: EventInit) => unknown;
  KeyboardEvent: new (type: string, init: EventInit) => unknown;
  Event: new (type: string, init: EventInit) => unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

async function calm(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const win = globalThis as unknown as {
    matchMedia(q: string): { matches: boolean; media: string; addEventListener(): void; removeEventListener(): void; addListener(): void; removeListener(): void };
  };
  win.matchMedia = (q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ CountUp }, { Badge }, { AppHeader }, { Box }, { Elapsed }, { createRoot }, react] = await Promise.all([
    import(path.join(web, "ui", "CountUp.tsx")),
    import(path.join(web, "shared", "Badge.tsx")),
    import(path.join(web, "ui", "AppHeader.tsx")),
    import(path.join(web, "ui", "Box.tsx")),
    import(path.join(web, "ui", "Elapsed.tsx")),
    import("react-dom/client"),
    import("react"),
  ]);
  const { act, createElement, Profiler } = react;
  const renders = { turning: 0, steady: 0 };
  const counted = (id: keyof typeof renders, child: import("react").ReactNode) => createElement(Profiler, { id, onRender: () => renders[id]++ }, child);
  const dom = globalThis as unknown as Dom & { document: { querySelector(s: string): (El & { textContent: string | null; hidden?: boolean }) | null } };
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const { document, PointerEvent } = dom;
  const root = document.createElement("div");
  document.body.appendChild(root);
  await act(async () =>
    createRoot(root).render(
      createElement(
        "div",
        null,
        createElement(AppHeader, { home: "#/overview" }),
        createElement(Box, null, createElement("span", { "data-count": "" }, createElement(CountUp, { value: 448 }))),
        createElement(Badge, { value: "running" }),
        counted("turning", createElement("span", { "data-run-time": "" }, createElement(Elapsed, { since: new Date(Date.now() - 119_600).toISOString() }))),
        counted("steady", createElement("span", { "data-steady-time": "" }, createElement(Elapsed, { since: new Date(Date.now() - 65_000).toISOString() }))),
      ),
    ),
  );
  const count = () => document.querySelector("[data-count] [aria-hidden]")?.textContent ?? null;
  const first = count();
  const elapsed = () => document.querySelector("[data-run-time] [aria-hidden]")?.textContent ?? null;
  const elapsedFirst = elapsed();
  await act(async () => settle(1100));
  const card = document.querySelector(".tmb-card")!;
  await act(async () => {
    card.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  });
  const report: CalmReport = {
    count: first,
    countLater: count(),
    shimmer: document.querySelector(".tmb-shimmer") !== null,
    badgeText: document.querySelector("[data-status-tone]")?.textContent ?? "",
    slidingClock: document.querySelector("[data-clock]") !== null,
    clock: document.querySelector("time [aria-hidden]")?.textContent ?? null,
    highlightLitOnEnter: document.querySelector(".tmb-card > .tmb-hover-highlight")?.hidden === false,
    slidingElapsed: document.querySelector("[data-run-time] [data-sliding]") !== null,
    elapsed: elapsedFirst,
    elapsedLater: elapsed(),
    steadyElapsed: document.querySelector("[data-steady-time] [aria-hidden]")?.textContent ?? null,
    renders,
  };
  await printReport(report);
  process.exit(0);
}

async function hoverHighlight(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  type Node = { id: string };
  const document = (globalThis as unknown as { document: { body: { innerHTML: string }; getElementById(id: string): Node | null } }).document;
  const { highlightItem, highlightTone } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "ui", "HoverHighlight.tsx"));
  document.body.innerHTML = `
  <div id="card" data-hover-highlight-host>
    <header><button id="head">Sort</button></header>
    <div id="plain" data-hover-highlight-row><span id="a">a</span></div>
    <div id="running" data-hover-highlight-row><span data-status-tone="run">running</span><span id="b">b</span></div>
    <div id="failed" data-hover-highlight-row data-hover-highlight-tone="bad"><span data-status-tone="ok">done</span><span id="c">c</span></div>
    <div id="inner" data-hover-highlight-host><span id="d">d</span></div>
  </div>
  <div id="toned" data-hover-highlight-host data-hover-highlight-tone="warn"><span id="e">e</span></div>
  <div id="outer" data-hover-highlight-host><span id="f">f</span><div data-hover-highlight-host><div data-hover-highlight-row>g</div></div></div>`;
  const at = (host: string, target: string) => {
    const card = document.getElementById(host)!;
    const item = highlightItem(card, document.getElementById(target)!) as Node | null;
    return item && { tone: highlightTone(card, item) as string, item: item.id };
  };
  const report: HoverHighlightReport = { "card a": at("card", "a"), "card b": at("card", "b"), "card c": at("card", "c"), "card d": at("card", "d"), "toned e": at("toned", "e"), "card head": at("card", "head"), "card gap": at("card", "card"), "outer f": at("outer", "f") };
  await printReport(report);
  process.exit(0);
}

async function lit(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  let reduce = false;
  (globalThis as unknown as { matchMedia(q: string): unknown }).matchMedia = (q: string) => ({ matches: q.includes("reduce") && reduce, media: q, addEventListener() {}, removeEventListener() {} });
  const listeners: string[] = [];
  const target = (globalThis as unknown as { Element: { prototype: { addEventListener(type: string, ...rest: unknown[]): void } } }).Element.prototype;
  const listen = target.addEventListener;
  const frames: (() => void)[] = [];
  const win = globalThis as unknown as { requestAnimationFrame(f: () => void): number; cancelAnimationFrame(id: number): void };
  let framesAsked = 0;
  win.requestAnimationFrame = (f) => {
    frames.push(f);
    return ++framesAsked;
  };
  win.cancelAnimationFrame = () => {};
  target.addEventListener = function (this: { className?: unknown }, type: string, ...rest: unknown[]) {
    if (this?.className === "tmb-card") listeners.push(type);
    return listen.call(this, type, ...rest);
  };
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ Box, BoxRow }, { createRoot }, react] = await Promise.all([import(path.join(web, "ui", "Box.tsx")), import("react-dom/client"), import("react")]);
  const { act, createElement, Profiler } = react;
  type Found = El & { id: string; hidden: boolean; className: string; style: { top: string; height: string; transform: string }; hasAttribute(name: string): boolean; focus(): void; blur(): void; closest(s: string): Found | null; matches(s: string): boolean; querySelectorAll(s: string): Iterable<Found>; getBoundingClientRect(): object };
  type Mouse = EventInit & { clientX?: number; clientY?: number; relatedTarget?: unknown };
  const dom = globalThis as unknown as Dom & {
    document: { head: El & { innerHTML: string }; querySelector(s: string): Found | null };
    PointerEvent: new (type: string, init: Mouse) => object;
    Element: { prototype: Found };
    MutationObserver: new (f: (records: unknown[]) => void) => { observe(el: unknown, o: object): void; takeRecords(): unknown[] };
  };
  const { document } = dom;
  document.head.innerHTML = "<style>.tmb-hover-highlight { --tmb-hover-highlight-cell: 11px; --tmb-hover-highlight-gap: 3px; --tmb-hover-highlight-radius: 2px; }</style>";
  const ROW = 40;
  let scrolled = 0;
  dom.Element.prototype.getBoundingClientRect = function (this: Found) {
    if (this.className === "tmb-hover-highlight-clip" || this.className?.startsWith?.("tmb-hover-highlight-clip ")) {
      const top = Number.parseFloat(this.style.top) - scrolled;
      return { left: 0, right: 600, width: 600, top, bottom: top + ROW, height: ROW, x: 0, y: top };
    }
    const row = this.id.startsWith("row") ? Number(this.id.slice(3)) : null;
    const top = row === null ? 0 : row * ROW;
    const height = row === null ? 10 * ROW : ROW;
    return { left: 0, right: 600, width: 600, top, bottom: top + height, height, x: 0, y: top };
  };
  let keyboard = false;
  const matches = dom.Element.prototype.matches;
  dom.Element.prototype.matches = function (this: Found, s: string) {
    return s === ":focus-visible" ? keyboard : matches.call(this, s);
  };
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const mount = document.createElement("div");
  document.body.appendChild(mount);
  const root = createRoot(mount);
  let renders = 0;
  const page = (rows: number) => createElement(Profiler, { id: "card", onRender: () => renders++ }, createElement(Box, { tone: "run" }, createElement("header", { id: "head", tabIndex: 0 }, "Head"), Array.from({ length: rows }, (_, i) => createElement(BoxRow, { key: i, id: `row${i}`, tabIndex: 0 }, createElement("span", { id: `a${i}` }, "a"), createElement("span", { id: `b${i}` }, "b")))));
  await act(async () => root.render(page(10)));

  const step = (): LitStep => {
    const layer = document.querySelector(".tmb-hover-highlight")!;
    return {
      hidden: layer.hidden,
      glows: [...layer.querySelectorAll(".tmb-hover-highlight-clip")].map((g) => ({
        tone: g.className.match(/tmb-tone-(\w+)/)?.[1] ?? null,
        lit: g.hasAttribute("data-lit"),
        top: g.style.top,
        height: g.style.height,
        groups: [...g.querySelectorAll(".tmb-hover-highlight-band, .tmb-hover-highlight-squares")].map((group) => [...group.querySelectorAll("path")].map((p) => p.getAttribute("d")).join("")),
        rings: [...g.querySelectorAll(".tmb-hover-highlight-ring")].length,
        squaresOutsideRings: [...g.querySelectorAll("path")].filter((p) => !p.closest(".tmb-hover-highlight-ring")).length,
        source: (g.querySelector(".tmb-hover-highlight-source") as Found | null)?.style.transform ?? "",
        squares: [...g.querySelectorAll(".tmb-hover-highlight-squares")].map((s) => s.style.transform),
      })),
    };
  };
  const point = (type: string, selector: string, x = 0, y = 0) =>
    act(async () => {
      document.querySelector(selector)!.dispatchEvent(new dom.PointerEvent(type, { bubbles: type !== "pointerleave", clientX: x, clientY: y }));
    });
  const fadeAll = () =>
    act(async () => {
      for (const g of document.querySelector(".tmb-hover-highlight")!.querySelectorAll(".tmb-hover-highlight-clip:not([data-lit])")) {
        g.dispatchEvent(Object.assign(new dom.Event("animationend", { bubbles: true }) as object, { animationName: "tmb-hover-highlight-out" }));
      }
    });

  const steps = {} as LitReport["steps"];
  steps.before = step();
  await point("pointerover", "#a1", 100, 60);
  steps.entered = step();
  const watch = new dom.MutationObserver(() => {});
  watch.observe(document.querySelector(".tmb-card"), { subtree: true, childList: true, attributes: true });
  const paint = () => act(async () => frames.splice(0).forEach((f) => f()));
  const before = { renders, framesAsked };
  for (let i = 0; i < 50; i++) {
    await point("pointermove", "#a1", 100 + i * 10, 70);
    await point("pointerover", i % 2 ? "#a1" : "#b1", 100 + i * 10, 70);
  }
  const sourceBeforeFrame = step().glows[0]!.source;
  const framesWaiting = frames.length;
  await paint();
  const mutations = watch.takeRecords().length;
  const inside = { renders: renders - before.renders, framesAsked: framesAsked - before.framesAsked, framesWaiting, sourceBeforeFrame, mutations };
  steps.moved = step();
  scrolled = 5;
  await act(async () => void document.body.dispatchEvent(new dom.Event("scroll", { bubbles: false })));
  await paint();
  scrolled = 0;
  steps.scrolled = step();
  await point("pointerover", "#a2", 300, 100);
  steps.passing = step();
  await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
  steps.nextRow = step();
  await point("pointerover", "#head", 300, 5);
  steps.head = step();
  await point("pointerleave", ".tmb-card");
  steps.left = step();
  const askedOnLeaving = framesAsked;
  await point("pointermove", "#a5", 200, 210);
  const framesAfterLeaving = framesAsked - askedOnLeaving;
  await fadeAll();
  steps.faded = step();
  await act(async () => document.querySelector("#row3")!.focus());
  steps.clicked = step();
  await act(async () => document.querySelector("#row3")!.blur());
  keyboard = true;
  await act(async () => document.querySelector("#head")!.focus());
  steps.headFocused = step();
  await act(async () => document.querySelector("#row3")!.focus());
  steps.focused = step();
  await point("pointerover", "#a3", 40, 130);
  steps.hoveredFocus = step();
  await point("pointerleave", ".tmb-card");
  steps.focusKept = step();
  await act(async () => document.querySelector("#row3")!.blur());
  steps.blurred = step();
  await fadeAll();
  await point("pointerover", "#a9", 10, 370);
  await act(async () => root.render(page(9)));
  steps.removed = step();
  for (let i = 0; i < 9; i++) await point("pointerover", `#a${i}`, 10, i * ROW + 5);
  steps.swept = step();
  await point("pointerleave", ".tmb-card");
  await fadeAll();
  reduce = true;
  await point("pointerover", "#a1", 100, 60);
  steps.calmEntered = step();
  await point("pointerleave", ".tmb-card");
  steps.calmLeft = step();
  await printReport({ listeners, inside, framesAfterLeaving, steps } satisfies LitReport);
  process.exit(0);
}

async function buttons(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ Button }, { ChoiceMenu }, { SegmentedControl }, { createRoot }, react] = await Promise.all([
    import(path.join(web, "ui", "Button.tsx")),
    import(path.join(web, "ui", "ChoiceMenu.tsx")),
    import(path.join(web, "views", "code", "SegmentedControl.tsx")),
    import("react-dom/client"),
    import("react"),
  ]);
  const { act, createElement } = react;
  type Found = El & { parentElement: Found; textContent: string; offsetTop: number; focus(): void; blur(): void; closest(s: string): Found | null; matches(s: string): boolean; getBoundingClientRect(): object; querySelectorAll(s: string): Iterable<Found>; style: { left: string } };
  const dom = globalThis as unknown as Dom & { document: { querySelector(s: string): Found | null; querySelectorAll(s: string): Iterable<Found> }; Element: { prototype: Found } };
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const { document } = dom;
  // Each item stands at a left of its own, by which its light is known.
  const places = new Map<string, number>();
  const itemOf = (el: Found) => (el.matches("[data-hover-highlight-row]") ? el.textContent : null);
  dom.Element.prototype.getBoundingClientRect = function (this: Found) {
    const item = itemOf(this);
    if (item !== null && !places.has(item)) places.set(item, 100 * (places.size + 1));
    const left = item === null ? 0 : places.get(item)!;
    return { left, right: left + 60, width: 60, top: 0, bottom: 26, height: 26, x: left, y: 0 };
  };
  let keyboard = false;
  const matches = dom.Element.prototype.matches;
  dom.Element.prototype.matches = function (this: Found, s: string) {
    return s === ":focus-visible" ? keyboard : matches.call(this, s);
  };
  const mount = document.createElement("div");
  document.body.appendChild(mount);
  const page = (busy: boolean) =>
    createElement(
      "div",
      null,
      createElement(Button, { id: "alone", disabled: busy }, "Save"),
      createElement(Button, { id: "off", disabled: true }, "Off"),
      createElement(Button, { id: "ariaOff", "aria-disabled": true }, "Aria off"),
      createElement(SegmentedControl, { label: "Tabs", value: "open", onChange() {}, segments: [{ value: "open", label: "Open" }, { value: "closed", label: "Closed" }] }),
      createElement(ChoiceMenu, { label: "Repo", none: "All repos", options: [{ value: "shop", name: "shop", hint: "" }], chosen: [], onChange() {} }),
    );
  const root = createRoot(mount);
  await act(async () => root.render(page(false)));
  const highlights = [...document.querySelectorAll(".tmb-hover-highlight")].length;
  const litNow = () =>
    [...document.querySelectorAll(".tmb-hover-highlight-clip[data-lit]")].map((clip) => {
      const left = Number.parseFloat(clip.style.left);
      return left === 0 ? (clip.closest("[data-hover-highlight-host]")!.getAttribute("id") ?? "a host") : [...places].find(([, at]) => at === left)![0];
    });
  const lit: ButtonsReport["lit"] = {};
  const point = async (step: string, selector: string) => {
    const el = document.querySelector(selector)!;
    await act(async () => void el.dispatchEvent(new dom.PointerEvent("pointerover", { bubbles: true })));
    lit[step] = litNow();
    return () => act(async () => void el.closest("[data-hover-highlight-host]")!.dispatchEvent(new dom.PointerEvent("pointerleave", { bubbles: false })));
  };
  await (await point("disabled", "#off"))();
  await (await point("aria-disabled", "#ariaOff"))();
  await (await point("tab", '[role="radio"]:nth-of-type(2)'))();
  await (await point("between tabs", '[data-hover-highlight-host]:has(> [role="radio"])'))();
  await act(async () => document.querySelector("[data-choice-menu] > button")!.click());
  await (await point("menu item", '[role="menuitemradio"]:nth-of-type(2)'))();
  await (await point("menu's edge", '[role="menu"]'))();
  keyboard = true;
  await act(async () => document.querySelector('[role="radio"]')!.focus());
  lit["focused tab"] = litNow();
  await act(async () => document.querySelector('[role="radio"]')!.blur());
  await point("button", "#alone");
  await act(async () => root.render(page(true)));
  lit["button disabled while lit"] = litNow();
  await printReport({ highlights, lit } satisfies ButtonsReport);
  process.exit(0);
}

async function main(): Promise<void> {
  if (process.argv[2] === "calm") return calm();
  if (process.argv[2] === "lit") return lit();
  if (process.argv[2] === "buttons") return buttons();
  if (process.argv[2] === "hover-highlight") return hoverHighlight();
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const { MotionGlobalConfig } = await import("motion/react");
  MotionGlobalConfig.skipAnimations = true;
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ ExpandingSearch }, { createRoot }, react] = await Promise.all([import(path.join(web, "ui", "ExpandingSearch.tsx")), import("react-dom/client"), import("react")]);
  const { act, createElement, useState } = react;
  const dom = globalThis as unknown as Dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const { document, PointerEvent, KeyboardEvent, Event } = dom;

  function Harness({ initial }: { initial: string }) {
    const [value, setValue] = useState(initial);
    return createElement(ExpandingSearch, {
      label: "Search issues",
      placeholder: "Search…",
      value,
      onValueChange: setValue,
    });
  }

  const steps: SearchStep[] = [];
  const mount = async (initial: string) => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    await act(async () => createRoot(root).render(createElement(Harness, { initial })));
    await settle();
    return root;
  };
  const record = (root: El, step: string) => {
    const button = root.querySelector("button[aria-expanded]");
    const field = root.querySelector("input");
    const active = document.activeElement;
    steps.push({
      step,
      open: root.querySelector("[data-open]")?.getAttribute("data-open") === "true",
      button: button?.getAttribute("aria-label") ?? null,
      field: field?.getAttribute("aria-label") ?? null,
      value: field?.value ?? null,
      focus: active === field && field ? "field" : active === button && button ? "button" : `elsewhere:${(active?.tagName ?? "none").toLowerCase()}`,
    });
  };
  const act0 = async (fn: () => void) => {
    await act(async () => fn());
    await settle();
  };
  const type = (root: El, text: string) => {
    const input = root.querySelector("input")!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const outside = () => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  const escape = (root: El) => root.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));

  const root = await mount("");
  record(root, "closed");
  await act0(() => root.querySelector("button[aria-expanded]")!.click());
  record(root, "expanded");
  await act0(() => type(root, "badge"));
  await act0(outside);
  record(root, "outside click with a query");
  await act0(() => escape(root));
  record(root, "escape");
  await act0(() => root.querySelector("button[aria-expanded]")!.click());
  await act0(outside);
  record(root, "outside click when empty");
  await act0(() => root.querySelector("button[aria-expanded]")!.click());
  await act0(() => root.querySelector("button[aria-label='Close search']")!.click());
  record(root, "close button");

  const restored = await mount("restored query");
  record(restored, "restored");
  await act0(outside);
  record(restored, "restored after outside click");

  await printReport({ steps } satisfies SkinMotionReport);
  process.exit(0);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
  process.exit(1);
});
