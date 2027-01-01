// Draws the page over a stand-in server whose answer to the version poll it changes, in a DOM of its own
// process, and prints what the page showed and how often it reloaded at each step as JSON.
//
// Usage: bun new-build-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type NewBuildReport = Record<string, { reloads: number; notice: string | null }>;

type Element = { textContent: string | null; value: string; getAttribute(name: string): string | null; setAttribute(name: string, value: string): void; click(): void; dispatchEvent(event: Event): boolean; remove(): void; focus(): void; blur(): void };
type Dom = { document: { body: Element & { appendChild(child: unknown): void }; createElement(tag: string): Element; querySelector(selector: string): Element | null; querySelectorAll(selector: string): Iterable<Element> }; HTMLTextAreaElement: { prototype: object }; window: { location: { hash: string; reload(): void } } };
type Serving = { build: string; stays: { installed: string | null; reason: string; command: string } | null };

/** Longer than the page waits between two looks at whether the reader is done. */
const LOOKS_MS = 700;

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");

/** What the reads of a project with one issue and one label answer; any other read finds nothing. */
const READS: Record<string, unknown> = {
  identity: { account: null, all: true, logins: [], machine: "here", user: null },
  "graph/repos": { repos: [] },
  token: { token: "t" },
  issues: [{ id: "01A", title: "First", state: "open", status: "todo", created_at: "2026-01-01T00:00:00Z", labels: [], assignees: [] }],
  "pins/issues": { pins: [] },
  "pins/issues/pin": {},
  "issues/new": { forms: [], forms_problem: null, types: ["Bug"], label_groups: [], milestones: [], assignees: [] },
  labels: { list: { groups: { theme: { labels: { "theme/speed": "Speed" } } } }, default: false, problem: null, graph_areas: [], open_issues: {}, issues: {} },
};

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const { document, window, HTMLTextAreaElement } = globalThis as unknown as Dom;
  let reloads = 0;
  window.location.reload = () => void (reloads += 1);
  let serving: Serving = { build: "1.0.0", stays: null };
  globalThis.fetch = ((input: string | URL | Request) => {
    const read = String(input).replace(/^.*\/api\//, "").replace(/\?.*$/, "");
    if (read === "version") return Promise.resolve(Response.json({ data_version: 1, ...serving }));
    return Promise.resolve(read in READS ? Response.json(READS[read]) : Response.json({ error: "not_found", message: "none" }, { status: 404 }));
  }) as typeof fetch;

  const [{ App }, { LabelsView }, { Composer }, { createRoot }, { QueryClient, QueryClientProvider }, react] = await Promise.all([import(path.join(WEB, "App.tsx")), import(path.join(WEB, "views", "labels", "index.ts")), import(path.join(WEB, "views", "issues", "Composer.tsx")), import("react-dom/client"), import("@tanstack/react-query"), import("react")]);
  const report: NewBuildReport = {};
  let root: { unmount(): void } | null = null;
  let client = new QueryClient();
  const open = (beside: unknown = null) => {
    const at = document.createElement("div");
    document.body.appendChild(at);
    client = new QueryClient();
    const made = createRoot(at as never);
    made.render(react.createElement(QueryClientProvider, { client }, react.createElement(App), beside as never));
    root = made;
  };
  const poll = async (next: Serving, waits = LOOKS_MS) => {
    serving = next;
    await client.refetchQueries({ queryKey: ["__version"] });
    await Bun.sleep(waits);
  };
  /** Ends at the reload, or once the page has looked again without one. */
  const looked = async () => {
    for (const until = Date.now() + LOOKS_MS; reloads === 0 && Date.now() < until; ) await Bun.sleep(20);
  };
  const note = (step: string) => {
    report[step] = { reloads, notice: document.querySelector("[data-older-build]")?.textContent ?? null };
  };
  const reopen = async (hash = "", beside: unknown = null) => {
    root?.unmount();
    reloads = 0;
    window.location.hash = hash;
    open(beside);
    await poll({ build: "1.0.0", stays: null }, 100);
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
    await looked();
    note(`${step}, ended`);
    held.remove();
  };

  const named = (name: string) => [...document.querySelectorAll("button, input")].find((el) => (el.getAttribute("aria-label") ?? el.textContent?.trim()) === name);
  const press = async (name: string) => {
    for (let tries = 0; tries < 50 && !named(name); tries += 1) await Bun.sleep(20);
    const control = named(name);
    if (!control) throw new Error(`nothing to press: ${name}; there are ${[...document.querySelectorAll("button, input")].map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim()).join(", ")}`);
    control.click();
    await Bun.sleep(50);
  };
  const type = async (selector: string, value: string) => {
    const field = document.querySelector(selector)!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(50);
  };
  /** Another build serves the page while `start` holds work unsaved, until `end`. */
  const holding = async (step: string, page: { hash?: string; beside?: unknown }, start: () => Promise<void>, end: () => Promise<void>) => {
    await reopen(page.hash, page.beside);
    await start();
    await poll({ build: "2.0.0", stays: null });
    note(step);
    await end();
    await looked();
    note(`${step}, ended`);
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

  await holding("rows being selected", { hash: "#/issues" }, () => press("Select issues"), () => press("Cancel"));
  const choosePin = async () => {
    await press("Select issues");
    await press("Select all issues shown");
    await press("Pin");
  };
  await holding("a list change chosen", { hash: "#/issues" }, choosePin, () => press("Cancel"));
  await holding("a list change chosen and then applied", { hash: "#/issues" }, choosePin, () => press("Apply changes to 1 issue"));
  // Drawn outside the Manage drawer, which is a dialog and so holds the page by itself.
  const labels = { beside: react.createElement(LabelsView) };
  await holding("a labels draft", labels, () => press("Remove theme/speed"), () => press("Discard"));
  await holding("a labels draft that is then saved", labels, () => press("Remove theme/speed"), () => press("Save"));
  await holding("a choice in the New issue form", { hash: "#/issues?new=1" }, () => press("High"), () => press("Cancel"));
  const previewed = async () => {
    await type('textarea[aria-label="Comment body"]', "half a comment");
    await press("Preview");
  };
  await holding("a comment in preview", { beside: react.createElement(Composer, { id: "01A", open: true, issue: {} }) }, previewed, async () => {
    await press("Write");
    await type('textarea[aria-label="Comment body"]', "");
  });
  window.location.hash = "";

  await reopen();
  await poll({ build: "1.0.0", stays: { installed: "2.0.0", reason: "this system cannot replace a running process", command: "tmb-dev dashboard --port 7615" } });
  note("a dashboard that stays");
  await poll({ build: "1.0.0", stays: { installed: null, reason: "it gave no version", command: "tmb dashboard" } });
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
