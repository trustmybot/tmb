// Renders the shared drawer in a DOM of its own process, as live-control-render.ts does, under a button that
// opens it, and prints what a user would meet as JSON: the drawer opened by a press, where Tab goes at its
// ends, and what Escape, an Escape a control inside already took, the close button and a press on the backdrop
// leave; then a drawer that was open from the start, as from its address. With calm, the DOM prefers reduced motion.
// With animated, the animations run in real time, and it prints a LeavingReport instead: the drawer straight after
// Escape, and once it is gone.
//
// Usage: bun drawer-render.ts [calm] [animated]
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type DrawerState = { open: boolean; role: string | null; modal: string | null; name: string | null; width: string | null; motion: string | null; backdrop: boolean; focus: string };
export type DrawerReport = {
  closed: DrawerState;
  opened: DrawerState;
  closeName: string | null;
  tabFromLast: string;
  shiftTabFromFirst: string;
  tabInside: boolean;
  afterHandledEscape: DrawerState;
  afterEscape: DrawerState;
  afterCloseButton: DrawerState;
  afterBackdrop: DrawerState;
  fromAddress: DrawerState;
  fromAddressClosed: DrawerState;
};

export type LeavingReport = { exit: unknown; atOnce: DrawerState & { inert: boolean }; gone: DrawerState; msToGo: number };

type El = {
  id: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  contains(other: El | null): boolean;
  appendChild(child: El): void;
  dispatchEvent(event: Event): boolean;
  click(): void;
  focus(): void;
  blur(): void;
};
type Dom = {
  KeyboardEvent: new (type: string, init: { key: string; bubbles: boolean; cancelable: boolean; shiftKey?: boolean }) => Event & { preventDefault(): void };
  IS_REACT_ACT_ENVIRONMENT?: boolean;
  matchMedia: unknown;
  document: { body: El; activeElement: El | null; createElement(tag: string): El; getElementById(id: string): El | null };
};

const OPENER = "opener";

async function main(): Promise<void> {
  const calm = process.argv.includes("calm");
  const animated = process.argv.includes("animated");
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const dom = globalThis as unknown as Dom;
  dom.matchMedia = (q: string) => ({ matches: calm && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  // Without the DOM's own animations motion runs them frame by frame: happy-dom's are timers that reject, unhandled, when one is cut short.
  if (animated) delete (dom as unknown as { Element: { prototype: { animate?: unknown } } }).Element.prototype.animate;
  const [{ Drawer, drawerSlide }, { MotionGlobalConfig }, { createRoot }, react] = await Promise.all([
    import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "Drawer.tsx")),
    import("motion/react"),
    import("react-dom/client"),
    import("react"),
  ]);
  MotionGlobalConfig.skipAnimations = !animated;
  const { act, createElement, useState } = react;
  dom.IS_REACT_ACT_ENVIRONMENT = true;

  function Harness({ startOpen, byId }: { startOpen: boolean; byId: boolean }) {
    const [open, setOpen] = useState(startOpen);
    return createElement(
      "div",
      null,
      createElement("button", { id: OPENER, onClick: () => setOpen(true) }, "Open"),
      createElement(
          Drawer,
          { open, label: "Manage", onClose: () => setOpen(false), returnFocus: byId ? () => dom.document.getElementById(OPENER) : undefined },
          createElement("button", { id: "inner-first" }, "First"),
          createElement("input", { id: "inner-field", onKeyDown: (e: { key: string; preventDefault(): void }) => e.key === "Escape" && e.preventDefault() }),
          createElement("button", { id: "inner-last" }, "Last"),
        ),
    );
  }
  const mount = async (props: { startOpen: boolean; byId: boolean }) => {
    const root = dom.document.createElement("div");
    dom.document.body.appendChild(root);
    const made = createRoot(root);
    await act(async () => made.render(createElement(Harness, props)));
    return made;
  };
  const dialog = () => dom.document.body.querySelector('[role="dialog"]');
  const focus = (): string => {
    const at = dom.document.activeElement;
    const box = dialog();
    if (at === null || at === dom.document.body) return "body";
    if (at === box) return "dialog";
    if (at.id !== "") return at.id;
    return box?.contains(at) ? (at.getAttribute("aria-label") ?? "inside") : "outside";
  };
  const state = (): DrawerState => {
    const box = dialog();
    return {
      open: box !== null,
      role: box?.getAttribute("role") ?? null,
      modal: box?.getAttribute("aria-modal") ?? null,
      name: box === null ? null : (dom.document.getElementById(box.getAttribute("aria-labelledby") ?? "")?.textContent ?? null),
      width: /--tmb-drawer-width:\s*([^;]+)/.exec(box?.getAttribute("style") ?? "")?.[1] ?? null,
      motion: box?.getAttribute("data-drawer-motion") ?? null,
      backdrop: dom.document.body.querySelector("[data-drawer-backdrop]") !== null,
      focus: focus(),
    };
  };
  const key = (on: El, name: string, shiftKey = false) => act(async () => on.dispatchEvent(new dom.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, shiftKey })));
  const opener = () => dom.document.getElementById(OPENER)!;
  const open = async () => {
    opener().focus();
    await act(async () => opener().click());
  };

  const first = await mount({ startOpen: false, byId: false });
  const closed = state();
  await open();
  if (animated) {
    await key(dialog()!, "Escape");
    const atOnce = { ...state(), inert: dom.document.body.querySelector("[data-drawer][inert]") !== null };
    const left = Date.now();
    while (dialog() !== null && Date.now() - left < 10_000) await act(async () => new Promise((done) => setTimeout(done, 10)));
    const leaving: LeavingReport = { exit: drawerSlide(calm).exit ?? null, atOnce, gone: state(), msToGo: Date.now() - left };
    await printReport(leaving);
    process.exit(0);
  }
  const opened = state();
  const close = dialog()!.querySelector("button[aria-label]")!;
  const closeName = close.getAttribute("aria-label");
  const last = dom.document.getElementById("inner-last")!;
  last.focus();
  await key(last, "Tab");
  const tabFromLast = focus();
  await key(close, "Tab", true);
  const shiftTabFromFirst = focus();
  const field = dom.document.getElementById("inner-field")!;
  field.focus();
  await key(field, "Tab");
  const tabInside = focus() === "inner-field";
  await key(field, "Escape");
  const afterHandledEscape = state();
  await key(last, "Escape");
  const afterEscape = state();
  await open();
  await act(async () => dialog()!.querySelector("button[aria-label]")!.click());
  const afterCloseButton = state();
  await open();
  await act(async () => dom.document.body.querySelector("[data-drawer-backdrop]")!.click());
  const afterBackdrop = state();
  await act(async () => first.unmount());

  await mount({ startOpen: true, byId: true });
  const fromAddress = state();
  await key(dialog()!, "Escape");
  const report: DrawerReport = { closed, opened, closeName, tabFromLast, shiftTabFromFirst, tabInside, afterHandledEscape, afterEscape, afterCloseButton, afterBackdrop, fromAddress, fromAddressClosed: state() };
  await printReport(report);
  process.exit(0);
}

void main();
