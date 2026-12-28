// Reads and drives a filter bar's paired filters in a rendered page: the buttons two filters share, and the
// popover each opens with one wheel picker per filter. The render scripts of the list pages share it.
import path from "node:path";

export type PairEl = {
  textContent: string | null;
  innerHTML: string;
  getAttribute(name: string): string | null;
  querySelector(selector: string): PairEl | null;
  querySelectorAll(selector: string): ArrayLike<PairEl>;
  dispatchEvent(event: Event): boolean;
  click(): void;
};

export type WheelView = { label: string; items: string[]; /** Each item's tooltip, null where it has none. */ titles: Array<string | null>; /** Each item's mark as drawn, "" for a slot kept empty and null for no slot. */ marks: Array<string | null>; selected: string[]; tabIndex: string | null; focused: boolean };

export type PairView = {
  /** The button's words: both filters' names, then what is chosen. */
  trigger: string;
  /** The button's accessible name and tooltip where it is icons alone, null where its words name it. */
  name: string | null;
  tooltip: string | null;
  /** The button's icons as drawn, "" where it has its words. */
  icons: string;
  /** The values an icon button shows, each with its mark. */
  shown: Array<{ text: string; mark: string | null }>;
  /** The keys the product tour finds the pair by. */
  tours: Array<string | null>;
  popover: string | null;
  /** How far the popover's left edge stands from its button's, as the pair's style says it. */
  left: string | null;
  expanded: string | null;
  /** The open popover's name, null while it is shut. */
  dialog: string | null;
  wheels: WheelView[];
  /** What the open popover says is chosen, in words. */
  chosen: string | null;
  chosenMarked: boolean;
  buttons: string[];
};

/** A layout the DOM under test has none of: where the pair's button stands, and how wide its popover and the window are. */
export type PairLayout = { buttonLeft: number; buttonWidth: number; popoverWidth: number; windowWidth: number };

/** One step on the pair named as its two keys, "type+label". `layout` gives the page a layout and tells it the window was resized; `press` sends a key to the wheel named; `rest` waits until the wheels have rested for the settle time. */
export type PairStep = { pair: string } & ({ open: true } | { turn: string; to: string } | { press: string; on: string } | { rest: true } | { layout: PairLayout } | { close: "outside" | "trigger" });

const all = (el: PairEl, selector: string) => Array.from(el.querySelectorAll(selector));
const pairOf = (root: PairEl, pair: string) => root.querySelector(`[data-filter-pair="${pair}"]`);
/** An option's name, without its mark, which may hold an avatar's letters. */
const optionName = (option: PairEl) => (option.querySelector("[data-filter-mark]") ? option.querySelector(".truncate")! : option).textContent ?? "";
const markIn = (el: PairEl) => el.querySelector("[data-filter-mark]")?.innerHTML ?? null;
/** The values on an icon button in order, each beside the mark that stands before it. */
function shownOn(trigger: PairEl): PairView["shown"] {
  const shown: PairView["shown"] = [];
  let mark: string | null = null;
  for (const part of all(trigger, "[data-filter-mark], .truncate")) {
    if (part.getAttribute("data-filter-mark") !== null) mark = part.innerHTML;
    else {
      shown.push({ text: part.textContent ?? "", mark });
      mark = null;
    }
  }
  return shown;
}
const wheelOf = (el: PairEl, label: string) => el.querySelector(`[role=listbox][aria-label="${label}"]`);

export const pairViews = (root: PairEl, activeElement: () => unknown): Record<string, PairView> =>
  Object.fromEntries(
    all(root, "[data-filter-pair]").map((el) => {
      const trigger = el.querySelector("button")!;
      const dialog = el.querySelector("[role=dialog]");
      return [
        el.getAttribute("data-filter-pair")!,
        {
          trigger: trigger.textContent ?? "",
          name: trigger.getAttribute("aria-label"),
          tooltip: trigger.getAttribute("title"),
          icons: trigger.querySelector("[data-trigger-icons]")?.innerHTML ?? "",
          shown: shownOn(trigger),
          tours: [el, trigger].map((part) => part.getAttribute("data-tour")),
          popover: trigger.getAttribute("aria-haspopup"),
          left: /--tmb-filter-pair-left:\s*([^;]+)/.exec(el.getAttribute("style") ?? "")?.[1] ?? null,
          expanded: trigger.getAttribute("aria-expanded"),
          dialog: dialog?.getAttribute("aria-label") ?? null,
          wheels: all(el, "[role=listbox]").map((wheel) => ({
            label: wheel.getAttribute("aria-label") ?? "",
            items: all(wheel, "[role=option]").map(optionName),
            marks: all(wheel, "[role=option]").map(markIn),
            titles: all(wheel, "[role=option]").map((o) => o.getAttribute("title")),
            selected: all(wheel, "[role=option][aria-selected=true]").map(optionName),
            tabIndex: wheel.getAttribute("tabindex"),
            focused: activeElement() === wheel,
          })),
          chosen: el.querySelector("[data-filter-pair-chosen]")?.textContent ?? null,
          chosenMarked: el.querySelector("[data-filter-pair-chosen] svg") !== null,
          buttons: dialog ? all(dialog, "button").map((b) => b.textContent ?? "") : [],
        },
      ];
    }),
  );

