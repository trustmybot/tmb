// Renders the dashboard's page against a running server, in a process of its own, and prints what
// each step showed as JSON. React keeps the timers of the window it first loaded in, so a test file
// that renders the page after another one did in the same run would see nothing; its own process
// gives each such file a fresh React.
//
// Usage: bun render-page.ts <base url> '<steps as JSON>' ['<failing paths as JSON>']
// A step is { hash, texts, selectors, press, fill, keys }: the page goes to `hash`, clicks what each `press`
// selector names, types each `fill` value into the field its selector names and leaves the field, as a
// person would, or with `pressOutside` presses the page beside it, presses each of `keys` in the field its selector names, then waits until it shows every text and
// every read it started has answered and been drawn, and reports its text, every aria-label it
// holds, each link that has one with its address, the API paths it has read so far, its address, the text of each element it scrolled to and, for each selector, the text of each
// element it matches. An optional third argument, a JSON list of path
// fragments, makes every API read whose path holds one of them answer 500.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type RenderStep = { hash: string; texts: string[]; selectors?: string[]; press?: string[]; fill?: { selector: string; value: string; pressOutside?: boolean }[]; keys?: { selector: string; pressed: string[] } };
export type RenderedStep = { text: string; found: Record<string, string[]>; labels: string[]; links: { name: string; href: string }[]; reads: string[]; hash: string; scrolledTo: string[] };

type Found = { textContent: string | null; getAttribute(name: string): string | null };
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
  let readsPending = 0;
  const pageFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    reads.push(url);
    if (failing.some((fragment) => url.includes(fragment))) return Promise.resolve(new Response("{}", { status: 500 }));
    readsPending += 1;
    return pageFetch(input, init).finally(() => {
      readsPending -= 1;
    });
  }) as typeof fetch;
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const app = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "App.tsx");
  const [{ App }, { createRoot }, { QueryClient, QueryClientProvider }, react] = await Promise.all([import(app), import("react-dom/client"), import("@tanstack/react-query"), import("react")]);
  const dom = globalThis as unknown as Dom;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  // The whole body, as a menu opens beside the page's root.
  const page = dom.document.body;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  createRoot(root).render(react.createElement(QueryClientProvider, { client }, react.createElement(App)));
  const out: RenderedStep[] = [];
  let scrolledTo: Found[] = [];
  (globalThis as unknown as { Element: { prototype: { scrollIntoView(this: Found): void } } }).Element.prototype.scrollIntoView = function () {
    scrolledTo.push(this);
  };
  for (const step of steps) {
    scrolledTo = [];
    dom.window.location.hash = step.hash;
    const deadline = Date.now() + 10_000;
    const shown = async (selector: string): Promise<Field> => {
      for (;;) {
        const field = page.querySelector(selector);
        if (field !== null) return field;
        if (Date.now() > deadline) throw new Error(`${step.hash} never showed ${selector}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    for (const selector of step.press ?? []) {
      const pressed = await shown(selector);
      // happy-dom follows no link drawn in an SVG, so its address is opened as a browser would.
      if (pressed.closest("svg") !== null && pressed.getAttribute("href") !== null) dom.window.location.hash = pressed.getAttribute("href")!;
      else pressed.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    for (const { selector, value, pressOutside } of step.fill ?? []) {
      const field = await shown(selector);
      field.focus();
      const setValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
      setValue?.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      if (pressOutside) root.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      else field.blur();
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    for (const key of step.keys?.pressed ?? []) {
      (await shown(step.keys!.selector)).dispatchEvent(new dom.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    let drawn: string | undefined;
    for (;;) {
      const text = page.textContent ?? "";
      const showsTexts = step.texts.every((t) => text.includes(t));
      const settled = showsTexts && readsPending === 0 && client.isFetching() === 0;
      if (settled && drawn === text) break;
      drawn = settled ? text : undefined;
      if (Date.now() > deadline) {
        const missing = step.texts.filter((t) => !text.includes(t));
        const why = missing.length > 0 ? `never showed ${JSON.stringify(missing)}` : `never settled its reads (${readsPending} pending, ${client.isFetching()} fetching)`;
        throw new Error(`${step.hash} ${why}; it shows: ${text.slice(0, 1500)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const found = Object.fromEntries((step.selectors ?? []).map((s) => [s, Array.from(page.querySelectorAll(s), (e) => e.textContent ?? "")]));
    const labels = Array.from(page.querySelectorAll("[aria-label]"), (e) => e.getAttribute("aria-label") ?? "");
    const links = Array.from(page.querySelectorAll("a[href][aria-label]"), (e) => ({ name: e.getAttribute("aria-label") ?? "", href: e.getAttribute("href") ?? "" }));
    out.push({ text: page.textContent ?? "", found, labels, links, reads: [...reads], hash: dom.window.location.hash, scrolledTo: scrolledTo.map((e) => e.textContent ?? "") });
  }
  process.stdout.write(JSON.stringify(out));
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.message : error));
    process.exit(1);
  },
);
