// Drives the dashboard's theme settings and Theme menu in a DOM of its own process, as
// data-table-render.ts does, and prints what a user would see after each step as JSON.
//
// Usage: bun theme-menu-render.ts [closing | closing-calm | closing-calm-midway | closing-stalled]
// With closing, motion's animations run, and it prints what the root and the page's help show while
// the menu closes and once its close animation ends; closing-calm does the same under reduced motion,
// closing-calm-midway switches reduced motion on once the close has begun, and closing-stalled stops
// every animation frame once the menu is open, so that the close animation never reports its end.
// Each closing mode ends with a click on the page's help, to show whether it works again.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type PageHelpState = { inert: boolean; rootMarked: boolean; expanded: string | null };
export type ScrimState = { present: boolean; takesPointer: boolean; underPanel: boolean };
export type Box = { left: number; top: number; right: number; bottom: number };
export type ScrimHole = { button: Box; hole: Record<keyof Box, string | null>; viewport: { width: number; height: number } };
export type MenuStep = { step: string; open: string | null; expanded: string[]; groups: string[]; focus: string; colorMode: string | null; tabOrder: string[]; pageHelp: PageHelpState; scrim: ScrimState };
export type ClosingSample = { open: string | null; rootMarked: boolean; helpInert: boolean; scrimPresent: boolean; scrimTakesPointer: boolean; gooOpacity: string | null; tileOpacities: string[] };
export type ClosingReport = { opened: ClosingSample; closing: ClosingSample; released: ClosingSample | null; releasedAfterMs: number | null; deadlineMs: number; helpExpandedOnClick: string | null };
export type ClosingVariant = "closing" | "closing-calm" | "closing-calm-midway" | "closing-stalled";
export type SettingsReport = {
  background: { unknown: string; missing: string; kept: string; storedAfterSet: string | null; attributeAfterSet: string | null };
  font: { unknown: string; missing: string; kept: string; storedAfterSet: string | null; attributeAfterSet: string | null };
  docks: { unknown: string; missing: string; kept: string; storedAfterSet: string | null; attributeAfterSet: string | null };
  identity: { unknown: string; missing: string; kept: string; storedAfterSet: string | null; attributeAfterSet: string | null };
};
export type ThemeMenuReport = { settings: SettingsReport; steps: MenuStep[]; scrimHole: ScrimHole | null; buttonClickWhileOpen: { expandedChanges: string[] } };

