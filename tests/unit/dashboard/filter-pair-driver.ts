// Reads and drives the filters chosen by wheel picker in a rendered page: the buttons, one filter's or two filters',
// and the popover each opens with one wheel picker per filter, and what leaves an open menu. The render scripts of the list pages share it.
export type PairEl = {
  textContent: string | null;
  innerHTML: string;
  getAttribute(name: string): string | null;
  querySelector(selector: string): PairEl | null;
  querySelectorAll(selector: string): ArrayLike<PairEl>;
  dispatchEvent(event: Event): boolean;
  focus(): void;
  click(): void;
};

type ScrolledEl = PairEl & { scrollTop: number; children: ArrayLike<PairEl> };

export type WheelView = { label: string; items: string[]; /** Each item's tooltip, null where it has none. */ titles: Array<string | null>; /** Each item's mark as drawn, "" for a slot kept empty and null for no slot. */ marks: Array<string | null>; selected: string[]; tabIndex: string | null; focused: boolean; /** The option the listbox names as active. */ active: string | null; /** The rows in the window from top to bottom, "" for an empty one; null until a step gives the rows a height. */ inWindow: string[] | null };

export type PairView = {
  /** The button's words: both filters' names, then what is chosen. */
  trigger: string;
  /** The button's accessible name and tooltip where it is icons alone, null where its words name it. */
  name: string | null;
  tooltip: string | null;
  /** The icon of a button that is no words, "" where a value's mark or its words stand in its place. */
  icon: string;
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

/** The height a `rowHeight` step gave every row, null while the DOM under test has no layout. */
let rowHeight: number | null = null;

/** One step on the pair named as its two keys, "milestone+type", or a single wheel's one key. `layout` gives the page a layout and tells it the window was resized; `rowHeight` gives every row of a wheel that height; `scroll` moves the wheel named by that many rows, coming to rest unless it is `moving`; `press` sends a key to the wheel named. */
export type PairStep = { pair: string } & ({ open: true } | { turn: string; to: string } | { press: string; on: string } | { rowHeight: number } | { scroll: string; by: number; moving?: true } | { layout: PairLayout } | { close: Leaving });

/** What leaves an open menu: a click beside it, its own button, or the keyboard taking the focus past it. */
export type Leaving = "outside" | "trigger" | "focus";

const all = (el: PairEl, selector: string) => Array.from(el.querySelectorAll(selector));
const WHEEL_MENUS = '[data-filter-pair], [data-filter-menu]:has(> [aria-haspopup="dialog"])';
const keysOf = (el: PairEl) => el.getAttribute("data-filter-pair") ?? el.getAttribute("data-filter-menu")!;
const pairOf = (root: PairEl, pair: string) => all(root, WHEEL_MENUS).find((el) => keysOf(el) === pair);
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

/** The rows the window shows around its band, by how far the wheel is scrolled. */
function rowsInWindow(wheel: ScrolledEl, dialog: PairEl): string[] | null {
  if (rowHeight === null) return null;
  const shown = Number(/--tmb-wheel-picker-rows:\s*(\d+)/.exec(dialog.getAttribute("style") ?? "")?.[1]);
  const first = Math.round(wheel.scrollTop / rowHeight) - (shown - 1) / 2;
  return Array.from({ length: shown }, (_, row) => (wheel.children[first + row] ? optionName(wheel.children[first + row]!) : ""));
}

export const pairViews = (root: PairEl, activeElement: () => unknown): Record<string, PairView> =>
  Object.fromEntries(
    all(root, WHEEL_MENUS).map((el) => {
      const trigger = el.querySelector("button")!;
      const dialog = el.querySelector("[role=dialog]");
      return [
        keysOf(el),
        {
          trigger: trigger.textContent ?? "",
          name: trigger.getAttribute("aria-label"),
          tooltip: trigger.getAttribute("title"),
          icon: trigger.querySelector("[data-trigger-icon]")?.innerHTML ?? "",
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
            active: all(wheel, "[role=option]").filter((o) => o.getAttribute("id") === wheel.getAttribute("aria-activedescendant")).map(optionName)[0] ?? null,
            inWindow: rowsInWindow(wheel as ScrolledEl, dialog!),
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

function layOut(trigger: PairEl, { buttonLeft, buttonWidth, popoverWidth, windowWidth }: PairLayout): void {
  const view = globalThis as unknown as { HTMLElement: { prototype: object }; dispatchEvent(event: Event): boolean };
  Object.assign(trigger, { getBoundingClientRect: () => ({ left: buttonLeft, width: buttonWidth, right: buttonLeft + buttonWidth, top: 0, bottom: 0, height: 0 }) });
  Object.defineProperty(view.HTMLElement.prototype, "offsetWidth", { configurable: true, get(this: PairEl) { return this.getAttribute("role") === "dialog" ? popoverWidth : 0; } });
  Object.defineProperty(view, "innerWidth", { configurable: true, value: windowWidth });
  view.dispatchEvent(new Event("resize"));
}

function giveRowsHeight(height: number): void {
  rowHeight = height;
  const { prototype } = (globalThis as unknown as { HTMLElement: { prototype: { getBoundingClientRect(): object } } }).HTMLElement;
  const unmeasured = prototype.getBoundingClientRect;
  prototype.getBoundingClientRect = function (this: PairEl) {
    return this.getAttribute("role") === "option" ? { left: 0, right: 0, width: 0, top: 0, bottom: height, height } : unmeasured.call(this);
  };
}

function scrollBy(wheel: ScrolledEl, rows: number, comesToRest: boolean): void {
  if (rowHeight === null) throw new Error("a wheel scrolls only after a rowHeight step");
  wheel.scrollTop += rows * rowHeight;
  wheel.dispatchEvent(new Event("scroll"));
  if (comesToRest) wheel.dispatchEvent(new Event("scrollend"));
}

export function takePairStep(root: PairEl, body: PairEl, step: PairStep): void {
  const el = found(pairOf(root, step.pair), `the pair ${step.pair}`);
  const trigger = el.querySelector("button")!;
  if ("open" in step) trigger.click();
  else if ("turn" in step) found(all(found(wheelOf(el, step.turn), `the ${step.turn} wheel picker`), "[role=option]").find((o) => optionName(o) === step.to), `${step.turn}: ${step.to}`).click();
  else if ("press" in step) found(wheelOf(el, step.on), `the ${step.on} wheel picker`).dispatchEvent(Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), { key: step.press }));
  else if ("rowHeight" in step) giveRowsHeight(step.rowHeight);
  else if ("scroll" in step) scrollBy(found(wheelOf(el, step.scroll), `the ${step.scroll} wheel picker`) as ScrolledEl, step.by, !step.moving);
  else if ("layout" in step) layOut(trigger, step.layout);
  else leave(trigger, body, step.close);
}

/** Leaves the open menu of `trigger`: a click beside it is a press and its click, and `focus` moves the focus to a button that stands after everything. */
export function leave(trigger: PairEl, body: PairEl, by: Leaving): void {
  if (by === "trigger") return trigger.click();
  if (by === "outside") {
    for (const type of ["pointerdown", "pointerup", "click"]) body.dispatchEvent(new Event(type, { bubbles: true }));
    return;
  }
  const { document } = globalThis as unknown as { document: { createElement(tag: string): PairEl & { remove(): void } } };
  const after = document.createElement("button");
  (body as PairEl & { appendChild(child: PairEl): void }).appendChild(after);
  after.focus();
  after.remove();
}

/** Chooses `item` in the wheel picker of the filter `key` and closes the popover by its own button, which applies the choice; false when the filter has no wheel picker. */
export async function pickInPair(root: PairEl, key: string, item: string, settle: () => Promise<unknown>): Promise<boolean> {
  const el = all(root, WHEEL_MENUS).find((pair) => keysOf(pair).split("+").includes(key));
  if (!el) return false;
  const at = keysOf(el).split("+").indexOf(key);
  el.querySelector("button")!.click();
  await settle();
  found(all(found(all(el, "[role=listbox]")[at], `the wheel picker of ${key}`), "[role=option]").find((o) => optionName(o) === item), `${key}: ${item}`).click();
  await settle();
  el.querySelector("button")!.click();
  await settle();
  return true;
}
