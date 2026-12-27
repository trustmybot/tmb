// Types in the Code Graph's search box in a DOM of its own process, as live-control-render.ts does, with
// each answer held back until the test gives it, and prints what the list shows at each moment as JSON.
//
// Usage: bun graph-search-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type ListState = {
  isOpen: boolean;
  statuses: string[];
  alerts: string[];
  groups: string[];
  options: string[];
  chosen: string[];
  dimmed: boolean;
  text: string;
  hash: string;
};
export type GraphSearchReport = Record<
  | "first"
  | "answered"
  | "nextWords"
  | "movedWhileSearching"
  | "keptAfterAnswer"
  | "enterAfterEntryLeft"
  | "openedEarlier"
  | "afterOpening"
  | "otherArea"
  | "outsideAnswered"
  | "afterOutside"
  | "wholeProject"
  | "nothing"
  | "afterNothing"
  | "otherRepo"
  | "failed"
  | "afterFailure"
  | "areaLoading"
  | "areaFailed"
  | "chosenInRepo"
  | "enterInOtherRepo"
  | "backInRepo"
  | "chosenInProject"
  | "enterInArea"
  | "backInProject"
  | "chosenInArea"
  | "enterAfterLabel"
  | "afterEscape"
  | "sameWordsAfterEscape"
  | "afterCloseButton"
  | "afterClearingAndEscape",
  ListState
>;

type El = {
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  dispatchEvent(event: Event): boolean;
  click(): void;
  focus(): void;
};
type Dom = {
  KeyboardEvent: new (type: string, init: { key: string; bubbles: boolean }) => Event;
  HTMLInputElement: { prototype: object };
  IS_REACT_ACT_ENVIRONMENT?: boolean;
  document: { body: El; createElement(tag: string): El };
  location: { hash: string };
};