const found = <T>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined) throw new Error(`nothing there: ${what}`);
  return value;
};

// A non-literal path keeps the dashboard's components, which its own tsconfig checks, out of the root typecheck.
const WHEEL_PICKERS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "ui", "MonthYearWheelPicker.tsx");
const REST_MARGIN_MS = 80;

async function wheelsRest(): Promise<void> {
  const { SETTLE_MS } = (await import(WHEEL_PICKERS)) as { SETTLE_MS: number };
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS + REST_MARGIN_MS));
}

/**
 * `settle`, with the wheels' settle time counted only from its end: a process the machine holds up takes longer than
 * that to see the page settle, and the wheels would rest during the step that turned them.
 */
export async function settleBeforeWheelsRest(settle: () => Promise<void>): Promise<() => Promise<void>> {
  const { SETTLE_MS } = (await import(WHEEL_PICKERS)) as { SETTLE_MS: number };
  const { setTimeout: start, clearTimeout: stop } = globalThis;
  const held = new Map<unknown, () => void>();
  const started = new Map<unknown, ReturnType<typeof start>>();
  const hold = (run: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    if (delay !== SETTLE_MS) return start(run, delay, ...args);
    const timer = {};
    held.set(timer, () => run(...args));
    return timer;
  };
  const clear = (timer: ReturnType<typeof start>) => {
    held.delete(timer);
    stop(started.get(timer) ?? timer);
  };
  Object.assign(globalThis, { setTimeout: hold, clearTimeout: clear });
  return async () => {
    await settle();
    for (const [timer, run] of held) started.set(timer, start(run, SETTLE_MS));
    held.clear();
  };
}

function layOut(trigger: PairEl, { buttonLeft, buttonWidth, popoverWidth, windowWidth }: PairLayout): void {
  const view = globalThis as unknown as { HTMLElement: { prototype: object }; dispatchEvent(event: Event): boolean };
  Object.assign(trigger, { getBoundingClientRect: () => ({ left: buttonLeft, width: buttonWidth, right: buttonLeft + buttonWidth, top: 0, bottom: 0, height: 0 }) });
  Object.defineProperty(view.HTMLElement.prototype, "offsetWidth", { configurable: true, get(this: PairEl) { return this.getAttribute("role") === "dialog" ? popoverWidth : 0; } });
  Object.defineProperty(view, "innerWidth", { configurable: true, value: windowWidth });
  view.dispatchEvent(new Event("resize"));
}

export async function takePairStep(root: PairEl, body: PairEl, step: PairStep): Promise<void> {
  const el = found(pairOf(root, step.pair), `the pair ${step.pair}`);
  const trigger = el.querySelector("button")!;
  if ("open" in step) trigger.click();
  else if ("turn" in step) found(all(found(wheelOf(el, step.turn), `the ${step.turn} wheel picker`), "[role=option]").find((o) => optionName(o) === step.to), `${step.turn}: ${step.to}`).click();
  else if ("press" in step) found(wheelOf(el, step.on), `the ${step.on} wheel picker`).dispatchEvent(Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), { key: step.press }));
  else if ("rest" in step) await wheelsRest();
  else if ("layout" in step) layOut(trigger, step.layout);
  else if (step.close === "trigger") trigger.click();
  else body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
}

/** Chooses `item` in the wheel picker of the paired filter `key` and closes the popover by its own button, which applies the choice; false when no pair holds the filter. */
export async function pickInPair(root: PairEl, key: string, item: string, settle: () => Promise<unknown>): Promise<boolean> {
  const el = all(root, "[data-filter-pair]").find((pair) => pair.getAttribute("data-filter-pair")!.split("+").includes(key));
  if (!el) return false;
  const at = el.getAttribute("data-filter-pair")!.split("+").indexOf(key);
  el.querySelector("button")!.click();
  await settle();
  found(all(found(all(el, "[role=listbox]")[at], `the wheel picker of ${key}`), "[role=option]").find((o) => optionName(o) === item), `${key}: ${item}`).click();
  await settle();
  el.querySelector("button")!.click();
  await settle();
  return true;
}