type El = {
  className: string;
  textContent: string | null;
  dataset: Record<string, string | undefined>;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  dispatchEvent(event: unknown): boolean;
  focus(): void;
  click(): void;
  tagName: string;
  parentElement: El | null;
  nextElementSibling: El | null;
  style: { opacity: string; getPropertyValue(name: string): string };
  getBoundingClientRect(): Box & { width: number; height: number };
  classList: { contains(name: string): boolean };
  closest(selector: string): El | null;
};
type EventInit = { bubbles: boolean; cancelable?: boolean; key?: string; pointerType?: string };
type Dom = {
  document: El & { body: El & { appendChild(child: El): void }; documentElement: El; activeElement: El | null; createElement(tag: string): El };
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
  PointerEvent: new (type: string, init: EventInit) => unknown;
  KeyboardEvent: new (type: string, init: EventInit) => unknown;
  MutationObserver: new (callback: () => void) => { observe(target: El, init: { attributes: boolean; attributeFilter: string[] }): void; disconnect(): void };
  innerWidth: number;
  innerHeight: number;
  requestAnimationFrame(callback: (time: number) => void): number;
  matchMedia(query: string): unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  // happy-dom's Web Animations cannot run motion's animations; motion then jumps each one to its end.
  const { MotionGlobalConfig } = await import("motion/react");
  MotionGlobalConfig.skipAnimations = true;
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ BACKGROUND, DOCKS, FONT, IDENTITY }, { ThemeMenu }, { THEME_MENU_OPEN_ATTRIBUTE }, { HELP, PageHelp }, { createRoot }, react] = await Promise.all([
    import(path.join(web, "theme", "index.ts")),
    import(path.join(web, "ui", "ThemeMenu.tsx")),
    import(path.join(web, "ui", "SettingsMenu.tsx")),
    import(path.join(web, "shared", "index.ts")),
    import("react-dom/client"),
    import("react"),
  ]);
  const { act } = react;
  const { document, localStorage, PointerEvent, KeyboardEvent, MutationObserver, innerWidth, innerHeight } = globalThis as unknown as Dom;
  (globalThis as unknown as Dom).IS_REACT_ACT_ENVIRONMENT = true;
  const html = document.documentElement;

  const probe = (setting: typeof BACKGROUND, unknown: string, kept: string, next: string) => {
    localStorage.setItem(setting.key, unknown);
    const fromUnknown = setting.stored();
    localStorage.removeItem(setting.key);
    const fromMissing = setting.stored();
    localStorage.setItem(setting.key, kept);
    const fromKept = setting.stored();
    setting.set(next);
    return {
      unknown: fromUnknown,
      missing: fromMissing,
      kept: fromKept,
      storedAfterSet: localStorage.getItem(setting.key),
      attributeAfterSet: html.getAttribute(`data-${setting.key.replace(/^tmb-/, "")}`),
    };
  };
  const settings: SettingsReport = {
    background: probe(BACKGROUND, "lava-lamp", "aurora", "rain"),
    font: probe(FONT, "Comic Sans", "geist", "system"),
    docks: probe(DOCKS, "sometimes", "hide", "shown"),
    identity: probe(IDENTITY, "sometimes", "hidden", "shown"),
  };

  const root = document.createElement("div");
  document.body.appendChild(root);
  const outside = document.createElement("button");
  document.body.appendChild(outside);
  const helpRoot = document.createElement("div");
  document.body.appendChild(helpRoot);
  await act(async () => {
    createRoot(root).render(react.createElement(ThemeMenu));
    createRoot(helpRoot).render(react.createElement(PageHelp, { steps: HELP.overview }));
  });
  await act(() => settle());

  const button = () => document.querySelector(".tmb-settings-menu-trigger")!;
  const buttonBox = { left: 960, top: 12, right: 992, bottom: 44, width: 32, height: 32, x: 960, y: 12 };
  button().getBoundingClientRect = () => buttonBox;
  let scrimHole: ScrimHole | null = null;

  const helpTrigger = () => document.querySelector(".tmb-page-help button")!;
  const row = (key: string) => document.querySelector(`.tmb-settings-menu-row[data-setting="${key}"]`)!;
  const tile = (key: string) => row(key).querySelector(".tmb-settings-menu-sub-trigger")!;
  const describe = (el: El | null) => {
    if (!el || el === document.body) return "body";
    if (el.classList.contains("tmb-settings-menu-trigger")) return "button";
    if (el.classList.contains("tmb-settings-menu-panel")) return "panel";
    if (el.closest(".tmb-page-help")) return "page help";
    if (el.closest(".tmb-tour")) return "tour";
    if (el.classList.contains("tmb-settings-menu-sub-trigger")) return `tile:${el.closest(".tmb-settings-menu-row")?.dataset["setting"]}`;
    return el.tagName.toLowerCase();
  };
  const scrimState = (): ScrimState => {
    const scrim = document.querySelector(".tmb-settings-menu-scrim");
    const panel = document.querySelector(".tmb-settings-menu-panel");
    let later = scrim?.nextElementSibling ?? null;
    while (later && later !== panel) later = later.nextElementSibling;
    return { present: scrim !== null, takesPointer: scrim?.hasAttribute("data-open") ?? false, underPanel: scrim !== null && later === panel && scrim.parentElement?.classList.contains("tmb-settings-menu-layer") === true };
  };
  const steps: MenuStep[] = [];
  const record = (step: string) =>
    steps.push({
      step,
      open: button().getAttribute("aria-expanded"),
      expanded: Array.from(document.querySelectorAll(".tmb-settings-menu-row[data-expanded]"), (r) => r.dataset["setting"] ?? ""),
      groups: Array.from(document.querySelectorAll('.tmb-settings-menu-sub-panel [role="group"]'), (g) => {
        const choices = Array.from(g.querySelectorAll("button"), (b) => `${b.textContent}${b.getAttribute("aria-pressed") === "true" ? "*" : ""}`);
        return `${g.getAttribute("aria-label")}: ${choices.join(", ")}`;
      }),
      focus: describe(document.activeElement),
      colorMode: html.getAttribute("data-color-mode"),
      tabOrder: Array.from(document.querySelectorAll(".tmb-settings-menu-panel button"), (b) => b.getAttribute("aria-label") ?? b.textContent ?? ""),
      scrim: scrimState(),
      pageHelp: {
        inert: document.querySelector(".tmb-page-help")!.hasAttribute("inert"),
         rootMarked: html.hasAttribute(THEME_MENU_OPEN_ATTRIBUTE),
        expanded: helpTrigger().getAttribute("aria-expanded"),
      },
    });
  const run = async (step: string, action: () => void) => {
    await act(async () => {
      action();
      await settle();
    });
    record(step);
  };
  const pointer = (type: string, el: El, pointerType = "mouse") =>
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType }));

  record("closed");
  await run("open", () => button().click());
  await run("point at Font", () => {
    pointer("pointerover", tile("font"));
    pointer("pointerenter", tile("font"));
  });
  await run("point at Background", () => {
    pointer("pointerout", tile("font"));
    pointer("pointerover", tile("background"));
  });
  await run("pointer leaves the menu", () => {
    pointer("pointerout", tile("background"));
    pointer("pointerleave", document.querySelector(".tmb-settings-menu-panel")!);
  });
  await run("focus Appearance", () => tile("colorMode").focus());
  await run("arrow up to Font", () => tile("colorMode").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })));
  await run("tap Background", () => {
    pointer("pointerover", tile("background"), "touch");
    tile("background").click();
  });
  await run("point at Font again", () => pointer("pointerover", tile("font")));
  await run("pick Geist", () => row("font").querySelectorAll('[role="group"] button')[1]!.click());
  await run("point at Appearance", () => pointer("pointerover", tile("colorMode")));
  await run("pick Dark", () => row("colorMode").querySelectorAll('[role="group"] button')[1]!.click());
  await run("Escape", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await run("open again", () => button().click());
  await run("focus the page help under the menu", () => helpTrigger().focus());
  await run("outside click", () => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  await run("open for the scrim", () => button().click());
  scrimHole = {
    button: { left: buttonBox.left, top: buttonBox.top, right: buttonBox.right, bottom: buttonBox.bottom },
    hole: Object.fromEntries(
      (["left", "top", "right", "bottom"] as const).map((side) => [side, document.querySelector(".tmb-settings-menu-scrim")!.style.getPropertyValue(`--tmb-scrim-hole-${side}`) || null]),
    ) as ScrimHole["hole"],
    viewport: { width: innerWidth, height: innerHeight },
  };
  await run("click the scrim", () => {
    pointer("pointerdown", document.querySelector(".tmb-settings-menu-scrim")!);
    document.querySelector(".tmb-settings-menu-scrim")!.click();
  });
  await run("open for the button", () => button().click());
  const expandedChanges: string[] = [];
  const watch = new MutationObserver(() => expandedChanges.push(button().getAttribute("aria-expanded") ?? ""));
  watch.observe(button(), { attributes: true, attributeFilter: ["aria-expanded"] });
  await run("click the button while open", () => {
    pointer("pointerdown", button());
    button().click();
  });
  await act(() => settle(300));
  watch.disconnect();
  record("after clicking the button while open");
  await run("open to leave", () => button().click());
  await run("focus leaves for the page", () => outside.focus());
  await run("focus the page help", () => helpTrigger().focus());
  await run("click the page help", () => helpTrigger().click());
  await run("Escape in the tour", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));

  const report: ThemeMenuReport = { settings, steps, scrimHole, buttonClickWhileOpen: { expandedChanges } };
  await printReport(report);
}

