// Drives the dashboard's expanding search box in a DOM of its own process, as theme-menu-render.ts
// does, and prints what a user would see after each step as JSON.
//
// Usage: bun skin-motion-render.ts [calm | spotlight | lit]
// With calm, the DOM prefers reduced motion, and it prints what the counting numbers, the running
// badge, the clock, the running times and how often each rendered, and the spotlight show then. With spotlight, it prints the tone and row the
// spotlight takes for each point in a page of cards and rows. With lit, it prints the spotlight's state after a mouse
// enters a card's row, after it leaves the card, after it comes back, and after reduced motion turns on.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type SearchStep = {
  step: string;
  open: boolean;
  button: string | null;
  field: string | null;
  value: string | null;
  focus: string;
};
export type CalmReport = { count: string | null; countLater: string | null; shimmer: boolean; badgeText: string; slidingClock: boolean; clock: string | null; spotLitAfterMove: boolean; slidingElapsed: boolean; elapsed: string | null; elapsedLater: string | null; steadyElapsed: string | null; renders: { turning: number; steady: number } };
export type SkinMotionReport = { steps: SearchStep[] };
export type SpotReport = Record<string, { tone: string; row: string | null } | null>;
export type LitStep = { hidden: boolean; lit: boolean; tone: string | null; clip: string | null };
export type LitReport = { before: LitStep; over: LitStep; left: LitStep; relit: LitStep; calmed: LitStep };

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
    card.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
  });
  const report: CalmReport = {
    count: first,
    countLater: count(),
    shimmer: document.querySelector(".tmb-shimmer") !== null,
    badgeText: document.querySelector("[data-status-tone]")?.textContent ?? "",
    slidingClock: document.querySelector("[data-clock]") !== null,
    clock: document.querySelector("time [aria-hidden]")?.textContent ?? null,
    spotLitAfterMove: document.querySelector(".tmb-spot")?.hidden === false,
    slidingElapsed: document.querySelector("[data-run-time] [data-sliding]") !== null,
    elapsed: elapsedFirst,
    elapsedLater: elapsed(),
    steadyElapsed: document.querySelector("[data-steady-time] [aria-hidden]")?.textContent ?? null,
    renders,
  };
  process.stdout.write(JSON.stringify(report));
  process.exit(0);
}

async function spotlight(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  type Node = { id: string };
  const document = (globalThis as unknown as { document: { body: { innerHTML: string }; getElementById(id: string): Node | null } }).document;
  const { spotTarget } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "ui", "Spotlight.tsx"));
  document.body.innerHTML = `
  <div id="card" data-spot-host>
    <div id="plain" data-spot-row><span id="a">a</span></div>
    <div id="running" data-spot-row><span data-status-tone="run">running</span><span id="b">b</span></div>
    <div id="failed" data-spot-row data-spot-tone="bad"><span data-status-tone="ok">done</span><span id="c">c</span></div>
    <div id="inner" data-spot-host><span id="d">d</span></div>
  </div>
  <div id="toned" data-spot-host data-spot-tone="warn"><span id="e">e</span></div>`;
  const at = (host: string, target: string) => {
    const found = spotTarget(document.getElementById(host)!, document.getElementById(target)!) as { tone: string; row: Node | null } | null;
    return found && { tone: found.tone, row: found.row?.id ?? null };
  };
  const report: SpotReport = { "card a": at("card", "a"), "card b": at("card", "b"), "card c": at("card", "c"), "card d": at("card", "d"), "toned e": at("toned", "e") };
  process.stdout.write(JSON.stringify(report));
  process.exit(0);
}

async function lit(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  let reduce = false;
  const changes = new Set<() => void>();
  (globalThis as unknown as { matchMedia(q: string): unknown }).matchMedia = (q: string) => ({
    get matches() {
      return q.includes("reduce") && reduce;
    },
    media: q,
    addEventListener: (_: string, f: () => void) => changes.add(f),
    removeEventListener: (_: string, f: () => void) => changes.delete(f),
  });
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ Box, BoxRow }, { createRoot }, react] = await Promise.all([import(path.join(web, "ui", "Box.tsx")), import("react-dom/client"), import("react")]);
  const { act, createElement } = react;
  type Spot = El & { hidden: boolean; hasAttribute(name: string): boolean; firstElementChild: (El & { className: string; style: { clipPath: string } }) | null };
  const dom = globalThis as unknown as Dom & { IS_REACT_ACT_ENVIRONMENT: boolean; document: { querySelector(s: string): El | null } };
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  await act(async () => createRoot(root).render(createElement(Box, { tone: "run" }, createElement(BoxRow, null, createElement("span", { id: "cell" }, "cell")))));
  const spot = () => dom.document.querySelector(".tmb-spot") as Spot;
  const step = (): LitStep => {
    const clip = spot().firstElementChild;
    return { hidden: spot().hidden, lit: spot().hasAttribute("data-lit"), tone: clip?.className.match(/tmb-tone-(\w+)/)?.[1] ?? null, clip: clip?.style.clipPath ?? null };
  };
  const before = step();
  await act(async () => {
    dom.document.querySelector("#cell")!.dispatchEvent(new dom.PointerEvent("pointermove", { bubbles: true }));
  });
  const over = step();
  await act(async () => {
    dom.document.querySelector(".tmb-card")!.dispatchEvent(new dom.PointerEvent("pointerleave", { bubbles: false }));
  });
  const left = step();
  await act(async () => {
    dom.document.querySelector("#cell")!.dispatchEvent(new dom.PointerEvent("pointermove", { bubbles: true }));
  });
  const relit = step();
  await act(async () => {
    reduce = true;
    for (const change of changes) change();
  });
  const report: LitReport = { before, over, left, relit, calmed: step() };
  process.stdout.write(JSON.stringify(report));
  process.exit(0);
}

async function main(): Promise<void> {
  if (process.argv[2] === "calm") return calm();
  if (process.argv[2] === "lit") return lit();
  if (process.argv[2] === "spotlight") return spotlight();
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

  process.stdout.write(JSON.stringify({ steps } satisfies SkinMotionReport));
  process.exit(0);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
  process.exit(1);
});
