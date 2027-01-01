// The Runs page's four lists, one shown at a time: the tab in the address, the reads each one makes, the runs'
// filters carried over to Conversations and Days, and the gate decisions with their events in words, page by page.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { closePageWindow, openPageWindow } from "../../lib/page-window.ts";

setDefaultTimeout(30_000);

type Row = Record<string, unknown>;
type El = {
  textContent: string | null;
  getAttribute(name: string): string | null;
  tagName: string;
  children: ArrayLike<El>;
  parentElement: El | null;
  style: { height: string };
  isConnected: boolean;
  hasAttribute(name: string): boolean;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  focus(): void;
  appendChild(child: El): void;
  dispatchEvent(event: Event): boolean;
  click(): void;
};
type Dom = {
  IS_REACT_ACT_ENVIRONMENT: boolean;
  document: { body: El; activeElement: El | null; createElement(tag: string): El };
  HTMLElement: { prototype: { getBoundingClientRect(): unknown } };
  location: { hash: string };
  scrollY: number;
  dispatchEvent(event: Event): boolean;
};
const dom = globalThis as unknown as Dom;

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const STOPPED = '{"type":"after-agent-stop","role":"worker"}';
const GATE_PAGE = 100;
const GATES: Row[] = Array.from({ length: GATE_PAGE + 1 }, (_, at) => ({ id: `g${at}`, created_at: "2026-01-01T10:00:00Z", author: "worker", event: at === 0 ? STOPPED : "PreToolUse", decision: "allow", reason: `reason ${at}` }));
const RUN_LIST = { rows: [], matching: 0, offered: [], intents: [] };

const sessionRow = (id: string, started_at: string, ended_at: string | null, runs: number) => ({ id, host_session_id: `host-${id}`, started_at, ended_at, runs, unmeasured: 0, tokens: [] });
const CONVERSATIONS: Row[] = [
  { id: "c1", host: "codex", name: "Release Notes", told_by: "name", started_at: "2026-01-01T10:00:00Z", last_event_at: "2026-01-05T10:00:00Z", runs: 3, unmeasured: 0, tokens: [], sessions: [sessionRow("s2", "2026-01-02T10:00:00Z", null, 2), sessionRow("s1", "2026-01-01T10:00:00Z", "2026-01-02T09:00:00Z", 1)] },
  { id: "c2", host: "codex", name: "Dashboard", told_by: "name", started_at: "2026-01-03T10:00:00Z", last_event_at: "2026-01-04T10:00:00Z", runs: 5, unmeasured: 0, tokens: [], sessions: [sessionRow("s3", "2026-01-03T10:00:00Z", null, 5)] },
];
let inNoConversation = 0;
let conversations = CONVERSATIONS;
const DAYS: Row[] = [{ day: "2026-01-01", runs: 1, unmeasured: 0, tokens: [], duration_ms: 1000 }];
let days = DAYS;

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
  if (route === "run-totals") return { runs: 1, conversations: 1, runsInNoConversation: inNoConversation, days: 1, checks: 0, failedChecks: 0, gateDecisions: GATES.length };
  if (route === "run-measures/days") return days;
  if (route === "run-measures/conversations") return conversations;
  if (route === "gate-decisions") {
    const offset = Number(searchParams.get("offset"));
    return { rows: GATES.slice(offset, offset + GATE_PAGE), matching: GATES.length };
  }
  return {};
}

