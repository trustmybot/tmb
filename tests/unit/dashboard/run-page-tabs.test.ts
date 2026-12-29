// The Runs page's four lists, one shown at a time: the tab in the address, the reads each one makes, the runs'
// filters carried over to Sessions and Days, and the gate decisions with their events in words, page by page.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";

setDefaultTimeout(30_000);

type Row = Record<string, unknown>;
type El = {
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  dispatchEvent(event: Event): boolean;
  click(): void;
};
type Dom = { IS_REACT_ACT_ENVIRONMENT: boolean; document: { body: El; createElement(tag: string): El }; location: { hash: string } };
const dom = globalThis as unknown as Dom;

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const STOPPED = '{"type":"after-agent-stop","role":"worker"}';
const GATE_PAGE = 100;
const GATES: Row[] = Array.from({ length: GATE_PAGE + 1 }, (_, at) => ({ id: `g${at}`, created_at: "2026-01-01T10:00:00Z", author: "worker", event: at === 0 ? STOPPED : "PreToolUse", decision: "allow", reason: `reason ${at}` }));
const RUN_LIST = { rows: [], matching: 0, offered: [], intents: [] };

let react: typeof import("react");
let createRoot: (box: El) => { render(node: unknown): void; unmount(): void };
let view: { RunsView: never; gateEventWords: (event: string) => string };
let query: typeof import("@tanstack/react-query");
let realFetch: typeof fetch;
let page: { root: ReturnType<typeof createRoot>; box: El };
let reads: URL[] = [];
/** Tells the page that the end of its rows came near, which happy-dom, laying nothing out, never does. */
let comeToEnd = (): void => undefined;

function answer({ pathname, searchParams }: URL): unknown {
  const route = pathname.replace(/^\/api\//, "");
  if (route === "graph/repos") return { repos: [] };
  if (route === "pins/runs") return { cap: 3, pins: [] };
  if (route === "run-list") return RUN_LIST;
  if (route === "insights/filters") return { vendor: [], family: [], model: [], model_id: [], effort: [], intents: [] };
  if (route === "run-totals") return { runs: 1, sessions: 1, days: 1, checks: 0, failedChecks: 0, gateDecisions: GATES.length };
  if (route === "run-measures/days") return [{ day: "2026-01-01", runs: 1, unmeasured: 0, tokens: [], duration_ms: 1000 }];
  if (route === "run-measures/sessions") return [{ host: "codex", name: "Release Notes", told_by: "name", role: "planner", started_at: "2026-01-01T10:00:00Z", runs: 1, unmeasured: 0, tokens: [] }];
  if (route === "gate-decisions") {
    const offset = Number(searchParams.get("offset"));
    return { rows: GATES.slice(offset, offset + GATE_PAGE), matching: GATES.length };
  }
  return {};
}

beforeAll(async () => {
  realFetch = globalThis.fetch;
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/runs" });
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  class EndObserver {
    constructor(seen: (entries: { isIntersecting: boolean }[]) => void) {
      comeToEnd = () => seen([{ isIntersecting: true }]);
    }
    observe(): void {}
    disconnect(): void {}
  }
  Object.assign(globalThis, { IntersectionObserver: EndObserver });
  react = await import("react");
  query = await import("@tanstack/react-query");
  ({ createRoot } = (await import("react-dom/client")) as never);
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  view = (await import(path.join(WEB, "views", "runs", "RunsView.tsx"))) as never;
});
beforeEach(() => {
  reads = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://127.0.0.1/");
    reads.push(url);
    return Response.json(answer(url));
  }) as typeof fetch;
});
afterEach(async () => {
  await react.act(async () => page.root.unmount());
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
  globalThis.fetch = realFetch;
});

const settle = () => react.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
async function until(what: string, isShown: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!isShown()) {
    if (Date.now() > deadline) throw new Error(`the page never showed ${what}; it shows: ${page.box.textContent}`);
    await settle();
  }
}
async function open(hash: string, shown: string): Promise<void> {
  dom.location.hash = hash;
  const box = dom.document.createElement("div");
  dom.document.body.appendChild(box);
  page = { root: createRoot(box), box };
  const client = new query.QueryClient();
  await react.act(async () => page.root.render(react.createElement(query.QueryClientProvider, { client }, react.createElement(view.RunsView))));
  await until(shown, () => page.box.querySelector(shown) !== null);
}
const texts = (selector: string) => Array.from(page.box.querySelectorAll(selector), (el) => el.textContent);
const TABS = '[data-tour="run-lists"] [role=radio]';
const openTab = () => texts(`${TABS}[aria-checked=true]`);
const press = async (el: El) => {
  await react.act(async () => el.click());
  await settle();
};
const pressTab = (name: string) => press(Array.from(page.box.querySelectorAll(TABS)).find((tab) => tab.textContent === name)!);
const LIST_READS = ["run-list", "run-measures/sessions", "run-measures/days", "gate-decisions"];
const listsRead = () => [...new Set(reads.map(({ pathname }) => pathname.replace("/api/", "")))].filter((route) => LIST_READS.includes(route));
const lastRead = (route: string) => reads.findLast(({ pathname }) => pathname === `/api/${route}`)!.searchParams;

