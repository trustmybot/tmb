// Renders the dashboard's page against a running server, in a process of its own, and prints what
// each step showed as JSON. React keeps the timers of the window it first loaded in, so a test file
// that renders the page after another one did in the same run would see nothing; its own process
// gives each such file a fresh React.
//
// Usage: bun render-page.ts <base url> '<steps as JSON>' ['<failing paths as JSON>']
// A step is { hash, wheel, leaveTo, texts, selectors, press, fill, keys }: the page goes to `hash`, where with `wheel` the reader turns
// the mouse wheel as soon as the page has scrolled to something, or with `leaveTo` presses the page then, goes to that address
// and comes back before any read has answered, with only the scrolls since then reported, clicks what each `press`
// selector names, types each `fill` value into the field its selector names and leaves the field, as a
// person would, or with `pressOutside` presses the page beside it, presses each of `keys` in the field its selector names, then waits until it shows every text and
// every read it started has answered and been drawn, and reports its text without the header's running clock, every aria-label it
// holds, each link that has one with its address, the API paths it has read so far, its address, the text of each element it scrolled to, what the page showed at its last scroll and, for each selector, the text of each
// element it matches. An optional third argument, a JSON list of path
// fragments, makes every API read whose path holds one of them answer 500.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";
import { DEADLINE_MS, newsTurn, settledPage } from "./settled.ts";

export type RenderStep = { hash: string; wheel?: true; leaveTo?: string; texts: string[]; selectors?: string[]; press?: string[]; fill?: { selector: string; value: string; pressOutside?: boolean }[]; keys?: { selector: string; pressed: string[] } };
export type RenderedStep = { text: string; found: Record<string, string[]>; labels: string[]; links: { name: string; href: string }[]; reads: string[]; hash: string; scrolledTo: string[]; textAtLastScroll: string | null };

type Found = { textContent: string | null; isConnected: boolean; parentElement: { id: string } | null; getAttribute(name: string): string | null };
type Field = Found & { value: string; focus(): void; blur(): void; click(): void; closest(selector: string): Found | null; dispatchEvent(event: Event): boolean };
type Root = Found & { dispatchEvent(event: Event): boolean; querySelectorAll(selector: string): ArrayLike<Found>; querySelector(selector: string): Field | null };
type Dom = { KeyboardEvent: new (type: string, init: { key: string; bubbles: boolean; cancelable: boolean }) => Event; document: { body: Root & { appendChild(child: Root): void }; createElement(tag: string): Root }; window: { location: { hash: string } } };

