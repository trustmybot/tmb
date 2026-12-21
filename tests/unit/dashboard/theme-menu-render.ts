// Drives the dashboard's theme settings and Theme menu in a DOM of its own process, as
// data-table-render.ts does, and prints what a user would see after each step as JSON.
//
// Usage: bun theme-menu-render.ts [closing | closing-calm]
// With closing, motion's animations run, and it prints what the root and the page's help show while
// the menu closes and once its close animation ends; closing-calm does the same under reduced motion.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type PageHelpState = { inert: boolean; rootMarked: boolean; expanded: string | null };
export type ScrimState = { present: boolean; takesPointer: boolean; underPanel: boolean };
export type MenuStep = { step: string; open: string | null; expanded: string[]; groups: string[]; focus: string; colorMode: string | null; tabOrder: string[]; pageHelp: PageHelpState; scrim: ScrimState };
export type ClosingSample = { open: string | null; rootMarked: boolean; helpInert: boolean; gooOpacity: string | null; tileOpacities: string[] };
export type ClosingReport = { opened: ClosingSample; closing: ClosingSample; released: ClosingSample | null; releasedAfterMs: number | null };
export type SettingsReport = {
  background: { unknown: string; missing: string; kept: string; storedAfterSet: string | null; attributeAfterSet: string | null };
  font: { unknown: string; missing: string; kept: string; storedAfterSet: string | null; attributeAfterSet: string | null };
};
export type ThemeMenuReport = { settings: SettingsReport; steps: MenuStep[] };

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
  style: { opacity: string };
  classList: { contains(name: string): boolean };
  closest(selector: string): El | null;
};
type EventInit = { bubbles: boolean; key?: string; pointerType?: string };
type Dom = {
  document: El & { body: El & { appendChild(child: El): void }; documentElement: El; activeElement: El | null; createElement(tag: string): El };
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
  PointerEvent: new (type: string, init: EventInit) => unknown;
  KeyboardEvent: new (type: string, init: EventInit) => unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  // happy-dom's Web Animations cannot run motion's animations; motion then jumps each one to its end.
  const { MotionGlobalConfig } = await import("motion/react");
  MotionGlobalConfig.skipAnimations = true;
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ BACKGROUND, FONT }, { ThemeMenu, THEME_MENU_OPEN_ATTRIBUTE }, { HELP, PageHelp }, { createRoot }, react] = await Promise.all([
    import(path.join(web, "theme", "index.ts")),
    import(path.join(web, "ui", "ThemeMenu.tsx")),
    import(path.join(web, "shared", "index.ts")),
    import("react-dom/client"),
    import("react"),
  ]);
  const { act } = react;
  const { document, localStorage, PointerEvent, KeyboardEvent } = globalThis as unknown as Dom;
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
  };

  const root = document.createElement("div");
  document.body.appendChild(root);
  const helpRoot = document.createElement("div");
  document.body.appendChild(helpRoot);
  await act(async () => {
    createRoot(root).render(react.createElement(ThemeMenu));
    createRoot(helpRoot).render(react.createElement(PageHelp, { page: "Overview", help: HELP.overview }));
  });
  await act(() => settle());

  const button = () => document.querySelector(".tmb-theme-button")!;
  const helpTrigger = () => document.querySelector(".tmb-page-help button")!;
  const row = (key: string) => document.querySelector(`.tmb-theme-row[data-setting="${key}"]`)!;
  const tile = (key: string) => row(key).querySelector(".tmb-theme-tile")!;
  const describe = (el: El | null) => {
    if (!el || el === document.body) return "body";
    if (el.classList.contains("tmb-theme-button")) return "button";
    if (el.classList.contains("tmb-theme-panel")) return "panel";
    if (el.closest(".tmb-page-help")) return "page help";
    if (el.classList.contains("tmb-theme-tile")) return `tile:${el.closest(".tmb-theme-row")?.dataset["setting"]}`;
    return el.tagName.toLowerCase();
  };
  const scrimState = (): ScrimState => {
    const scrim = document.querySelector(".tmb-theme-scrim");
    const panel = document.querySelector(".tmb-theme-panel");
    let later = scrim?.nextElementSibling ?? null;
    while (later && later !== panel) later = later.nextElementSibling;
    return { present: scrim !== null, takesPointer: scrim?.hasAttribute("data-open") ?? false, underPanel: scrim !== null && later === panel && scrim.parentElement?.classList.contains("tmb-theme-layer") === true };
  };
  const steps: MenuStep[] = [];
  const record = (step: string) =>
    steps.push({
      step,
      open: button().getAttribute("aria-expanded"),
      expanded: Array.from(document.querySelectorAll(".tmb-theme-row[data-expanded]"), (r) => r.dataset["setting"] ?? ""),
      groups: Array.from(document.querySelectorAll('.tmb-theme-face [role="group"]'), (g) => {
        const choices = Array.from(g.querySelectorAll("button"), (b) => `${b.textContent}${b.getAttribute("aria-pressed") === "true" ? "*" : ""}`);
        return `${g.getAttribute("aria-label")}: ${choices.join(", ")}`;
      }),
      focus: describe(document.activeElement),
      colorMode: html.getAttribute("data-color-mode"),
      tabOrder: Array.from(document.querySelectorAll(".tmb-theme-panel button"), (b) => b.getAttribute("aria-label") ?? b.textContent ?? ""),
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
    pointer("pointerleave", document.querySelector(".tmb-theme-panel")!);
  });
  await run("focus Day/Night", () => tile("colorMode").focus());
  await run("arrow up to Font", () => tile("colorMode").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })));
  await run("tap Background", () => {
    pointer("pointerover", tile("background"), "touch");
    tile("background").click();
  });
  await run("point at Font again", () => pointer("pointerover", tile("font")));
  await run("pick Geist", () => row("font").querySelectorAll('[role="group"] button')[1]!.click());
  await run("point at Day/Night", () => pointer("pointerover", tile("colorMode")));
  await run("pick Night", () => row("colorMode").querySelectorAll('[role="group"] button')[1]!.click());
  await run("Escape", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await run("open again", () => button().click());
  await run("focus the page help under the menu", () => helpTrigger().focus());
  await run("outside click", () => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  await run("open for the scrim", () => button().click());
  await run("click the scrim", () => {
    pointer("pointerdown", document.querySelector(".tmb-theme-scrim")!);
    document.querySelector(".tmb-theme-scrim")!.click();
  });
  await run("focus the page help", () => helpTrigger().focus());
  await run("click the page help", () => helpTrigger().click());

  const report: ThemeMenuReport = { settings, steps };
  process.stdout.write(JSON.stringify(report));
}

async function closing(calm: boolean): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const win = globalThis as unknown as { matchMedia(q: string): unknown };
  win.matchMedia = (q: string) => ({ matches: calm && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  // happy-dom's Web Animations break motion's own; without them motion runs each animation on frames.
  delete (globalThis as unknown as { Element: { prototype: { animate?: unknown } } }).Element.prototype.animate;
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ ThemeMenu, THEME_MENU_OPEN_ATTRIBUTE }, { HELP, PageHelp }, { createRoot }, react] = await Promise.all([
    import(path.join(web, "ui", "ThemeMenu.tsx")),
    import(path.join(web, "shared", "index.ts")),
    import("react-dom/client"),
    import("react"),
  ]);
  const { act } = react;
  const { document, KeyboardEvent } = globalThis as unknown as Dom;
  (globalThis as unknown as Dom).IS_REACT_ACT_ENVIRONMENT = true;
  const root = document.createElement("div");
  document.body.appendChild(root);
  await act(async () => createRoot(root).render(react.createElement("div", null, react.createElement(ThemeMenu), react.createElement(PageHelp, { page: "Overview", help: HELP.overview }))));
  const sample = (): ClosingSample => ({
    open: document.querySelector(".tmb-theme-button")!.getAttribute("aria-expanded"),
    rootMarked: document.documentElement.hasAttribute(THEME_MENU_OPEN_ATTRIBUTE),
    helpInert: document.querySelector(".tmb-page-help")!.hasAttribute("inert"),
    gooOpacity: document.querySelector(".tmb-goo")?.style.opacity ?? null,
    tileOpacities: Array.from(document.querySelectorAll(".tmb-theme-tile"), (tile) => tile.style.opacity),
  });
  await act(async () => document.querySelector(".tmb-theme-button")!.click());
  await act(() => settle(1200));
  const opened = sample();
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  const closingSample = sample();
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
  process.stdout.write(JSON.stringify({ opened, closing: closingSample, released, releasedAfterMs } satisfies ClosingReport));
}

(process.argv[2] === "closing" ? closing(false) : process.argv[2] === "closing-calm" ? closing(true) : main()).then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.stack : error));
    process.exit(1);
  },
);
