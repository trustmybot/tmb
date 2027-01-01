// Draws the page over a stand-in server whose answer to the version poll it changes, in a DOM of its own
// process, and prints what the page showed and how often it reloaded at each step as JSON.
//
// Usage: bun new-build-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type NewBuildReport = Record<string, { reloads: number; notice: string | null }>;

type Element = { textContent: string | null; value: string; setAttribute(name: string, value: string): void; remove(): void; focus(): void; blur(): void };
type Dom = { document: { body: Element & { appendChild(child: unknown): void }; createElement(tag: string): Element; querySelector(selector: string): Element | null }; window: { location: { reload(): void } } };
type Serving = { build: string; stays: { installed: string | null; reason: string; program: string } | null };

/** Longer than the page waits between two looks at whether the reader is done. */
const LOOKS_MS = 700;

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const { document, window } = globalThis as unknown as Dom;
  let reloads = 0;
  window.location.reload = () => void (reloads += 1);
  let serving: Serving = { build: "1.0.0", stays: null };
  globalThis.fetch = ((input: string | URL | Request) => {
    return Promise.resolve(String(input).endsWith("/api/version") ? Response.json({ data_version: 1, ...serving }) : Response.json({ error: "not_found", message: "none" }, { status: 404 }));
  }) as typeof fetch;

  const app = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "App.tsx");
  const [{ App }, { createRoot }, { QueryClient, QueryClientProvider }, react] = await Promise.all([import(app), import("react-dom/client"), import("@tanstack/react-query"), import("react")]);
  const report: NewBuildReport = {};
  let root: { unmount(): void } | null = null;
  let client = new QueryClient();
  const open = () => {
    const at = document.createElement("div");
    document.body.appendChild(at);
    client = new QueryClient();
    const made = createRoot(at as never);
    made.render(react.createElement(QueryClientProvider, { client }, react.createElement(App)));
    root = made;
  };
  const poll = async (next: Serving) => {
    serving = next;
    await client.refetchQueries({ queryKey: ["__version"] });
    await Bun.sleep(LOOKS_MS);
  };
  const note = (step: string) => {
    report[step] = { reloads, notice: document.querySelector("[data-older-build]")?.textContent ?? null };
  };
  const reopen = async () => {
    root?.unmount();
    reloads = 0;
    open();
    await poll({ build: "1.0.0", stays: null });
  };
  const during = async (step: string, tag: string, attributes: Record<string, string>, value = "", focused = false) => {
    await reopen();
    const held = document.createElement(tag);
    for (const [name, text] of Object.entries(attributes)) held.setAttribute(name, text);
    document.body.appendChild(held);
    if (value !== "") held.value = value;
    if (focused) held.focus();
    await poll({ build: "2.0.0", stays: null });
    note(step);
    if (focused) held.blur();
    else held.remove();
    await Bun.sleep(LOOKS_MS);
    note(`${step}, ended`);
    held.remove();
  };

  await reopen();
  await poll({ build: "1.0.0", stays: null });
  note("the same build");
  await poll({ build: "2.0.0", stays: null });
  await poll({ build: "2.0.0", stays: null });
  note("another build");

  await during("a dialog open", "div", { role: "dialog" });
  await during("a menu open", "div", { role: "menu" });
  await during("unsaved text", "textarea", {}, "half a comment");
  await during("text typed into a search", "input", { type: "search" }, "theme", true);

  await reopen();
  await poll({ build: "1.0.0", stays: { installed: "2.0.0", reason: "this system cannot replace a running process", program: "tmb-dev" } });
  note("a dashboard that stays");
  await poll({ build: "1.0.0", stays: { installed: null, reason: "it gave no version", program: "tmb" } });
  note("with no installed version known");
  await poll({ build: "1.0.0", stays: null });
  note("one that stays no more");
  await printReport(report);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.stack : error));
    process.exit(1);
  },
);