describe("the tabs", () => {
  test.each([
    ["#/runs", "Runs", "[data-list-header]", "run-list"],
    ["#/runs?role=worker", "Runs", "[data-list-header]", "run-list"],
    ["#/runs?list=no-such-list", "Runs", "[data-list-header]", "run-list"],
    ["#/runs?list=sessions", "Sessions", "tbody td", "run-measures/sessions"],
    ["#/runs?list=days", "Days", "tbody td", "run-measures/days"],
    ["#/runs?list=gates", "Gate Decisions", "tbody td", "gate-decisions"],
  ])("%s opens %s, and only its list is read and shown", async (hash, name, shown, route) => {
    await open(hash, shown);
    expect(texts(TABS)).toEqual(["Runs", "Sessions", "Days", "Gate Decisions"]);
    expect(page.box.querySelectorAll(`${TABS} > svg:first-child`)).toHaveLength(4);
    expect(openTab()).toEqual([name]);
    expect(listsRead()).toEqual([route]);
    expect(page.box.querySelectorAll("table").length).toBe(name === "Runs" ? 0 : 1);
  });

  test("a press opens its list and keeps the filters, the search and the kind in the address, and Runs leaves the tab out", async () => {
    await open("#/runs?role=worker&kind=run&q=shop", "[data-list-header]");
    await pressTab("Days");
    expect(dom.location.hash).toBe("#/runs?role=worker&kind=run&q=shop&list=days");
    await until("the days", () => page.box.querySelector("tbody td") !== null);
    expect(Object.fromEntries(lastRead("run-measures/days"))).toMatchObject({ role: "worker", kind: "run", q: "shop" });
    await pressTab("Runs");
    expect(dom.location.hash).toBe("#/runs?role=worker&kind=run&q=shop");
  });
});

describe("the runs' filters", () => {
  const LINE = "[data-filters-in-force]";

  test.each(["sessions", "days"])("are named over %s, whose Clear filters clears them and stays on the tab", async (list) => {
    await open(`#/runs?list=${list}&role=worker&kind=run&q=shop`, LINE);
    expect(texts(`${LINE} p`)).toEqual(["Filters in force: Kind: Agent runs, Role: worker, search “shop”"]);
    const clear = page.box.querySelector(`${LINE} a`)!;
    expect([clear.textContent, clear.getAttribute("href")]).toEqual(["Clear filters", `#/runs?list=${list}`]);
  });

  test.each(["sessions", "days"])("have no line over %s when none is in force", async (list) => {
    await open(`#/runs?list=${list}`, "tbody td");
    expect(texts(LINE)).toEqual([]);
  });

  test("neither reach nor are named over the gate decisions", async () => {
    await open("#/runs?list=gates&role=worker&q=shop", "tbody td");
    expect(texts(LINE)).toEqual([]);
    expect([...lastRead("gate-decisions").keys()].sort()).toEqual(["offset", "order", "sort"]);
  });
});

test.each(["sessions", "days", "gates"])("the heading row of %s stays at the top while the page scrolls", async (list) => {
  await open(`#/runs?list=${list}`, "tbody td");
  for (const head of Array.from(page.box.querySelectorAll("thead th"))) expect(head.getAttribute("class")).toContain("sticky top-0");
});

describe("the gate decisions", () => {
  test("say an event's type in plain words with the whole event as the tooltip, and one that is no JSON as it is", async () => {
    await open("#/runs?list=gates", "tbody td");
    const events = Array.from(page.box.querySelectorAll("tbody td:nth-child(3)")).slice(0, 2);
    expect(events.map((cell) => [cell.textContent, cell.getAttribute("title")])).toEqual([["After agent stop", STOPPED], ["PreToolUse", "PreToolUse"]]);
  });

  test.each(["", "{", "null", "[]", '{"type":7}', '{"role":"worker"}'])("the event %p, which names no type, reads as it is", async (event) => {
    await open("#/runs?list=gates", "tbody td");
    expect(view.gateEventWords(event)).toBe(event);
  });

  test("are read page by page to the last one", async () => {
    await open("#/runs?list=gates", "tbody td");
    expect(texts("[data-list-count]")).toEqual(["101 gate decisions in all"]);
    const rowCount = () => page.box.querySelector("table")!.getAttribute("aria-rowcount");
    expect(rowCount()).toBe(String(GATE_PAGE + 1));
    await react.act(async () => comeToEnd());
    await until("the last page", () => page.box.querySelector("[data-load-more]") === null);
    expect(rowCount()).toBe(String(GATES.length + 1));
    expect(lastRead("gate-decisions").get("offset")).toBe(String(GATE_PAGE));
  });

  test("are sorted and searched by the server, over every page", async () => {
    await open("#/runs?list=gates", "tbody td");
    await press(Array.from(page.box.querySelectorAll("[data-sort-target]")).find((head) => head.textContent === "Reason")!);
    expect(Object.fromEntries(lastRead("gate-decisions"))).toEqual({ sort: "reason", order: "asc", offset: "0" });
    await press(page.box.querySelector('button[aria-label="Search gate decisions"]')!);
    const field = page.box.querySelector('input[aria-label="Search gate decisions"]')!;
    await react.act(async () => {
      // React tracks the value it last set, so the native setter makes the change visible to onChange.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, " stop ");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    expect(lastRead("gate-decisions").get("q")).toBe("stop");
  });
});
