// Renders one list page's component in a DOM of its own process, as issue-filters-render.ts does,
// at the address given, then takes the steps given, and prints what a user would see after each as JSON.
//
// Usage: bun list-filters-render.ts '<file under src/dashboard/web>' '<export>' '<props as JSON>' '<hash>' '<steps as JSON>'
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";
import { drawnPage } from "./drawn-page.ts";
import { pairViews, pickInPair, type PairStep, type PairView, leave, type Leaving, takePairStep } from "./filter-pair-driver.ts";

/** `clickOn` presses the element a selector finds as a pointer does, with each event a browser sends. */
/** One act on a drop-down list: its button, a tick of a value, a key where the focus is in it, or what leaves it. */
export type ListMenuStep = { list: string } & ({ open: true } | { tick: string } | { press: string } | { close: Leaving });
export type ListStep = { menu: string; item: string } | ListMenuStep | PairStep | { header: string } | { removeChip: number } | { modelMenu: true } | { type: string; text: string } | { clear: true } | { more: true } | { selectBox: true } | { openAmount: number } | { key: string } | { clickOn: string } | { inModel: string; tick: string } | { pickInMore: string };

export type ListView = {
  step: string;
  hash: string;
  /** How many times the address has changed since the page loaded. */
  hashChanges: number;
  rows: string[][];
  /** The rows without their screen-reader-only text. */
  visibleRows: string[][];
  /** Each row of a list of two-line rows, without its screen-reader-only text: what its icon and its second line's parts say, and what stands at its right. */
  lines: Array<{ mark: string | null; title: string; facts: string[]; side: string; pinned: boolean; buttons: number }>;
  /** A list head's tabs, as "name count", the open one in brackets. */
  tabs: string[];
  /** The Sort menu of a list's head: its button's name and, while it is open, its choices, the one turned to in brackets. */
  sort: { name: string | null; choices: string[] } | null;
  chips: string[];
  selects: number;
  sortWords: boolean;
  headers: Array<{ text: string; hiddenBelow: string | null; ariaSort: string | null; button: boolean }>;
  /** Whether every cell of the table has the narrower padding. */
  compact: boolean;
  /** What the list says of how many rows it shows. */
  listCount: string | null;
  /** What a list's head announces of how many rows match. */
  announced: string | null;
  /** Whether the list loads its next page once its end comes near. */
  more: boolean;
  /** What each list cut at its limit says above the table. */
  cutLists: string[];
  /** The rows of the panel that holds the prices behind an amount, null while none is open. */
  amountPanel: string[][] | null;
  menus: Record<string, { trigger: string; /** The button's accessible name where it is an icon alone. */ name: string | null; expanded: string | null; items: Array<{ name: string; title: string | null; role: string | null; checked: string | null; checkShown: boolean }> }>;
  /** Each button two filters share, by their keys as "type+label". */
  pairs: Record<string, PairView>;
  /** The collapsed Model menu's button, null on a page without one. */
  modelMenu: { text: string; disabled: string | null; tooltip: string | null; open: string | null } | null;
  numbers: Record<string, { label: string; text: string; invalid: string | null; refusal: string | null; described: boolean }>;
  highlightTones: Array<string | null>;
  empty: string | null;
  emptyDescription: string | null;
  emptyActions: string[];
  /** The names of the list head's buttons whose menu or popover is open. */
  opened: string[];
  /** The filters in the head's More menu, null while there is none. */
  inMore: string[] | null;
  /** The choices of the Model menu's open setting. */
  modelChoices: Array<{ name: string; chosen: boolean }>;
  /** The name of what holds the focus, null for the page itself. */
  focused: string | null;
  /** Every address a harness that counts its reads has read so far. */
  reads: string[];
  /** Whether the page kept the browser from acting on the last `clickOn`. */
  clickPrevented: boolean | null;
};

type El = {
  matches(selector: string): boolean;
  children: ArrayLike<El>;
  childNodes: ArrayLike<{ textContent: string | null }>;
  textContent: string | null;
  innerHTML: string;
  value?: string;
  id: string;
  dispatchEvent(event: Event): boolean;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  click(): void;
  cloneNode(deep: boolean): El;
  remove(): void;
  classList: { contains(name: string): boolean };
  focus(): void;
};
type Dom = { document: { body: El & { appendChild(child: El): void }; createElement(tag: string): El; activeElement: unknown }; location: { hash: string }; HTMLInputElement: { prototype: object } };

/** A row of a table, or of the Issues page's list, and its parts: a table row's cells, or an issue's title, labels and facts. */
const ROWS = "tbody tr[data-hover-highlight-row], ul > li[data-hover-highlight-row]";
const CELLS = "td, [data-row-title] > a, [data-issue-label], [data-row-facts]";