beforeAll(async () => {
  realFetch = globalThis.fetch;
  openPageWindow({ url: "http://127.0.0.1/#/runs" });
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
  inNoConversation = 0;
  conversations = CONVERSATIONS;
  days = DAYS;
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
  await closePageWindow();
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
const LIST_READS = ["run-list", "run-measures/conversations", "run-measures/days", "gate-decisions"];
const listsRead = () => [...new Set(reads.map(({ pathname }) => pathname.replace("/api/", "")))].filter((route) => LIST_READS.includes(route));
const lastRead = (route: string) => reads.findLast(({ pathname }) => pathname === `/api/${route}`)!.searchParams;

describe("the tabs", () => {
  test.each([
    ["#/runs", "Runs", "[data-list-header]", "run-list"],
    ["#/runs?role=worker", "Runs", "[data-list-header]", "run-list"],
    ["#/runs?list=no-such-list", "Runs", "[data-list-header]", "run-list"],
    ["#/runs?list=conversations", "Conversations", "tbody td", "run-measures/conversations"],
    ["#/runs?list=sessions", "Conversations", "tbody td", "run-measures/conversations"],
    ["#/runs?list=days", "Days", "tbody td", "run-measures/days"],
    ["#/runs?list=gates", "Gate Decisions", "tbody td", "gate-decisions"],
  ])("%s opens %s, and only its list is read and shown", async (hash, name, shown, route) => {
    await open(hash, shown);
    expect(texts(TABS)).toEqual(["Runs", "Conversations", "Days", "Gate Decisions"]);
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

  test.each(["conversations", "days"])("are named over %s, whose Clear filters clears them and stays on the tab", async (list) => {
    await open(`#/runs?list=${list}&role=worker&kind=run&q=shop`, LINE);
    expect(texts(`${LINE} p`)).toEqual(["Filters in force: Kind: Agent runs, Role: worker, search “shop”"]);
    const clear = page.box.querySelector(`${LINE} a`)!;
    expect([clear.textContent, clear.getAttribute("href")]).toEqual(["Clear filters", `#/runs?list=${list}`]);
  });

  test.each(["conversations", "days"])("have no line over %s when none is in force", async (list) => {
    await open(`#/runs?list=${list}`, "tbody td");
    expect(texts(LINE)).toEqual([]);
  });

  test("neither reach nor are named over the gate decisions", async () => {
    await open("#/runs?list=gates&role=worker&q=shop", "tbody td");
    expect(texts(LINE)).toEqual([]);
    expect([...lastRead("gate-decisions").keys()].sort()).toEqual(["offset", "order", "sort"]);
    expect(texts("[data-gates-note]")).toEqual(["Calls the gate allows are no longer listed, unless it could not judge them or opened no run for a start line."]);
  });
});

test("the Conversation heading says on hover that each is a conversation with a planner", async () => {
  await open("#/runs?list=conversations", "tbody td");
  const heading = Array.from(page.box.querySelectorAll("thead button")).find((head) => head.textContent === "Conversation")!;
  expect(heading.getAttribute("title")).toBe("Each is a conversation with a planner, the main agent you talk to");
});

test.each(["conversations", "days", "gates"])("the heading row of %s stays at the top while the page scrolls", async (list) => {
  await open(`#/runs?list=${list}`, "tbody td");
  for (const head of Array.from(page.box.querySelectorAll("thead th"))) expect(head.getAttribute("class")).toContain("sticky top-0");
});

test.each(["conversations", "days"])("Tokens sorts %s by the total of the models it shows, one not measured last both ways", async (list) => {
  const used = (model: string, input: number, output: number) => ({ model, input, output, cacheRead: 999_999_999 - input, cacheWrite: 0 });
  const tokens = [
    [used("opus", 50_000_000, 182_712), used("sonnet", 300_000, 100_000)],
    [],
    [used("haiku", 9_000_000, 0)],
    [used("opus", 50_000_000, 82_712), used("sonnet", 50_000, 25_000), used("haiku", 25_000, 0)],
    [used("sonnet", 100_000_000, 1), used("opus", 1, 0)],
  ];
  conversations = tokens.map((each, at) => ({ ...CONVERSATIONS[0], id: `t${at}`, name: `Chat ${at}`, tokens: each }));
  days = tokens.map((each, at) => ({ ...DAYS[0], day: `2026-01-0${at + 1}`, tokens: each }));
  await open(`#/runs?list=${list}`, "tbody td");
  const at = texts("thead th").indexOf("Tokens");
  const seen: Record<string, (string | null)[]> = {};
  for (let turn = 0; turn < 2; turn++) {
    await press(Array.from(page.box.querySelectorAll("[data-sort-target]")).find((head) => head.textContent === "Tokens")!);
    seen[page.box.querySelectorAll("thead th")[at]!.getAttribute("aria-sort")!] = texts(`tbody td:nth-child(${at + 1})`);
  }
  const ascending = ["9,000,000", "50,182,712", "50,582,712", "100,000,002"];
  expect(seen).toEqual({ ascending: [...ascending, "not measured"], descending: [...ascending.toReversed(), "not measured"] });
});

describe("the conversations", () => {
  const OPENER = "tbody button[aria-expanded]";
  const openers = () => Array.from(page.box.querySelectorAll(OPENER));
  const shownRows = () => Array.from(page.box.querySelectorAll("tr[data-row-detail]"), (row) => row.textContent);

  test("each opens by a labelled button to its sessions, with their start, end or open, runs and the host's own id to copy, and closes again", async () => {
    await open("#/runs?list=conversations", "tbody td");
    expect(openers().map((el) => [el.getAttribute("aria-label"), el.getAttribute("aria-expanded")])).toEqual([["Sessions of Release Notes", "false"], ["Sessions of Dashboard", "false"]]);
    await press(openers()[0]!);
    expect(openers()[0]!.getAttribute("aria-expanded")).toBe("true");
    const detail = page.box.querySelector("tr[data-row-detail]")!;
    expect(detail.getAttribute("id")).toBe(openers()[0]!.getAttribute("aria-controls"));
    expect(Array.from(detail.querySelectorAll("thead th"), (head) => head.textContent)).toEqual(["Session", "Started", "Ended", "Runs", "Unmeasured", "Tokens", "Amount"]);
    expect(Array.from(detail.querySelectorAll("button[aria-label^='Copy session id']"), (el) => el.getAttribute("aria-label"))).toEqual(["Copy session id host-s2", "Copy session id host-s1"]);
    expect(Array.from(detail.querySelectorAll("tbody td:nth-child(3)"), (cell) => cell.textContent === "open")).toEqual([true, false]);
    expect(Array.from(detail.querySelectorAll("tbody td:nth-child(4)"), (cell) => cell.textContent)).toEqual(["2", "1"]);
    await press(openers()[0]!);
    expect(shownRows()).toEqual([]);
  });

  test("the opened one stays open under its own row when the table is sorted", async () => {
    await open("#/runs?list=conversations", "tbody td");
    await press(openers()[1]!);
    await press(Array.from(page.box.querySelectorAll("[data-sort-target]")).find((head) => head.textContent === "Conversation")!);
    expect(openers().map((el) => [el.getAttribute("aria-label"), el.getAttribute("aria-expanded")])).toEqual([["Sessions of Dashboard", "true"], ["Sessions of Release Notes", "false"]]);
    expect(page.box.querySelectorAll("tr[data-row-detail] button[aria-label='Copy session id host-s3']")).toHaveLength(1);
  });

  test("each shows its last event after its start, the most recent first, as the heading says, whatever order they come in", async () => {
    conversations = CONVERSATIONS.toReversed();
    await open("#/runs?list=conversations", "tbody td");
    expect(texts("thead th").slice(0, 3)).toEqual(["Conversation", "Started", "Last event"]);
    expect(Array.from(page.box.querySelectorAll("thead th"), (head) => head.getAttribute("aria-sort")).slice(0, 3)).toEqual(["none", "none", "descending"]);
    expect(openers().map((el) => el.getAttribute("aria-label"))).toEqual(["Sessions of Release Notes", "Sessions of Dashboard"]);
    expect(Array.from(page.box.querySelectorAll("tbody td:nth-child(3) time"), (el) => el.getAttribute("datetime"))).toEqual(CONVERSATIONS.map((row) => row["last_event_at"] as string));
  });

  test("a narrower card leaves out Started first and Unmeasured next, and never the tokens or the amount", async () => {
    await open("#/runs?list=conversations", "tbody td");
    expect(texts("thead th")).toEqual(["Conversation", "Started", "Last event", "Sessions", "Runs", "Unmeasured", "Tokens", "Amount"]);
    const hiddenBelow = (selector: string) => Array.from(page.box.querySelectorAll(selector), (el) => /@max-\[(\d+)rem\]:hidden/.exec(el.getAttribute("class")!)?.[1] ?? null);
    const expected = [null, "96", null, null, null, "85", null, null];
    expect([hiddenBelow("thead th"), hiddenBelow("tbody tr:first-child td")]).toEqual([expected, expected]);
  });

  describe("the amount", () => {
    const usd = (low: number, currency = "USD") => ({ currency, low, high: low });
    const amount = (totals: Row[], more: Row = {}) => ({ totals, partial: false, runs: 1, priced: 1, estimates: 0, conversations: 1, pricedConversations: 1, estimatedConversations: 0, ...more });
    const withAmounts = (amounts: Row[]): Row[] => amounts.map((held, at) => ({ ...CONVERSATIONS[0], id: `a${at}`, name: `Chat ${at}`, amount: held, sessions: [{ ...sessionRow(`of-${at}`, "2026-01-01T10:00:00Z", null, 1), amount: held }] }));
    const cells = () => Array.from(page.box.querySelectorAll("tbody tr td:last-child"));
    const wordsIn = (cell: El) => cell.textContent!.replace(/\s+/g, " ").trim();

    test.each<[what: string, held: Row, words: string, title: string | null]>([
      ["priced whole", amount([usd(3)]), "USD 3.00", "USD 3.00"],
      ["on a subscription", amount([usd(3)], { estimates: 1, estimatedConversations: 1 }), "USD 3.00 est. estimate", "An estimate at list prices, not what was paid: 1 of 1 priced run and 1 of 1 priced conversation are estimates"],
      ["priced in part", amount([usd(3)], { partial: true }), "USD 3.00 partial", "Some of the tokens have no price"],
      ["without a price for the conversation's own usage", amount([usd(3)], { pricedConversations: 0 }), "USD 3.00 partial", "Some of the tokens have no price"],
      ["with a run not priced", amount([usd(3)], { runs: 3, priced: 2 }), "USD 3.00 1 not priced", "2 of 3 runs have an amount"],
      ["priced in part with runs not priced", amount([usd(3)], { partial: true, runs: 483, priced: 467 }), "USD 3.00 partial, 16 not priced", "467 of 483 runs have an amount\nSome of the tokens have no price"],
      ["in two currencies", amount([usd(5, "CNY"), usd(3)]), "CNY 5.00 USD 3.00", "CNY 5.00, USD 3.00"],
      ["with nothing priced", amount([], { priced: 0, pricedConversations: 0 }), "not priced", null],
    ])("of one %s says so behind the money icon, and its session's the same", async (_, held, words, title) => {
      conversations = withAmounts([held]);
      await open("#/runs?list=conversations", "tbody td");
      await press(openers()[0]!);
      const shown = [cells()[0]!, page.box.querySelector("tr[data-row-detail] tbody td:last-child")!];
      for (const cell of shown) {
        expect(wordsIn(cell)).toBe(words);
        expect(cell.querySelectorAll('svg[role=img][aria-label="Amount"]')).toHaveLength(1);
        const said = cell.querySelector("[data-amount]")?.getAttribute("title") ?? null;
        if (title === null) expect(said).toBeNull();
        else expect(said).toContain(title);
        for (const note of Array.from(cell.querySelectorAll("[data-amount-note]"))) expect(note.getAttribute("title")).toBe(said);
      }
    });

    test("sorts every row of a table longer than it draws, one with none last both ways", async () => {
      conversations = withAmounts(Array.from({ length: 120 }, (_, at) => (at === 0 ? amount([], { priced: 0 }) : amount([usd((at * 7) % 120)]))));
      await open("#/runs?list=conversations", "tbody td");
      const sortByAmount = () => press(Array.from(page.box.querySelectorAll("[data-sort-target]")).find((head) => head.textContent === "Amount")!);
      const isSorted = () => Array.from(page.box.querySelectorAll("thead th")).at(-1)!.getAttribute("aria-sort");
      const first = () => cells().slice(0, 3).map(wordsIn);
      const seen: Record<string, string[]> = {};
      for (let turn = 0; turn < 2; turn++) {
        await sortByAmount();
        seen[isSorted()!] = first();
      }
      expect(seen).toEqual({ ascending: ["USD 1.00", "USD 2.00", "USD 3.00"], descending: ["USD 119.00", "USD 118.00", "USD 117.00"] });
    });
  });

  describe("in a long table", () => {
    const [WINDOW_PX, ROW_PX, DETAIL_PX] = [900, 37, 140];
    const START = Date.parse("2026-01-01T00:00:00Z");
    const manyOf = (count: number): Row[] =>
      Array.from({ length: count }, (_, at) => {
        const last = new Date(START - at * 60_000).toISOString();
        return { ...CONVERSATIONS[0], id: `long-${at}`, name: `Chat ${at}`, last_event_at: last, sessions: [sessionRow(`of-${at}`, last, null, 1)] };
      });
    let layout: Dom["HTMLElement"]["prototype"]["getBoundingClientRect"];

    const body = () => page.box.querySelector("tbody")!;
    const items = () => Array.from(body().children);
    const isGap = (item: El) => item.hasAttribute("data-rows-not-drawn");
    const heightOf = (item: El) => (isGap(item) ? parseFloat(item.style.height) : item.hasAttribute("data-row-detail") ? DETAIL_PX : ROW_PX);
    const bodyHeight = () => items().reduce((sum, item) => sum + heightOf(item), 0);
    const topOf = (item: El) => items().slice(0, items().indexOf(item)).reduce((sum, other) => sum + heightOf(other), 0) - dom.scrollY;
    const openerOf = (at: number) => page.box.querySelector(`button[aria-label="Sessions of Chat ${at}"]`);
    const rowOf = (at: number) => items().find((item) => item.querySelector(`button[aria-label="Sessions of Chat ${at}"]`) !== null);
    const detailOf = (at: number) => items().find((item) => item.hasAttribute("data-row-detail") && item.querySelector(`button[aria-label="Copy session id host-of-${at}"]`) !== null);
    const scrollTo = async (y: number) => {
      dom.scrollY = y;
      await react.act(async () => void dom.dispatchEvent(new Event("scroll")));
      await react.act(() => new Promise<void>((resolve) => setTimeout(resolve, 130)));
    };
    const pressWithFocus = async (at: number) => {
      await react.act(async () => openerOf(at)!.focus());
      await press(openerOf(at)!);
    };

    beforeEach(() => {
      Object.defineProperty(globalThis, "innerHeight", { value: WINDOW_PX, configurable: true, writable: true });
      Object.defineProperty(globalThis, "scrollY", { value: 0, configurable: true, writable: true });
      Object.defineProperty(globalThis, "scrollBy", { value: ({ top }: { top: number }) => void (dom.scrollY += top), configurable: true, writable: true });
      layout = dom.HTMLElement.prototype.getBoundingClientRect;
      // happy-dom lays nothing out, so the heights and the window's place on the page are the test's own.
      dom.HTMLElement.prototype.getBoundingClientRect = function (this: El) {
        const isItem = this.tagName === "TR" && this.parentElement === body();
        const [top, height] = this === body() ? [-dom.scrollY, bodyHeight()] : isItem ? [topOf(this), heightOf(this)] : [0, 0];
        return { top, height, bottom: top + height, left: 0, right: 400, width: 400 };
      };
    });
    afterEach(() => {
      dom.HTMLElement.prototype.getBoundingClientRect = layout;
    });

    test("an opened row stays open and every row keeps its place after a scroll away and back", async () => {
      conversations = manyOf(300);
      await open("#/runs?list=conversations", "tbody td");
      const before = bodyHeight();
      await pressWithFocus(5);
      expect(bodyHeight() - before).toBeCloseTo(DETAIL_PX, 3);
      await react.act(async () => openerOf(0)!.focus());
      const whole = 300 * ROW_PX + DETAIL_PX;
      for (let y = 0; y < whole; y += WINDOW_PX) await scrollTo(y);
      expect(bodyHeight()).toBeCloseTo(whole, 3);
      expect([rowOf(5), detailOf(5)]).toEqual([undefined, undefined]);
      expect(items().filter((item) => isGap(item) && topOf(item) < WINDOW_PX && topOf(item) + heightOf(item) > 0)).toEqual([]);
      await scrollTo(0);
      expect(openerOf(5)!.getAttribute("aria-expanded")).toBe("true");
      expect(items().indexOf(detailOf(5)!)).toBe(items().indexOf(rowOf(5)!) + 1);
      expect([topOf(rowOf(5)!), topOf(detailOf(5)!), topOf(rowOf(6)!), topOf(rowOf(20)!)]).toEqual([5 * ROW_PX, 6 * ROW_PX, 6 * ROW_PX + DETAIL_PX, 20 * ROW_PX + DETAIL_PX]);
      expect(bodyHeight()).toBeCloseTo(whole, 3);
    });

    test("opening a row of a table drawn whole draws no new body, so its button keeps the focus", async () => {
      conversations = manyOf(50);
      await open("#/runs?list=conversations", "tbody td");
      const [opener, drawn] = [openerOf(10)!, body()];
      await pressWithFocus(10);
      expect([opener.isConnected, dom.document.activeElement === opener, body() === drawn, detailOf(10) !== undefined]).toEqual([true, true, true, true]);
    });
  });

  test.each([
    [3078, ["3,078 runs are in no recorded conversation; the Runs tab lists them."]],
    [1, ["1 run is in no recorded conversation; the Runs tab lists it."]],
    [0, []],
  ])("with %p runs in no conversation the line above the table says %p", async (runs, lines) => {
    inNoConversation = runs;
    await open("#/runs?list=conversations", "tbody td");
    await until("the totals", () => reads.some(({ pathname }) => pathname === "/api/run-totals"));
    await settle();
    expect(texts("[data-runs-in-no-conversation]")).toEqual(lines);
  });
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
