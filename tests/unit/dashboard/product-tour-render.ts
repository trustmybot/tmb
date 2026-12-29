// Runs a product tour over a page of stand-in controls in a DOM of its own process, as docks-render.ts
// does, and prints as JSON what the tour shows at each moment; then a card's toggletip, and the whole
// app's tour across a filter and a page change.
//
// Usage: bun product-tour-render.ts
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

type Cutout = { left: string; top: string; width: string; height: string };
export type TourMoment = { title: string; text: string; strong: string[]; position: string; buttons: string[]; focus: string | null; modal: string | null; cutout: Cutout; docksOut: string[] };
export type TourReport = {
  moments: Record<string, TourMoment | null>;
  focusAfter: Record<string, string | null>;
  docksOutAfterEscape: string[];
  scrolledTo: string[];
  tabbed: (string | null)[];
  focusAfterFocusElsewhere: string | null;
  page: { onIssues: boolean; afterFilter: boolean; afterPageChange: boolean };
  termOpen: { onClick: boolean; afterPressElsewhere: boolean };
  wordOpen: Record<"atFirst" | "onHover" | "afterHover" | "onFocus" | "afterEscape" | "onTap" | "afterTapElsewhere", boolean>;
};

type El = {
  hidden: boolean;
  id: string;
  textContent: string | null;
  style: Cutout & { display: string };
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  getBoundingClientRect(): unknown;
  scrollIntoView(): void;
  appendChild(child: El): void;
  remove(): void;
  dispatchEvent(event: unknown): void;
  click(): void;
  focus(): void;
};
type Dom = {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
  document: El & { body: El; activeElement: El | null; createElement(tag: string): El };
  Element: { prototype: El };
  PointerEvent: new (type: string, init: object) => unknown;
  KeyboardEvent: new (type: string, init: object) => unknown;
  location: { hash: string };
  fetch: unknown;
};