async function main(): Promise<void> {
  const [file, exportName, propsJson, hash, stepsJson] = process.argv.slice(2);
  if (file === undefined || exportName === undefined || propsJson === undefined || hash === undefined) {
    throw new Error("usage: bun list-filters-render.ts '<file>' '<export>' '<props>' '<hash>' '<steps>'");
  }
  GlobalRegistrator.register({ url: `http://127.0.0.1/${hash}` });
  // happy-dom's Web Animations cannot run motion's animations; motion then jumps each one to its end.
  const { MotionGlobalConfig } = await import("motion/react");
  MotionGlobalConfig.skipAnimations = true;
  // happy-dom lays nothing out, so a `more` step says when the end of the list comes near.
  let reachEnd = (): void => {
    throw new Error("nothing waits for the end of the list");
  };
  class EndObserver {
    constructor(see: (entries: Array<{ isIntersecting: boolean }>) => void) {
      reachEnd = () => see([{ isIntersecting: true }]);
    }
    observe(): void {}
    disconnect(): void {}
  }
  Object.assign(globalThis, { IntersectionObserver: EndObserver });
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const page = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", file);
  const [mod, { createRoot }, react] = await Promise.all([import(page), import("react-dom/client"), import("react")]);
  const dom = globalThis as unknown as Dom;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  // The panel behind an amount is drawn in the body, beside the list.
  const settle = drawnPage(dom.document.body);
  createRoot(root).render(react.createElement(mod[exportName], JSON.parse(propsJson)));

  let hashChanges = 0;
  let clickPrevented: boolean | null = null;
  addEventListener("hashchange", () => hashChanges++);

  const all = (el: El, selector: string) => Array.from(el.querySelectorAll(selector));
  /** A choice's name, without its mark, which may hold an avatar's letters. */
  const choiceName = (choice: El) => Array.from(choice.children).find((part) => part.matches("span:not([aria-hidden])"))?.textContent ?? "";
  /** The page's filter bar, or the whole root on a part of a page that has none. */
  const bar = () => root.querySelector("[data-filter-bar]") ?? root;
  const visibleText = (el: El) => {
    const copy = el.cloneNode(true);
    for (const hidden of all(copy, ".sr-only")) hidden.remove();
    return copy.textContent ?? "";
  };
  const modelMenuOf = (button: El | null) => button && { text: button.textContent ?? "", disabled: button.getAttribute("aria-disabled"), tooltip: button.getAttribute("title"), open: button.getAttribute("aria-expanded") };
  const sortMenuOf = (menu: El | null) =>
    menu && { name: menu.querySelector("button")!.getAttribute("aria-label"), choices: all(menu, "[role=option]").map((item) => (item.getAttribute("aria-selected") === "true" ? `[${item.textContent}]` : (item.textContent ?? ""))) };
  /** The Model menu's button, in a filter bar or in a list's head. */
  const modelTrigger = () => root.querySelector('[data-filter-bar] .tmb-settings-menu-trigger, [data-list-header] [data-filter-menu="model"] > button, [data-list-header] [data-filter-menu="model"] [aria-haspopup="dialog"]');
  const amountPanelOf = (panel: El | null) => panel && all(panel, "tr").map((tr) => all(tr, "th, td").map((each) => each.textContent ?? ""));
  const window = globalThis as unknown as { dispatchEvent(event: Event): boolean };
  /** What the page shows, with every row of a long list, as on paper: the page draws only those near the window. */
  const view = (step: string): ListView => {
    window.dispatchEvent(new Event("beforeprint"));
    const whole = shown(step);
    window.dispatchEvent(new Event("afterprint"));
    return whole;
  };
  const shown = (step: string): ListView => ({
    step,
    hash: dom.location.hash,
    hashChanges,
    rows: all(root, ROWS).map((row) => all(row, CELLS).map((cell) => cell.textContent ?? "")),
    visibleRows: all(root, ROWS).map((row) => all(row, CELLS).map(visibleText)),
    lines: all(root, "li[data-hover-highlight-row]").map((row) => ({
      mark: row.querySelector("[data-run-status]")?.getAttribute("title") ?? null,
      title: visibleText(row.querySelector("[data-row-title]")!),
      facts: Array.from(row.querySelector("[data-row-facts]")!.children).map(visibleText),
      side: row.querySelector("[data-row-side]") ? visibleText(row.querySelector("[data-row-side]")!) : "",
      pinned: row.getAttribute("data-pinned-row") !== null,
      buttons: all(row, "button:not([data-amount-open])").length,
    })),
    tabs: all(root, "[data-list-header] [role=radio]").map((tab) => {
      const words = Array.from(tab.childNodes).map((part) => part.textContent ?? "").join(" ").replace(/\s+/g, " ").trim();
      return tab.getAttribute("aria-checked") === "true" ? `[${words}]` : words;
    }),
    sort: sortMenuOf(root.querySelector("[data-sort-menu]")),
    chips: all(root, "[data-filter-chip]").map((c) => `${c.textContent}|${c.querySelector("button")?.getAttribute("aria-label")}`),
    selects: all(bar(), "select").length,
    sortWords: /\bSort\b/.test(bar().textContent ?? ""),
    headers: all(root, "th").map((th) => ({ text: th.textContent ?? "", hiddenBelow: /@max-\[(\w+)\]:hidden/.exec(th.getAttribute("class") ?? "")?.[1] ?? null, ariaSort: th.getAttribute("aria-sort"), button: th.querySelector("button") !== null })),
    compact: all(root, "tbody tr[data-hover-highlight-row] td").every((td) => td.classList.contains("px-2.5")),
    listCount: root.querySelector("[data-list-count]")?.textContent ?? null,
    announced: root.querySelector("p.sr-only[aria-live=polite]")?.textContent ?? null,
    more: root.querySelector("[data-load-more]") !== null,
    cutLists: all(root, "[data-cut-list]").map((p) => p.textContent ?? ""),
    amountPanel: amountPanelOf(dom.document.body.querySelector("[data-amount-panel]")),
    menus: Object.fromEntries(
      all(root, '[data-filter-menu]:has(> [aria-haspopup="menu"])').map((m) => [
        m.getAttribute("data-filter-menu")!,
        {
          trigger: Array.from(m.querySelector("button")?.children ?? []).filter((part) => part.getAttribute("aria-hidden") !== "true").map((part) => part.textContent ?? "").join(""),
          name: m.querySelector("button")?.getAttribute("aria-label") ?? null,
          expanded: m.querySelector("button")?.getAttribute("aria-expanded") ?? null,
          items: all(m, "[role=menu] button").map((b) => ({
            name: choiceName(b),
            role: b.getAttribute("role"),
            title: b.getAttribute("title"),
            checked: b.getAttribute("aria-checked"),
            checkShown: b.querySelector("[data-menu-mark][data-held=all]") !== null,
          })),
        },
      ]),
    ),
    pairs: pairViews(root, () => dom.document.activeElement),
    modelMenu: modelMenuOf(modelTrigger()),
    numbers: Object.fromEntries(
      all(root, "[data-number-filter]").map((n) => {
        const input = n.querySelector("input")!;
        const refusal = n.querySelector("[role=alert]");
        return [
          n.getAttribute("data-number-filter")!,
          {
            label: n.querySelector("label")?.textContent ?? "",
            text: input.value ?? "",
            invalid: input.getAttribute("aria-invalid"),
            refusal: refusal?.textContent ?? null,
            described: refusal !== null && input.getAttribute("aria-describedby") === refusal.id,
          },
        ];
      }),
    ),
    highlightTones: all(root, ROWS).map((row) => row.getAttribute("data-hover-highlight-tone")),
    empty: root.querySelector("[data-scrollspy-skip] h2")?.textContent ?? null,
    emptyDescription: root.querySelector("[data-scrollspy-skip] p")?.textContent ?? null,
    emptyActions: all(root, "[data-scrollspy-skip] a").map((a) => a.textContent ?? ""),
    opened: all(root, "[data-list-header] [aria-expanded=true]").map((button) => button.getAttribute("aria-label") ?? ""),
    inMore: root.querySelector("[data-more-filters]") && all(root, "[data-more-filters] [role=menuitem]").map((item) => item.textContent ?? ""),
    modelChoices: all(dom.document.body, ".tmb-settings-menu-item").map((item) => ({ name: item.querySelector(".tmb-settings-menu-item-name")?.textContent ?? "", chosen: item.getAttribute("aria-pressed") === "true" })),
    focused: (dom.document.activeElement as El | null)?.getAttribute("aria-label") ?? null,
    reads: [...((globalThis as { harnessReads?: string[] }).harnessReads ?? [])],
    clickPrevented,
  });
  const click = async (el: El | null | undefined, what: string) => {
    if (!el) throw new Error(`nothing to click: ${what}`);
    el.click();
    await settle();
  };

  const listMenu = (key: string) => {
    const menu = root.querySelector(`[data-filter-menu="${key}"]`);
    if (!menu) throw new Error(`no filter ${key}`);
    return { trigger: menu.querySelector("button")!, choice: (name: string) => all(menu, "[role=menu] button").find((b) => choiceName(b) === name) };
  };

  await settle();
  const out: ListView[] = [view("loaded")];
  for (const step of JSON.parse(stepsJson ?? "[]") as ListStep[]) {
    if ("pair" in step) {
      takePairStep(root, dom.document.body, step);
      await settle();
      const { pair, ...taken } = step;
      out.push(view(`${pair} ${Object.entries(taken).flat().join(" ")}`));
    } else if ("menu" in step) {
      if (await pickInPair(root, step.menu, step.item, settle)) {
        out.push(view(`${step.menu} ${step.item}`));
        continue;
      }
      const menu = listMenu(step.menu);
      await click(menu.trigger, `${step.menu} filter`);
      await click(menu.choice(step.item), `${step.menu} ${step.item}`);
      if (menu.trigger.getAttribute("aria-expanded") === "true") await click(menu.trigger, `${step.menu} filter`);
      out.push(view(`${step.menu} ${step.item}`));
    } else if ("list" in step) {
      const menu = listMenu(step.list);
      if ("open" in step) menu.trigger.click();
      else if ("tick" in step) menu.choice(step.tick)!.click();
      else if ("press" in step) (dom.document.activeElement as El).dispatchEvent(Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), { key: step.press }));
      else leave(menu.trigger, dom.document.body, step.close);
      await settle();
      const { list, ...taken } = step;
      out.push(view(`${list} ${Object.entries(taken).flat().join(" ")}`));
    } else if ("header" in step) {
      await click(all(root, "th").find((th) => th.textContent === step.header)?.querySelector("button"), `${step.header} header`);
      out.push(view(`header ${step.header}`));
    } else if ("modelMenu" in step) {
      await click(modelTrigger(), "the Model menu");
      out.push(view("press Model"));
    } else if ("type" in step) {
      const input = root.querySelector(`[data-number-filter="${step.type}"] input`);
      if (!input) throw new Error(`no number filter: ${step.type}`);
      // React reads a controlled input's change only when the value is set past its own setter.
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(input, step.text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
      out.push(view(`type ${step.text}`));
    } else if ("openAmount" in step) {
      await click(all(root, "[data-amount-open]")[step.openAmount], `amount ${step.openAmount}`);
      out.push(view(`amount ${step.openAmount}`));
    } else if ("inModel" in step) {
      const setting = `[data-setting="${step.inModel}"]`;
      await click(dom.document.body.querySelector(`${setting} .tmb-settings-menu-sub-trigger`), step.inModel);
      const choice = all(dom.document.body, `${setting} .tmb-settings-menu-item`).find((item) => item.querySelector(".tmb-settings-menu-item-name")?.textContent === step.tick);
      choice?.focus();
      await click(choice, `${step.inModel} ${step.tick}`);
      out.push(view(`${step.inModel} ${step.tick}`));
    } else if ("pickInMore" in step) {
      await click(root.querySelector("[data-more-filters] > button"), "More");
      await click(all(root, "[data-more-filters] [role=menuitem]").find((item) => item.textContent === step.pickInMore), `${step.pickInMore} in More`);
      out.push(view(`More ${step.pickInMore}`));
    } else if ("clickOn" in step) {
      // The Model menu's settings are drawn in the body, beside the page.
      const target = root.querySelector(step.clickOn) ?? dom.document.body.querySelector(step.clickOn);
      if (!target) throw new Error(`nothing to click: ${step.clickOn}`);
      const send = (type: string) => target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) send(type);
      // A checkbox turns over only by a mouse event.
      const { MouseEvent } = globalThis as unknown as { MouseEvent: typeof Event };
      clickPrevented = !target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await settle();
      out.push(view(`click on ${step.clickOn}`));
    } else if ("key" in step) {
      ((dom.document.activeElement as El | null) ?? dom.document.body).dispatchEvent(Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), { key: step.key }));
      await settle();
      out.push(view(`key ${step.key}`));
    } else if ("more" in step) {
      reachEnd();
      await settle();
      out.push(view("the end in reach"));
    } else if ("selectBox" in step) {
      await click(root.querySelector("[data-list-header] [data-tour^=select-] input"), "the head's checkbox");
      out.push(view("the head's checkbox"));
    } else if ("clear" in step) {
      const link = all(bar(), "a").find((a) => a.textContent === "Clear filters");
      if (!link) throw new Error("no Clear filters link");
      dom.location.hash = link.getAttribute("href")!;
      await settle();
      out.push(view("cleared"));
    } else {
      await click(all(root, "[data-filter-chip] button")[step.removeChip], `chip ${step.removeChip}`);
      out.push(view(`chip ${step.removeChip} removed`));
    }
  }
  await printReport(out);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.message : error));
    process.exit(1);
  },
);
