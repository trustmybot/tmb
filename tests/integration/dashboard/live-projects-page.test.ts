// The Live page's projects run as `tmb dashboard` over a made record: choosing a project, opening an item to its goal and its
// decisions, a search, and what only needs the user, each kept in the address.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { type Actor, openProjectStore } from "../../../src/engine/index.ts";
import { NEEDS_HUMAN_LABEL } from "../../../src/dashboard/record/index.ts";
import { renderSteps } from "./api-fixtures.ts";
import { base, projectDir, startServer, stopServer } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "codex" };
let saved: string;

beforeAll(async () => {
  await startServer();
  const opened = openProjectStore(projectDir(), { create: false });
  if (!opened.ok) throw opened.error;
  const { store } = opened;
  const issue = (title: string, labels: string[], body = "") => store.createIssue(PLANNER, { title, body, labels });
  saved = issue("✨ Save the cart", ["area/cart"], "The buyer finds the cart again.\n\n## Required outcomes\n\n- [ ] It is kept");
  store.appendComment(PLANNER, { issueId: saved, kind: "decision", body: "Keep it for a month." });
  store.appendComment(PLANNER, { issueId: saved, kind: "decision", body: "Keep it for a year." });
  store.appendComment(PLANNER, { issueId: saved, kind: "note", body: "Only a note." });
  issue("Pick a provider", ["area/pay", NEEDS_HUMAN_LABEL], "Cards first.");
  store.close();
}, 60_000);
afterAll(stopServer);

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