async function closing(variant: ClosingVariant): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const win = globalThis as unknown as Dom;
  let calm = variant === "closing-calm";
  const mediaListeners = new Set<() => void>();
  win.matchMedia = (q: string) => ({
    get matches() {
      return calm && q.includes("reduce");
    },
    media: q,
    addEventListener: (_: string, listener: () => void) => mediaListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => mediaListeners.delete(listener),
    addListener() {},
    removeListener() {},
  });
  // motion takes the frame scheduler when it loads, so the stall has to wrap it before the import.
  let framesStalled = false;
  const nextFrame = win.requestAnimationFrame.bind(win);
  win.requestAnimationFrame = (callback) => (framesStalled ? 0 : nextFrame(callback));
  // happy-dom's Web Animations break motion's own; without them motion runs each animation on frames.
  delete (globalThis as unknown as { Element: { prototype: { animate?: unknown } } }).Element.prototype.animate;
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ ThemeMenu }, { THEME_MENU_OPEN_ATTRIBUTE, CLOSE_DEADLINE_MS }, { HELP, PageHelp }, { createRoot }, react] = await Promise.all([
    import(path.join(web, "ui", "ThemeMenu.tsx")),
    import(path.join(web, "ui", "SettingsMenu.tsx")),
    import(path.join(web, "shared", "index.ts")),
    import("react-dom/client"),
    import("react"),
  ]);
  const { act } = react;
  const { document, KeyboardEvent } = globalThis as unknown as Dom;
  (globalThis as unknown as Dom).IS_REACT_ACT_ENVIRONMENT = true;
  const root = document.createElement("div");
  document.body.appendChild(root);
  await act(async () => createRoot(root).render(react.createElement("div", null, react.createElement(ThemeMenu), react.createElement(PageHelp, { steps: HELP.overview }))));
  const sample = (): ClosingSample => ({
    open: document.querySelector(".tmb-settings-menu-trigger")!.getAttribute("aria-expanded"),
    rootMarked: document.documentElement.hasAttribute(THEME_MENU_OPEN_ATTRIBUTE),
    helpInert: document.querySelector(".tmb-page-help")!.hasAttribute("inert"),
    scrimPresent: document.querySelector(".tmb-settings-menu-scrim") !== null,
    scrimTakesPointer: document.querySelector(".tmb-settings-menu-scrim")?.hasAttribute("data-open") ?? false,
    gooOpacity: document.querySelector(".tmb-goo")?.style.opacity ?? null,
    tileOpacities: Array.from(document.querySelectorAll(".tmb-settings-menu-sub-trigger"), (tile) => tile.style.opacity),
  });
  await act(async () => document.querySelector(".tmb-settings-menu-trigger")!.click());
  await act(() => settle(1200));
  const opened = sample();
  framesStalled = variant === "closing-stalled";
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  const closingSample = sample();
  if (variant === "closing-calm-midway") {
    await act(async () => {
      calm = true;
      for (const listener of mediaListeners) listener();
    });
  }
  const closedAt = performance.now();
  let released: ClosingSample | null = closingSample.rootMarked ? null : closingSample;
  let releasedAfterMs: number | null = released ? 0 : null;
  while (!released && performance.now() - closedAt < 3000) {
    await act(() => settle(20));
    const now = sample();
    if (!now.rootMarked) {
      released = now;
      releasedAfterMs = Math.round(performance.now() - closedAt);
    }
  }
  const helpTrigger = document.querySelector(".tmb-page-help button")!;
  await act(async () => helpTrigger.click());
  const helpExpandedOnClick = helpTrigger.getAttribute("aria-expanded");
  await printReport({ opened, closing: closingSample, released, releasedAfterMs, deadlineMs: CLOSE_DEADLINE_MS as number, helpExpandedOnClick } satisfies ClosingReport);
}

const CLOSING_VARIANTS: readonly string[] = ["closing", "closing-calm", "closing-calm-midway", "closing-stalled"] satisfies ClosingVariant[];
const mode = process.argv[2];
(mode === undefined ? main() : CLOSING_VARIANTS.includes(mode) ? closing(mode as ClosingVariant) : Promise.reject(new Error(`unknown mode "${mode}"; use one of ${CLOSING_VARIANTS.join(", ")}`))).then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.stack : error));
    process.exit(1);
  },
);
