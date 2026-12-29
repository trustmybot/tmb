// Drives the page dock and the side dock in a DOM of its own process, as theme-menu-render.ts does,
// with the window and both docks' places stubbed, and prints as JSON which docks are away after each step.
//
// Usage: bun docks-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type DocksStep = { step: string; pageAway: boolean; sideAway: boolean; handles: { name: string | null; expanded: string | null }[]; links: number; focus: string };
export type DocksReport = { steps: DocksStep[] };

type Rect = { left: number; top: number; width: number; height: number };
type El = {
  textContent: string | null;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  dispatchEvent(event: unknown): boolean;
  matches(selector: string): boolean;
  focus(): void;
  blur(): void;
  click(): void;
  getBoundingClientRect(): Rect;
};
type Dom = {
  document: El & { body: El; documentElement: El; activeElement: El | null; createElement(tag: string): El };
  matchMedia(query: string): unknown;
  Element: { prototype: El };
  PointerEvent: new (type: string, init: { bubbles?: boolean; clientX?: number; clientY?: number }) => unknown;
  KeyboardEvent: new (type: string, init: { bubbles: boolean; key: string; metaKey?: boolean }) => unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

const WIDTH = 1440;
const HEIGHT = 800;
const PAGE_DOCK: Rect = { left: 400, top: 710, width: 640, height: 76 };
const SIDE_DOCK: Rect = { left: 14, top: 160, width: 88, height: 480 };

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/insights", width: WIDTH, height: HEIGHT });
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ PageNav, SideNav, DOCK_EDGE_STRIP_PX, DOCK_LEAVE_DELAY_MS }, { DOCKS }, { TABS }, { createRoot }, react] = await Promise.all([
    import(path.join(web, "ui", "index.ts")),
    import(path.join(web, "theme", "index.ts")),
    import(path.join(web, "App.tsx")),
    import("react-dom/client"),
    import("react"),
  ]);
  const { act, createElement, Fragment } = react;
  const dom = globalThis as unknown as Dom;
  const { document, PointerEvent, KeyboardEvent } = dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;

  let narrow = false;
  const mediaListeners = new Set<() => void>();
  dom.matchMedia = (media: string) => ({
    get matches() {
      return narrow && media.includes("max-width: 860px");
    },
    media,
    addEventListener: (_: string, listener: () => void) => mediaListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => mediaListeners.delete(listener),
  });
  let byKeyboard = true;
  const matches = dom.Element.prototype.matches;
  dom.Element.prototype.matches = function (this: El, selector: string) {
    return selector === ":focus-visible" ? byKeyboard && document.activeElement === this : matches.call(this, selector);
  };

  const root = document.createElement("div");
  const outside = document.createElement("button");
  document.body.appendChild(root);
  document.body.appendChild(outside);
  await act(async () =>
    createRoot(root).render(
      createElement(Fragment, null, createElement(SideNav, { label: "Parts", tabs: TABS, active: "trajectory", hrefOf: (key: string) => `#/${key}` }), createElement(PageNav, { tabs: TABS, active: "insights" })),
    ),
  );

  const place = () => {
    for (const [selector, rect] of [[".tmb-nav", PAGE_DOCK], [".tmb-side-nav", SIDE_DOCK]] as const) {
      const box = document.querySelector(selector);
      const dock = box?.querySelector("nav");
      if (!box || !dock) continue;
      box.getBoundingClientRect = () => ({ left: 0, top: 0, width: WIDTH, height: HEIGHT });
      for (const [name, value] of [["offsetLeft", rect.left], ["offsetTop", rect.top], ["offsetWidth", rect.width], ["offsetHeight", rect.height]] as const) {
        Object.defineProperty(dock, name, { configurable: true, value });
      }
    }
  };
  place();

  const steps: DocksStep[] = [];
  const record = (step: string) =>
    steps.push({
      step,
      pageAway: document.querySelector(".tmb-nav")!.hasAttribute("data-dock-away"),
      sideAway: document.querySelector(".tmb-side-nav")?.hasAttribute("data-dock-away") ?? false,
      handles: Array.from(document.querySelectorAll(".tmb-dock-handle"), (h) => ({ name: h.getAttribute("aria-label"), expanded: h.getAttribute("aria-expanded") })),
      links: document.querySelectorAll("nav a[href]").length,
      focus: document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? "",
    });
  const run = async (step: string, action: () => void, afterMs = 0) => {
    await act(async () => {
      action();
      await new Promise((resolve) => setTimeout(resolve, afterMs));
    });
    record(step);
  };
  const point = (clientX: number, clientY: number) => () => document.body.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX, clientY }));
  const away = point(WIDTH / 2, HEIGHT / 2);
  const settled = DOCK_LEAVE_DELAY_MS + 150;
  const handle = (box: string) => document.querySelector(`${box} .tmb-dock-handle`)!;
  const tiles = (box: string) => document.querySelectorAll(`${box} nav a`);

  record("by default");
  await run("at rest", () => DOCKS.set("hide"));
  await run("content where the side dock hides", point(SIDE_DOCK.left + SIDE_DOCK.width / 2, HEIGHT / 2), settled);
  await run("content where the page dock hides", point(WIDTH / 2, PAGE_DOCK.top + PAGE_DOCK.height / 2), settled);
  await run("just right of the left strip", point(DOCK_EDGE_STRIP_PX, HEIGHT / 2), settled);
  await run("just above the bottom strip", point(WIDTH / 2, HEIGHT - DOCK_EDGE_STRIP_PX - 1), settled);
  await run("outside the window", point(-1, HEIGHT / 2));
  await run("bottom strip", point(WIDTH / 2, HEIGHT - DOCK_EDGE_STRIP_PX));
  await run("from the strip onto the page dock", point(WIDTH / 2, PAGE_DOCK.top + 1), settled);
  await run("pointer just left", away);
  await run("back before the delay ends", point(WIDTH / 2, HEIGHT - 1), settled);
  await run("pointer long gone", away, settled);
  await run("bottom edge beside the dock", point(PAGE_DOCK.left - 100, HEIGHT - 1));
  await run("page dock gone again", away, settled);
  await run("left strip", point(DOCK_EDGE_STRIP_PX - 1, HEIGHT / 2));
  await run("from the strip onto the side dock", point(SIDE_DOCK.left + SIDE_DOCK.width - 1, HEIGHT / 2), settled);
  await run("pointer leaves the window", () => document.documentElement.dispatchEvent(new PointerEvent("pointerleave", {})), settled);
  await run("left edge above the dock", point(0, 20));
  await run("side dock gone again", away, settled);
  await run("keyboard on the side handle", () => handle(".tmb-side-nav").focus(), settled);
  await run("press the side handle", () => handle(".tmb-side-nav").click());
  await run("keyboard on a page tile", () => tiles(".tmb-nav")[3]!.focus(), settled);
  await run("keyboard leaves", () => outside.focus(), settled);
  byKeyboard = false;
  await run("click a page tile", () => {
    point(WIDTH / 2, HEIGHT - 1)();
    tiles(".tmb-nav")[2]!.focus();
  });
  await run("pointer leaves the clicked tile", away, settled);
  await run("a shortcut with the clicked tile focused", () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Meta", metaKey: true })));
  await run("a key with the clicked tile focused", () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })), settled);
  await run("focus dropped", () => document.activeElement!.blur(), settled);
  await run("always shown", () => DOCKS.set("shown"));
  await run("always shown, pointer away", away, settled);
  await run("hide again", () => DOCKS.set("hide"));
  await run("narrow", () => {
    narrow = true;
    for (const listener of [...mediaListeners]) listener();
  });
  await printReport({ steps } satisfies DocksReport);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.stack : error));
    process.exit(1);
  },
);
