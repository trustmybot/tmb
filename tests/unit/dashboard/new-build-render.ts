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

/** Longer than the page waits between two looks at whether the reader is done: how long it is watched to prove that it does nothing. */
const LOOKS_MS = 700;

/** How long something that must happen may take; only a page that never does it gets there. */
const DEADLINE_MS = 10_000;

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

async function until(what: string, holds: () => boolean): Promise<void> {
  const deadline = Date.now() + DEADLINE_MS;
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`waited ${DEADLINE_MS} ms in vain: ${what}`);
    await Bun.sleep(20);
  }
}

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

  const [{ App }, { LabelsView }, { Composer }, { createRoot }, { QueryClient, QueryClientProvider }, { useLiveRefresh }, react] = await Promise.all([import(path.join(WEB, "App.tsx")), import(path.join(WEB, "views", "labels", "index.ts")), import(path.join(WEB, "views", "issues", "Composer.tsx")), import("react-dom/client"), import("@tanstack/react-query"), import(path.join(WEB, "api", "index.ts")), import("react")]);
  const report: NewBuildReport = {};
  let root: { unmount(): void } | null = null;
  let client = new QueryClient();
  let seenBuild: string | null = null;
  /** Drawn after the page, so its effect runs once the page's own has taken the same answer. */
  const SeenBuild = () => {
    const build: string | undefined = useLiveRefresh()?.build;
    react.useEffect(() => void (seenBuild = build ?? null), [build]);
    return null;
  };
  const open = (beside: unknown = null) => {
    const at = document.createElement("div");
    document.body.appendChild(at);
    client = new QueryClient();
    const made = createRoot(at as never);
    made.render(react.createElement(QueryClientProvider, { client }, react.createElement(App), beside as never, react.createElement(SeenBuild)));
    root = made;
  };
  const poll = async (next: Serving) => {
    serving = next;
    await client.refetchQueries({ queryKey: ["__version"] });
    await until(`the page sees build ${next.build}`, () => seenBuild === next.build);
  };
  const watched = () => Bun.sleep(LOOKS_MS);
  const reloaded = (step: string) => until(`the page reloads: ${step}`, () => reloads > 0);
  const notice = () => document.querySelector("[data-older-build]")?.textContent ?? null;
  const note = (step: string) => {
    report[step] = { reloads, notice: notice() };
  };
  const reopen = async (hash = "", beside: unknown = null) => {
    root?.unmount();
    reloads = 0;
    seenBuild = null;
    window.location.hash = hash;
    open(beside);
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
    await watched();
    note(step);
    if (focused) held.blur();
    else held.remove();
    await reloaded(`${step}, ended`);
    note(`${step}, ended`);
    held.remove();
  };

  const nameOf = (el: Element) => el.getAttribute("aria-label") ?? el.textContent?.trim();
  const controls = () => [...document.querySelectorAll("button, input")].filter((el) => el.getAttribute("disabled") === null);
  const named = (name: string) => controls().find((el) => nameOf(el) === name);
  /** The control of that name, once it is drawn and can be pressed. */
  const shown = async (name: string) => {
    await until(`a control named ${name}`, () => named(name) !== undefined).catch((error: Error) => {
      throw new Error(`${error.message}; there are ${controls().map(nameOf).join(", ")}`);
    });
    return named(name)!;
  };
  const press = async (name: string) => (await shown(name)).click();
  const COMMENT = 'textarea[aria-label="Comment body"]';
  const typeComment = async (value: string) => {
    await until("the comment field is drawn", () => document.querySelector(COMMENT) !== null);
    const field = document.querySelector(COMMENT)!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  /** Another build serves the page while work is unsaved, from `start`, which waits until the page shows that work, until `end`. */
  const holding = async (step: string, page: { hash?: string; beside?: unknown }, start: () => Promise<void>, end: () => Promise<void>) => {
    await reopen(page.hash, page.beside);
    await start();
    await poll({ build: "2.0.0", stays: null });
    await watched();
    note(step);
    await end();
    await reloaded(`${step}, ended`);
    note(`${step}, ended`);
  };

  await reopen();
  await poll({ build: "1.0.0", stays: null });
  await watched();
  note("the same build");
  await poll({ build: "2.0.0", stays: null });
  await reloaded("another build");
  await poll({ build: "2.0.0", stays: null });
  await watched();
  note("another build");

  await during("a dialog open", "div", { role: "dialog" });
  await during("a menu open", "div", { role: "menu" });
  await during("unsaved text", "textarea", {}, "half a comment");
  await during("text typed into a search", "input", { type: "search" }, "theme", true);

  const selectRows = async () => {
    await press("Select issues");
    await shown("Select First");
  };
  await holding("rows being selected", { hash: "#/issues" }, selectRows, () => press("Cancel"));
  const choosePin = async () => {
    await selectRows();
    await press("Select all issues shown");
    await press("Pin");
    await shown("Apply changes to 1 issue");
  };
  await holding("a list change chosen", { hash: "#/issues" }, choosePin, () => press("Cancel"));
  await holding("a list change chosen and then applied", { hash: "#/issues" }, choosePin, () => press("Apply changes to 1 issue"));
  // Drawn outside the Manage drawer, which is a dialog and so holds the page by itself.
  const labels = { beside: react.createElement(LabelsView) };
  const removeLabel = async () => {
    await press("Remove theme/speed");
    await shown("Discard");
  };
  await holding("a labels draft", labels, removeLabel, () => press("Discard"));
  await holding("a labels draft that is then saved", labels, removeLabel, () => press("Save"));
  const chooseHigh = async () => {
    await press("High");
    await until("High is chosen", () => named("High")?.getAttribute("aria-checked") === "true");
  };
  await holding("a choice in the New issue form", { hash: "#/issues?new=1" }, chooseHigh, () => press("Cancel"));
  const previewed = async () => {
    await typeComment("half a comment");
    await shown("Add Note");
    await press("Preview");
    await until("the preview stands in place of the comment field", () => document.querySelector(COMMENT) === null);
  };
  await holding("a comment in preview", { beside: react.createElement(Composer, { id: "01A", open: true, issue: {} }) }, previewed, async () => {
    await press("Write");
    await typeComment("");
  });
  window.location.hash = "";

  await reopen();
  await poll({ build: "1.0.0", stays: { installed: "2.0.0", reason: "this system cannot replace a running process", command: "tmb-dev dashboard --port 7615" } });
  await until("the notice appears", () => notice() !== null);
  await watched();
  note("a dashboard that stays");
  const before = notice();
  await poll({ build: "1.0.0", stays: { installed: null, reason: "it gave no version", command: "tmb dashboard" } });
  await until("the notice changes", () => notice() !== before);
  note("with no installed version known");
  await poll({ build: "1.0.0", stays: null });
  await until("the notice goes", () => notice() === null);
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