const STEPS = [
  { target: "absent", title: "Absent", text: "Never shown." },
  { target: "sections", title: "Sections", text: "The sections dock." },
  { target: "middle", title: "Middle", text: "Press [Save] to keep it." },
  { target: "unseen", title: "Unseen", text: "On the page, not shown." },
  { target: "pages", title: "Pages", text: "The page dock." },
  { target: "last", title: "Last", text: "The end." },
];
const FRAME_MS = 60;
/** Past the wait before a hover opens a word's help and the one before it closes. */
const HOVER_SETTLED_MS = 300;

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/issues", width: 1512, height: 860 });
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ App }, { HelpToggletip, PageHelp }, { HidingDock }, { DOCKS }, { createRoot }, { act, createElement }] = await Promise.all([
    import(path.join(web, "App.tsx")),
    import(path.join(web, "shared", "index.ts")),
    import(path.join(web, "ui", "index.ts")),
    import(path.join(web, "theme", "index.ts")),
    import("react-dom/client"),
    import("react"),
  ]);
  const dom = globalThis as unknown as Dom;
  const { document } = dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  DOCKS.set("hide");
  const scrolledTo: string[] = [];
  dom.Element.prototype.scrollIntoView = function (this: El) {
    scrolledTo.push(this.getAttribute("data-tour") ?? "");
  };
  const mount = async (element: unknown) => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const reactRoot = createRoot(root as never);
    await act(async () => reactRoot.render(element as never));
    return { root, unmount: () => act(async () => reactRoot.unmount()) };
  };
  const settle = () => act(async () => Bun.sleep(FRAME_MS));

  const control = (target: string, top: number) => {
    const el = document.createElement("div");
    el.setAttribute("data-tour", target);
    document.body.appendChild(el);
    place(el, 300, top, 200, 40);
    return el;
  };
  const place = (el: El, left: number, top: number, width: number, height: number) => {
    el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height });
  };
  const { root } = await mount(createElement("div", null, createElement(PageHelp, { steps: STEPS })));
  const dock = (edge: string, target: string) => createElement(HidingDock, { key: edge, edge, label: target, className: target, children: createElement("nav", { "data-tour": target }) });
  const docks = await mount(createElement("div", null, dock("left", "sections"), dock("bottom", "pages")));
  place(document.querySelector('[data-tour="sections"]')!, 10, 200, 100, 400);
  place(document.querySelector('[data-tour="pages"]')!, 400, 900, 700, 80);
  const middle = control("middle", 100);
  control("unseen", 100).style.display = "none";
  const last = control("last", 2000);

  const trigger = root.querySelector("button")!;
  const dialog = () => document.querySelector('[role="dialog"].tmb-tour-popover');
  const buttons = () => Array.from(dialog()?.querySelectorAll("button") ?? []);
  const button = (name: string) => buttons().find((b) => b.textContent === name)!;
  const focused = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? null;
  const docksOut = () => ["left", "bottom"].filter((edge) => document.querySelector(`[data-dock-edge="${edge}"]`)?.getAttribute("data-dock-away") === null);
  const moments: TourReport["moments"] = {};
  const focusAfter: TourReport["focusAfter"] = {};
  const record = (name: string) => {
    const box = dialog();
    focusAfter[name] = focused();
    if (!box) return (moments[name] = null);
    const { left, top, width, height } = document.querySelector(".tmb-tour-cutout")!.style;
    return (moments[name] = {
      title: box.querySelector("h2")!.textContent!,
      text: box.querySelector("p")!.textContent!,
      strong: Array.from(box.querySelectorAll("p strong"), (el) => el.textContent!),
      position: box.querySelector("[data-tour-position]")!.textContent!,
      buttons: buttons().map((b) => b.textContent!),
      focus: focused(),
      modal: box.getAttribute("aria-modal"),
      cutout: { left, top, width, height },
      docksOut: docksOut(),
    });
  };
  const run = async (name: string, action: () => void) => {
    await act(async () => action());
    await settle();
    record(name);
  };
  const press = (key: string, more: object = {}) => document.dispatchEvent(new dom.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }));
  const start = () => trigger.click();

  record("before");
  if (docksOut().length === 0) record("before the docks");
  await run("started", start);
  await run("next", () => button("Next").click());
  await run("right arrow", () => press("ArrowRight"));
  await run("last", () => press("ArrowRight"));
  await run("right arrow at the last step", () => press("ArrowRight"));
  await run("left arrow", () => press("ArrowLeft"));
  await run("last again", () => press("ArrowRight"));
  await run("done", () => button("Done").click());

  await run("started again", start);
  await run("left arrow at the first step", () => press("ArrowLeft"));
  await run("press inside", () => {
    dialog()!.click();
    document.querySelector(".tmb-tour-cutout")!.click();
  });
  const tabbed: (string | null)[] = [];
  for (const back of [false, false, false, false, true]) {
    await act(async () => press("Tab", { shiftKey: back }));
    tabbed.push(focused());
  }
  await act(async () => (last.setAttribute("tabindex", "0"), last.focus()));
  const focusAfterFocusElsewhere = focused();
  await run("Escape", () => press("Escape"));
  const docksOutAfterEscape = docksOut();
  await run("started for Close", start);
  await run("Close", () => button("Close").click());
  await run("started for the dimmed area", start);
  await run("the dimmed area", () => document.querySelector(".tmb-tour")!.click());

  await run("started to follow", start);
  await run("at the middle", () => press("ArrowRight"));
  await run("moved", () => place(middle, 300, 300, 200, 40));
  await run("control gone", () => middle.remove());
  await run("ended", () => press("Escape"));
  const scrolled = [...new Set(scrolledTo)];
  last.remove();
  await docks.unmount();
  await run("nothing to show", start);
  await run("ended again", () => press("Escape"));

  const term = await mount(createElement(HelpToggletip, { term: "Symbols", text: "What it counts." }));
  const termTrigger = term.root.querySelector("[aria-controls]")!;
  const isTermOpen = () => termTrigger.getAttribute("aria-expanded") === "true";
  await act(async () => termTrigger.click());
  const onClick = isTermOpen();
  await act(async () => trigger.dispatchEvent(new dom.PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" })));
  const termOpen = { onClick, afterPressElsewhere: isTermOpen() };

  const word = await mount(createElement(HelpToggletip, { term: "Area", text: "A part of the project." }, "Area"));
  const wordTrigger = word.root.querySelector("[aria-describedby]")!;
  const isWordOpen = () => word.root.querySelector('[role="tooltip"]')!.getAttribute("class")!.split(" ").includes("visible");
  const pointer = async (at: El, type: string, pointerType: string) => {
    await act(async () => at.dispatchEvent(new dom.PointerEvent(type, { bubbles: true, pointerType })));
    await act(async () => Bun.sleep(HOVER_SETTLED_MS));
  };
  const atFirst = isWordOpen();
  await pointer(wordTrigger, "pointerover", "mouse");
  const onHover = isWordOpen();
  await pointer(wordTrigger, "pointerout", "mouse");
  const afterHover = isWordOpen();
  await act(async () => wordTrigger.focus());
  const onFocus = isWordOpen();
  await act(async () => wordTrigger.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  const afterEscape = isWordOpen();
  await act(async () => wordTrigger.click());
  const onTap = isWordOpen();
  await pointer(trigger, "pointerdown", "touch");
  const wordOpen = { atFirst, onHover, afterHover, onFocus, afterEscape, onTap, afterTapElsewhere: isWordOpen() };

  dom.fetch = () => new Promise(() => {});
  const app = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(App)));
  const goTo = async (hash: string) => {
    await act(async () => {
      dom.location.hash = hash;
      await Bun.sleep(20);
    });
    return dialog() !== null;
  };
  await act(async () => app.root.querySelector(".tmb-page-help button")!.click());
  const onIssues = dialog() !== null;
  const page = { onIssues, afterFilter: await goTo("#/issues?state=closed"), afterPageChange: await goTo("#/tasks") };

  const report: TourReport = { moments, focusAfter, docksOutAfterEscape, scrolledTo: scrolled, tabbed, focusAfterFocusElsewhere, page, termOpen, wordOpen };
  await printReport(report);
  process.exit(0);
}

main().catch((error: unknown) => {
  process.stderr.write(String(error instanceof Error ? error.stack : error));
  process.exit(1);
});