async function main(): Promise<void> {
  const [base, stepsJson, failJson] = process.argv.slice(2);
  if (base === undefined || stepsJson === undefined) throw new Error("usage: bun render-page.ts <base url> '<steps as JSON>' ['<failing paths as JSON>']");
  const steps = JSON.parse(stepsJson) as RenderStep[];
  const failing = failJson === undefined ? [] : (JSON.parse(failJson) as string[]);
  GlobalRegistrator.register({ url: base });
  // happy-dom's Web Animations cannot run motion's animations; motion then jumps each one to its end.
  const { MotionGlobalConfig } = await import("motion/react");
  MotionGlobalConfig.skipAnimations = true;
  const reads: string[] = [];
  let answersHeld: Promise<void> | null = null;
  const pageFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    reads.push(url);
    if (failing.some((fragment) => url.includes(fragment))) return Promise.resolve(new Response("{}", { status: 500 }));
    const held = answersHeld;
    return held === null ? pageFetch(input, init) : held.then(() => pageFetch(input, init));
  }) as typeof fetch;
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const app = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "App.tsx");
  const [{ App }, { createRoot }, { QueryClient, QueryClientProvider }, react] = await Promise.all([import(app), import("react-dom/client"), import("@tanstack/react-query"), import("react")]);
  const dom = globalThis as unknown as Dom;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  // The whole body, as a menu opens beside the page's root.
  const page = dom.document.body;
  // Without the header's running clock, so that two readings of an unchanged page are equal.
  const pageText = () => (page.textContent ?? "").replace(page.querySelector("[data-live] time")?.textContent ?? "", "");
  // A read that fails is asked for again as often as in the product, which sets the count of each read, and at once.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0, staleTime: Infinity } } });
  createRoot(root).render(react.createElement(QueryClientProvider, { client }, react.createElement(App)));
  const settle = settledPage(page, client);
  const turn = newsTurn(client);
  const out: RenderedStep[] = [];
  let scrolledTo: Found[] = [];
  let textAtLastScroll: string | null = null;
  let turnsWheel = false;
  (globalThis as unknown as { Element: { prototype: { scrollIntoView(this: Found): void } } }).Element.prototype.scrollIntoView = function () {
    scrolledTo.push(this);
    textAtLastScroll = pageText();
    if (turnsWheel) page.dispatchEvent(new Event("wheel", { bubbles: true }));
  };
  for (const step of steps) {
    scrolledTo = [];
    textAtLastScroll = null;
    turnsWheel = step.wheel === true;
    const answers = Promise.withResolvers<void>();
    answersHeld = step.leaveTo === undefined ? null : answers.promise;
    dom.window.location.hash = step.hash;
    const deadline = Date.now() + DEADLINE_MS;
    const shown = async (selector: string): Promise<Field> => {
      for (;;) {
        const field = page.querySelector(selector);
        if (field !== null) return field;
        if (Date.now() > deadline) throw new Error(`${step.hash} never showed ${selector}`);
        await turn();
      }
    };
    if (step.leaveTo !== undefined) {
      const until = async (met: () => boolean, what: string) => {
        while (!met()) {
          if (Date.now() > deadline) throw new Error(`${step.hash} never ${what}`);
          await Bun.sleep(1);
        }
      };
      await until(() => scrolledTo.length > 0, "scrolled");
      const left = scrolledTo[0]!;
      const anchor = `#${left.parentElement!.id}`;
      page.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      dom.window.location.hash = step.leaveTo;
      await until(() => !left.isConnected, `left for ${step.leaveTo}`);
      scrolledTo = [];
      textAtLastScroll = null;
      dom.window.location.hash = step.hash;
      await until(() => page.querySelector(anchor) !== null, "came back");
      answersHeld = null;
      answers.resolve();
    }
    for (const selector of step.press ?? []) {
      const pressed = await shown(selector);
      // happy-dom follows no link drawn in an SVG, so its address is opened as a browser would.
      if (pressed.closest("svg") !== null && pressed.getAttribute("href") !== null) dom.window.location.hash = pressed.getAttribute("href")!;
      else pressed.click();
      await settle(deadline);
    }
    for (const { selector, value, pressOutside } of step.fill ?? []) {
      const field = await shown(selector);
      field.focus();
      const setValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
      setValue?.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      if (pressOutside) root.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      else field.blur();
      await settle(deadline);
    }
    for (const key of step.keys?.pressed ?? []) {
      (await shown(step.keys!.selector)).dispatchEvent(new dom.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      await settle(deadline);
    }
    for (;;) {
      await settle(deadline);
      const text = pageText();
      const missing = step.texts.filter((t) => !text.includes(t));
      if (missing.length === 0) break;
      if (Date.now() > deadline) throw new Error(`${step.hash} never showed ${JSON.stringify(missing)}; it shows: ${text.slice(0, 1500)}`);
      await turn();
    }
    const found = Object.fromEntries((step.selectors ?? []).map((s) => [s, Array.from(page.querySelectorAll(s), (e) => e.textContent ?? "")]));
    const labels = Array.from(page.querySelectorAll("[aria-label]"), (e) => e.getAttribute("aria-label") ?? "");
    const links = Array.from(page.querySelectorAll("a[href][aria-label]"), (e) => ({ name: e.getAttribute("aria-label") ?? "", href: e.getAttribute("href") ?? "" }));
    out.push({ text: pageText(), found, labels, links, reads: [...reads], hash: dom.window.location.hash, scrolledTo: scrolledTo.map((e) => e.textContent ?? ""), textAtLastScroll });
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