const BASE = { commit: "abc", baseBranch: "main" };
const none = { first: [], mayHaveMore: false };
const hit = (id: number, name: string, word = "Function") => ({ id, name, qualifiedName: name, kind: "function", word, path: "src/a.ts", line: id });
const code = (...hits: unknown[]) => ({ ...BASE, concepts: none, areas: none, hits });
const outside = (area: string, name: string) => ({ ...code(), note: `No concept or area in the area ${area} matches.`, outside: [{ kind: "concept", name }] });

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/code" });
  const dom = globalThis as unknown as Dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const held: { url: URL; give: (response: Response) => void }[] = [];
  globalThis.fetch = ((input: string) => new Promise<Response>((give) => held.push({ url: new URL(input, "http://127.0.0.1/"), give }))) as unknown as typeof fetch;
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ act, createElement }, { createRoot }, { QueryClient, QueryClientProvider }, { GraphSearch }] = await Promise.all([
    import("react"),
    import("react-dom/client"),
    import("@tanstack/react-query"),
    import(path.join(web, "views", "code", "GraphSearch.tsx")),
  ]);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retryDelay: 0 } } });
  const page = dom.document.createElement("div");
  dom.document.body.appendChild(page);
  const root = createRoot(page as never);
  const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))));
  const inRepo = async (repo: string | null) => {
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(GraphSearch, { repo }))));
    await settle();
  };
  const field = () => page.querySelector("input")!;
  const type = async (value: string) => {
    if (page.querySelector("input") === null) await act(async () => page.querySelector("button")!.click());
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(field(), value);
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
  };
  const press = async (key: string) => {
    await act(async () => void field().dispatchEvent(new dom.KeyboardEvent("keydown", { key, bubbles: true })));
    await settle();
  };
  const clickOn = async (label: string) => {
    await act(async () => page.querySelector(`button[aria-label="${label}"]`)!.click());
    await settle();
  };
  const goTo = async (hash: string) => {
    await act(async () => void (dom.location.hash = hash));
    await settle();
  };
  const answer = async (body: unknown, status = 200) => {
    const next = held.shift();
    if (next === undefined) throw new Error("no read waits for an answer");
    next.give(Response.json(body, { status }));
    await settle();
  };
  const fail = async () => {
    while (held.length > 0) await answer({ message: "the graph is locked" }, 500);
  };
  const texts = (selector: string) => Array.from(page.querySelectorAll(selector), (el) => el.textContent ?? "");
  const state = (): ListState => ({
    isOpen: page.querySelector("[data-search-results]") !== null,
    statuses: texts('[role="status"]'),
    alerts: texts('[role="alert"]'),
    groups: Array.from(page.querySelectorAll("[data-search-group]"), (el) => el.getAttribute("data-search-group") ?? ""),
    options: texts('[role="option"]'),
    chosen: texts('[role="option"][aria-selected="true"]'),
    dimmed: page.querySelector("[data-earlier-results]") !== null,
    text: page.textContent ?? "",
    hash: dom.location.hash,
  });

  const report = {} as GraphSearchReport;
  await inRepo(null);
  await type("sy");
  report.first = state();
  await answer(code(hit(1, "sync"), hit(2, "syringe")));
  report.answered = state();

  await type("syn");
  report.nextWords = state();
  await press("ArrowDown");
  report.movedWhileSearching = state();
  await answer(code(hit(3, "async"), hit(1, "sync")));
  report.keptAfterAnswer = state();

  await type("sync");
  await press("ArrowDown");
  await answer(code(hit(1, "sync")));
  await press("Enter");
  report.enterAfterEntryLeft = state();

  await type("synca");
  await press("ArrowDown");
  await press("Enter");
  report.openedEarlier = state();
  held.length = 0;
  await goTo("#/code");
  await type("conf");
  report.afterOpening = state();
  await answer(code(hit(4, "config")));

  await goTo("#/code?in=shop");
  report.otherArea = state();
  await answer(outside("shop", "Settings"));
  report.outsideAnswered = state();
  await type("sync it");
  report.afterOutside = state();
  held.length = 0;

  await goTo("#/code");
  report.wholeProject = state();
  await answer(code());
  report.nothing = state();
  await type("sync its");
  report.afterNothing = state();
  await answer(code(hit(1, "sync")));
  await inRepo("docs");
  report.otherRepo = state();
  await fail();
  report.failed = state();
  await type("sync itself");
  report.afterFailure = state();
  held.length = 0;

  await type("");
  await goTo("#/code?in=shop");
  await press("ArrowDown");
  report.areaLoading = state();
  await fail();
  report.areaFailed = state();

  await goTo("#/code");
  await inRepo("web");
  await type("zz");
  await answer(code(hit(5, "zz")));
  await press("ArrowDown");
  report.chosenInRepo = state();
  await inRepo("docs");
  await answer(code(hit(5, "other")));
  await press("Enter");
  report.enterInOtherRepo = state();
  await inRepo("web");
  report.backInRepo = state();

  await goTo("#/code");
  await type("zz");
  await press("ArrowDown");
  report.chosenInProject = state();
  await goTo("#/code?in=shop");
  await answer(code(hit(5, "zz")));
  await press("Enter");
  report.enterInArea = state();
  await goTo("#/code");
  report.backInProject = state();
  await type("zz");
  await goTo("#/code?in=shop");
  await press("ArrowDown");
  report.chosenInArea = state();
  await clickOn("Remove “in shop” from the search");
  await press("Enter");
  report.enterAfterLabel = state();

  await goTo("#/code");
  await type("zz");
  await press("ArrowDown");
  await press("Escape");
  await type("zzz");
  report.afterEscape = state();
  await answer(code(hit(6, "zzz")));
  await type("zz");
  report.sameWordsAfterEscape = state();
  await clickOn("Close search");
  await type("zzzz");
  report.afterCloseButton = state();
  await answer(code(hit(7, "zzzz")));
  await type("");
  await press("Escape");
  await type("zzzzz");
  report.afterClearingAndEscape = state();

  process.stdout.write(JSON.stringify(report));
  process.exit(0);
}

await main();
