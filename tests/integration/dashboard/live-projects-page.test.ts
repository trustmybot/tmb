// The Live page's projects run as `tmb dashboard` over a made record: choosing a project, opening an item to its goal and its
// decisions, a search, and what only needs the user, each kept in the address. Then the page in headless Chrome, as only a browser lays it out: a
// group that scrolls and an opened item, and what stays in place when the record changes. Those tests skip, saying why, where Chrome does not start.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore, type Store } from "../../../src/engine/index.ts";
import { NEEDS_HUMAN_LABEL } from "../../../src/dashboard/record/index.ts";
import { usingStore } from "../../lib/record.ts";
import { renderSteps } from "./api-fixtures.ts";
import { base, projectDir, startServer, stopServer } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "codex" };
const HUMAN: Actor = { kind: "human" };
let saved: string;

const CHROME_START_MS = 15_000;
/** Each change waits for the page to poll the record and read it again, which a slow machine takes its time over. */
const BROWSER_TEST_MS = 180_000;
const PAGE_WAIT_MS = 30_000;
const chromeProfile = mkdtempSync(path.join(tmpdir(), "tmb-live-chrome-"));

/** Headless Chrome with a fresh profile that reaches this computer alone, or why it did not start. */
async function startChrome(): Promise<Bun.WebView | string> {
  try {
    const view = new Bun.WebView({ dataStore: { directory: chromeProfile }, backend: { type: "chrome", url: false, argv: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] } });
    const isUp = await Promise.race([view.navigate("about:blank").then(() => true), Bun.sleep(CHROME_START_MS).then(() => false)]);
    return isUp ? view : `it did not answer in ${CHROME_START_MS / 1000} seconds`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
const chrome = await startChrome();
if (typeof chrome === "string") console.warn(`The Live page's browser tests are skipped, as headless Chrome did not start: ${chrome}`);
const inChrome = (name: string, run: (view: Bun.WebView) => Promise<void>) =>
  typeof chrome === "string" ? test.skip(`${name} (headless Chrome did not start: ${chrome})`, () => {}) : test(name, () => run(chrome), BROWSER_TEST_MS);

async function waitForPage(view: Bun.WebView, met: string): Promise<void> {
  for (const end = Date.now() + PAGE_WAIT_MS; !(await view.evaluate<boolean>(`Boolean(${met})`)); await Bun.sleep(50)) if (Date.now() > end) throw new Error(`the page never met ${met}`);
}

const changeRecord = <T>(change: (store: Store) => T): T => usingStore(openProjectStore(projectDir(), { create: false }), change);

beforeAll(async () => {
  await startServer();
  changeRecord((store) => {
    const issue = (title: string, labels: string[], body = "") => store.createIssue(PLANNER, { title, body, labels });
    saved = issue("✨ Save the cart", ["area/cart"], "The buyer finds the cart again.\n\n## Required outcomes\n\n- [ ] It is kept");
    store.appendComment(PLANNER, { issueId: saved, kind: "decision", body: "Keep it for a month." });
    store.appendComment(PLANNER, { issueId: saved, kind: "decision", body: "Keep it for a year." });
    store.appendComment(PLANNER, { issueId: saved, kind: "note", body: "Only a note." });
    issue("Pick a provider", ["area/pay", NEEDS_HUMAN_LABEL], "Cards first.");
  });
}, 60_000);
afterAll(async () => {
  if (typeof chrome !== "string") chrome.close();
  Bun.WebView.closeAll();
  rmSync(chromeProfile, { recursive: true, force: true, maxRetries: 5 });
  await stopServer();
});

test("a project is chosen, an item opens to its goal and decisions, and a search and Needs you narrow the page", () => {
  const item = `[data-live-item="${saved}"]`;
  const [first, chosen, opened, found, needs, reloaded] = renderSteps(base, [
    { hash: "#/live", texts: ["area/cart", "Waits for your decision"], selectors: ["[aria-current=true][data-live-project]"] },
    { hash: "#/live", press: ['[data-live-project="area/cart"]'], texts: ["Save the cart"], selectors: ["[data-live-work] h3", '[data-live-group="planned"] li button'] },
    { hash: "#/live?project=area%2Fcart", press: [`${item} button`], texts: ["Keep it for a year."], selectors: [`${item} [data-live-context]`, `${item} [data-live-context] a`] },
    { hash: "#/live?project=area%2Fcart&q=provider", texts: ["Pick a provider"], selectors: ["[data-live-project]", "[data-live-work] h3"] },
    { hash: "#/live?project=area%2Fcart", press: ["[aria-pressed=false]"], texts: ["Pick a provider"], selectors: ["[data-live-needs-you] h3", "[data-live-project]"] },
    { hash: "#/live?project=area%2Fcart&needs=you&q=month", texts: ["Nothing needs you."] },
  ]);
  const only = (found: Record<string, string[]>, selector: string) => found[selector]!;

  expect(only(first!.found, "[aria-current=true][data-live-project]")[0]).toContain("area/pay");
  expect(first!.reads.some((url) => url.includes("api/issues/"))).toBe(false);

  expect(chosen!.hash).toBe("#/live?project=area%2Fcart");
  expect(only(chosen!.found, "[data-live-work] h3")).toEqual(["area/cart"]);
  expect(only(chosen!.found, '[data-live-group="planned"] li button')).toEqual(["Save the cart"]);
  expect(chosen!.reads.some((url) => url.includes("api/issues/"))).toBe(false);

  const [context] = only(opened!.found, `${item} [data-live-context]`);
  expect(context).toMatch(/Goal.*The buyer finds the cart again\..*Decisions \(2\).*Keep it for a year\..*Keep it for a month\..*Open the issue/s);
  expect(context).not.toMatch(/It is kept|Only a note/);
  expect(opened!.reads.some((url) => url.includes(`api/issues/${saved}`))).toBe(true);

  expect(only(found!.found, "[data-live-project]")).toHaveLength(1);
  expect(only(found!.found, "[data-live-work] h3")).toEqual(["area/pay"]);

  expect(needs!.hash).toBe("#/live?project=area%2Fcart&needs=you");
  expect(only(needs!.found, "[data-live-needs-you] h3")).toEqual(["area/pay"]);
  expect(only(needs!.found, "[data-live-project]")).toEqual([]);
  expect(reloaded!.text).toContain("Nothing needs you.");
});

test("typing asks for the search after a pause, puts it in the address and keeps the page meanwhile", () => {
  const [typed] = renderSteps(base, [{ hash: "#/live?project=area%2Fcart", fill: [{ selector: '[data-tour="live-find"] input', value: "month " }], texts: ["Nothing here matches the search."], selectors: ["[data-live-project]"] }]);
  expect(typed!.hash).toBe("#/live?project=area%2Fcart&q=month");
  expect(typed!.found["[data-live-project]"]).toHaveLength(1);
  expect(typed!.found["[data-live-project]"]![0]).toContain("area/cart");
});

inChrome("Planned's order fits beside or below its heading at 390 px and on a wide page", async (view) => {
  const heading = `document.querySelector('[data-live-work="area/cart"] [data-live-group="planned"] h4')`;
  const pageFits = "document.documentElement.scrollWidth === document.documentElement.clientWidth";
  await view.navigate("about:blank");
  await view.navigate(`${base}#/live?project=area%2Fcart`);
  for (const width of [390, 1400]) {
    await view.cdp("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    await waitForPage(view, `innerWidth === ${width} && ${heading}?.closest(".tmb-live-projects").hasAttribute("data-wide") === ${width === 1400} && ${pageFits}`);
    const layout = await view.evaluate(`(() => {
      const header = ${heading}.parentElement;
      const note = header.lastElementChild;
      const bounds = header.getBoundingClientRect();
      const text = note.getBoundingClientRect();
      return {
        words: note.textContent,
        fits: text.left >= bounds.left && text.right <= bounds.right && text.top >= bounds.top && text.bottom <= bounds.bottom,
        pageFits: ${pageFits},
      };
    })()`);
    expect(layout).toEqual({ words: "To do first, then by priority", fits: true, pageFits: true });
  }
});

/** Where the reader is: the scrolls of the window, the pane and the open item's group, how far the open item is below its group's top, and what holds the focus. */
type Place = { window: number; pane: number; group: number; below: number | null; openIn: string | null; focusedItem: string | null; focusedCard: string | null };
const placeOf = (id: string) => `(() => {
  const item = document.querySelector('[data-live-item="${id}"]');
  const group = item?.closest("[data-live-group]");
  const rows = (group ?? document.querySelector('[data-live-group="planned"]')).querySelector(".tmb-live-rows");
  return {
    window: scrollY,
    pane: document.querySelector(".tmb-live-work").scrollTop,
    group: rows.scrollTop,
    below: item === null ? null : Math.round(item.getBoundingClientRect().top - rows.getBoundingClientRect().top),
    openIn: item?.querySelector("[data-live-context]") ? group.dataset.liveGroup : null,
    focusedItem: document.activeElement.closest("[data-live-item]")?.dataset.liveItem ?? null,
    focusedCard: document.activeElement.dataset.liveGroup ?? null,
  };
})()`;

const SHELF = "area/shelf";
const LONG_GOAL = Array.from({ length: 30 }, (_, at) => `Paragraph ${at} of what the shelf is for.`).join("\n\n");

/** A project with a long Planned and a short Blocked among enough others for the window to scroll; answers the ids of what it plans, first to last. */
function stockShelf(): string[] {
  return changeRecord((store) => {
    for (let at = 0; at < 9; at++) store.createIssue(PLANNER, { title: `Fill room ${at}`, body: "", labels: [`area/room-${at}`] });
    for (let at = 0; at < 2; at++) store.createIssue(PLANNER, { title: `Choose board ${at}`, body: "", labels: [SHELF, NEEDS_HUMAN_LABEL] });
    return Array.from({ length: 28 }, (_, at) => store.createIssue(PLANNER, { title: `Plan shelf ${at}`, body: LONG_GOAL, labels: [SHELF], priority: "medium" }));
  });
}

inChrome("an opened item stands at its group's top, and the reader's place stays while items come, move and go", async (view) => {
  const planned = stockShelf();
  const until = (met: string) => waitForPage(view, met);
  const itemIn = (group: string, id: string) => `document.querySelector('[data-live-group="${group}"] [data-live-item="${id}"]')`;
  // Start with a fresh document even if the previous test failed on Live.
  await view.navigate("about:blank");
  await view.cdp("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
  await view.navigate(`${base}#/live?project=${encodeURIComponent(SHELF)}`);
  await until(`innerWidth === 1400 && ${itemIn("planned", planned[10]!)}?.closest(".tmb-live-projects").hasAttribute("data-wide")`);

  const edges = () => view.evaluate<boolean[]>(`(() => { const rows = document.querySelector('[data-live-group="planned"] .tmb-live-rows'); return [rows.hasAttribute("data-more-before"), rows.hasAttribute("data-more-after"), getComputedStyle(rows).maskImage !== "none"]; })()`);
  const scrollRows = (to: string) => view.evaluate(`(() => { const rows = document.querySelector('[data-live-group="planned"] .tmb-live-rows'); rows.scrollTop = ${to}; return new Promise((drawn) => requestAnimationFrame(() => setTimeout(drawn, 50))); })()`);
  expect(await edges()).toEqual([false, true, true]);
  await scrollRows("rows.scrollHeight");
  expect(await edges()).toEqual([true, false, true]);

  await scrollRows("0");
  await view.evaluate(`${itemIn("planned", planned[0]!)}.querySelector("button").focus()`);
  for (let at = 1; at <= 8; at++) {
    await view.press("Tab");
    const clear = await view.evaluate<{ id: string; above: number; under: number }>(`(() => {
      const row = document.activeElement.closest("[data-hover-highlight-row]").getBoundingClientRect();
      const rows = document.activeElement.closest(".tmb-live-rows");
      const fade = parseFloat(getComputedStyle(rows).scrollPaddingTop);
      const { top, bottom } = rows.getBoundingClientRect();
      return { id: document.activeElement.closest("[data-live-item]").dataset.liveItem, above: row.top - top - (rows.scrollTop > 1 ? fade : 0), under: bottom - fade - row.bottom };
    })()`);
    expect(clear.id).toBe(planned[at]!);
    expect(Math.min(clear.above, clear.under)).toBeGreaterThanOrEqual(-1);
  }

  const open = planned[10]!;
  await view.evaluate(`${itemIn("planned", open)}.querySelector("button").click()`);
  await until(`${itemIn("planned", open)}?.querySelector("[data-live-context]")?.textContent.includes("Paragraph 29")`);
  const shown = await view.evaluate<{ above: number; group: number; pane: number; end: number; others: boolean[] }>(`(() => {
    const box = (of) => of.getBoundingClientRect();
    const item = ${itemIn("planned", open)};
    const rows = item.closest(".tmb-live-rows");
    const pane = document.querySelector(".tmb-live-work");
    const others = [...pane.querySelectorAll("[data-live-group]")].filter((group) => !group.contains(item) && group.querySelector("li"));
    return { above: box(item).top - box(rows).top - parseFloat(getComputedStyle(rows).scrollPaddingTop), group: box(item.closest("[data-live-group]")).height, pane: pane.clientHeight, end: box(rows).bottom, others: others.map((group) => box(group.querySelector("li")).bottom <= box(group).bottom) };
  })()`);
  expect(Math.abs(shown.above)).toBeLessThanOrEqual(1);
  expect(shown.group).toBeGreaterThan(shown.pane / 2);
  expect(shown.end).toBeLessThanOrEqual(1000);
  expect(shown.others).toEqual([true]);

  await view.evaluate(`(() => { ${itemIn("planned", open)}.closest(".tmb-live-rows").scrollTop += 150; document.querySelector(".tmb-live-work").scrollTop = 40; scrollTo(0, 120); return new Promise((drawn) => requestAnimationFrame(() => setTimeout(drawn, 50))); })()`);
  const place = () => view.evaluate<Place>(placeOf(open));
  const before = await place();
  expect(before).toMatchObject({ window: 120, pane: 40, openIn: "planned", focusedItem: open });
  const expectSamePlace = async () => {
    const { group: _, below, ...now } = await place();
    expect(now).toEqual({ window: before.window, pane: before.pane, openIn: "planned", focusedItem: open, focusedCard: null });
    expect(Math.abs(below! - before.below!)).toBeLessThanOrEqual(2);
  };
  const added = changeRecord((store) => store.createIssue(PLANNER, { title: "Plan it first", body: "", labels: [SHELF], priority: "urgent" }));
  await until(itemIn("planned", added));
  await expectSamePlace();
  changeRecord((store) => store.updateIssue(PLANNER, planned[2]!, { labels: [SHELF, NEEDS_HUMAN_LABEL] }));
  await until(itemIn("blocked", planned[2]!));
  await expectSamePlace();
  changeRecord((store) => store.updateIssue(HUMAN, planned[3]!, { state: "closed" }));
  await until(`${itemIn("planned", planned[3]!)} === null`);
  await expectSamePlace();

  changeRecord((store) => store.updateIssue(PLANNER, open, { labels: [SHELF, NEEDS_HUMAN_LABEL] }));
  await until(itemIn("blocked", open));
  expect(await place()).toMatchObject({ window: before.window, pane: before.pane, openIn: "blocked", focusedItem: open });
  changeRecord((store) => store.updateIssue(HUMAN, open, { state: "closed" }));
  await until(`${itemIn("blocked", open)} === null`);
  expect(await place()).toMatchObject({ window: before.window, focusedItem: null, focusedCard: "blocked" });
});
