// The Code page's Areas and Concepts parts, run as `tmb dashboard` over a repo whose graph the planner
// named areas and concepts in: opening an entry puts it in the address, an address opens its entry, the
// search filters, and a press on a step or a pattern opens the code it names.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openGraphDb, openProjectStore } from "../../../src/engine/index.ts";
import { upsertArea, upsertConcept } from "../../../src/engine/graph/index.ts";
import { gitRepo, RECORD_IGNORE } from "../../lib/project.ts";
import { renderSteps } from "./api-fixtures.ts";
import { onceBuilt, spawnDashboard } from "./server.ts";

setDefaultTimeout(30_000);

let scratch: string;
let server: ChildProcess;
let base: string;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-areas-")));
  const commit = gitRepo(scratch, {
    ".gitignore": RECORD_IGNORE,
    "docs/shop.md": "# Shop\n",
    "src/cart.ts": 'import { charge } from "./pay/card.ts";\nexport function checkout(): number {\n  return charge();\n}\n',
    "src/pay/card.ts": "export function charge(): number {\n  return 1;\n}\n",
  });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
  ({ url: base, process: server } = await spawnDashboard(scratch));
  await onceBuilt(() => fetch(new URL("api/graph/tree?path=.", base)));
  const planner = { kind: "agent", role: "planner", host: "claude-code" } as never;
  const db = openGraphDb(scratch);
  try {
    upsertArea(db, planner, { name: "shop", purpose: "The shop.", include: ["src"], exclude: [] }, commit);
    upsertArea(db, planner, { name: "payments", purpose: "Takes the money.", include: ["src/pay"], exclude: [], parent: "shop" }, commit);
    upsertConcept(
      db,
      planner,
      { name: "Checkout", kind: "flow", body: "The cart charges the card.", anchors: [{ path: "src/cart.ts", qualifiedName: "checkout" }, { path: "src/pay/card.ts", qualifiedName: "charge" }], designPage: "docs/shop.md" },
      { repoDir: scratch, commit },
    );
    upsertConcept(db, planner, { name: "One charge", kind: "rule", body: "A card is charged once.", anchors: [{ path: "src/pay/card.ts", qualifiedName: "" }] }, { repoDir: scratch, commit });
    for (const nth of [1, 2, 3, 4, 5, 6]) {
      upsertConcept(db, planner, { name: `Ledger ${nth}`, kind: "rule", body: "Kept in the ledger.", anchors: [{ path: "docs/shop.md", qualifiedName: "" }] }, { repoDir: scratch, commit });
    }
  } finally {
    db.close();
  }
}, 60_000);

afterAll(() => {
  server?.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

const OPEN = '[aria-expanded="true"]';

test("an area opens on a press, which its address then names, and closes on the next; its pattern opens the folder", () => {
  const [opened, closed, byAddress, folder] = renderSteps(base, [
    { hash: "#/code/areas", texts: ["Takes the money."], press: ['[data-area="payments"] [data-group-header]'], selectors: ['[data-area="payments"] [aria-expanded="true"]', '[aria-label="Code page"] a[aria-current="page"]'] },
    { hash: "#/code/areas?area=payments", texts: ["Takes the money."], press: ['[data-area="payments"] [data-group-header]'], selectors: [OPEN] },
    { hash: "#/code/areas?area=shop", texts: ["The shop."], selectors: ['[data-area="shop"] > .tmb-card [aria-expanded="true"]'] },
    { hash: "#/code/areas?area=shop", texts: ["card.ts"], press: ['[data-area="payments"] [data-pattern] a'] },
  ]);
  expect(opened!.hash).toBe("#/code/areas?area=payments");
  expect(opened!.found['[data-area="payments"] [aria-expanded="true"]']).toHaveLength(1);
  expect(opened!.found['[aria-label="Code page"] a[aria-current="page"]']).toEqual(["Areas"]);
  expect(closed!.hash).toBe("#/code/areas");
  expect(closed!.found[OPEN]).toEqual([]);
  expect(byAddress!.found['[data-area="shop"] > .tmb-card [aria-expanded="true"]']).toHaveLength(1);
  expect(byAddress!.scrolledTo).toHaveLength(1);
  expect(folder!.hash).toBe("#/code?dir=src%2Fpay");
});

test("a concept opens by its address, its step opens the function, and its design page the file", () => {
  const [concept, step, page] = renderSteps(base, [
    { hash: "#/code/concepts?concept=Checkout", texts: ["The cart charges the card."], selectors: [`[data-concept="Checkout"] ${OPEN}`, `[data-concept="One charge"] ${OPEN}`, '[data-concept="Checkout"] [data-step-marker]'] },
    { hash: "#/code/concepts?concept=Checkout", texts: ["charge"], press: ['[data-concept="Checkout"] li[data-step]:nth-child(2) a'], selectors: ['[data-focus="true"]'] },
    { hash: "#/code/concepts?concept=Checkout", texts: ["shop.md"], press: ["[data-design-page] a"] },
  ]);
  expect(concept!.found[`[data-concept="Checkout"] ${OPEN}`]).toHaveLength(1);
  expect(concept!.found[`[data-concept="One charge"] ${OPEN}`]).toHaveLength(0);
  expect(concept!.found['[data-concept="Checkout"] [data-step-marker]']).toEqual(["1", "2"]);
  expect(step!.hash).toBe("#/code?file=src%2Fpay%2Fcard.ts&fn=charge");
  expect(step!.found['[data-focus="true"]']![0]).toContain("charge");
  expect(page!.hash).toBe("#/code?file=docs%2Fshop.md");
});

test("the search box filters the concepts and the areas, and keeps the search in the address", () => {
  const [concepts, areas] = renderSteps(base, [
    { hash: "#/code/concepts", texts: ["One charge"], press: ['button[aria-label="Search: Find a concept"]'], fill: [{ selector: 'input[aria-label="Find a concept"]', value: "how is one card paid once" }], selectors: ["[data-concept] h4"] },
    { hash: "#/code/areas", texts: ["shop"], press: ['button[aria-label="Search: Find an area"]'], fill: [{ selector: 'input[aria-label="Find an area"]', value: "money" }], selectors: ["[data-area] h3 .font-semibold"] },
  ]);
  expect(concepts!.hash).toBe("#/code/concepts?q=how+is+one+card+paid+once");
  expect(concepts!.found["[data-concept] h4"]).toEqual(["FlowCheckout2 steps · shop, payments", "RuleOne charge1 place · payments"]);
  expect(areas!.found["[data-area] h3 .font-semibold"]).toEqual(["shop", "payments"]);
});

const GRAPH_SEARCH = 'input[aria-label="Find a concept, area or function"]';
const OPEN_GRAPH_SEARCH = 'button[aria-label="Search: Find a concept, area or function"]';
const OPTIONS = '[role="listbox"] [role="option"]';
const CHOSEN = '[role="option"][aria-selected="true"]';

test("the page's search groups what a topic finds, and the arrow keys and Enter open an entry of any group", () => {
  const [found, , concept, , wrapped, , area, , all, none] = renderSteps(base, [
    { hash: "#/code", texts: ["Functions and types"], press: [OPEN_GRAPH_SEARCH], fill: [{ selector: GRAPH_SEARCH, value: "how does charge work" }], selectors: ["[data-search-group]", OPTIONS, CHOSEN] },
    { hash: "#/code", texts: ["One charge"], selectors: [] },
    { hash: "#/code", texts: ["The cart charges the card."], keys: { selector: GRAPH_SEARCH, pressed: ["ArrowDown", "Enter"] }, selectors: [`[data-concept="One charge"] ${OPEN}`] },
    { hash: "#/code", texts: ["cart.ts"], press: [OPEN_GRAPH_SEARCH], fill: [{ selector: GRAPH_SEARCH, value: "charge" }], selectors: [OPTIONS] },
    { hash: "#/code", texts: ["One charge"], keys: { selector: GRAPH_SEARCH, pressed: ["ArrowUp"] }, selectors: [CHOSEN] },
    { hash: "#/code", texts: ["Takes the money."], fill: [{ selector: GRAPH_SEARCH, value: "money" }], selectors: [OPTIONS] },
    { hash: "#/code", texts: ["Takes the money."], keys: { selector: GRAPH_SEARCH, pressed: ["ArrowDown", "Enter"] }, selectors: [`[data-area="payments"] ${OPEN}`] },
    { hash: "#/code", texts: ["Show all 6 in Concepts"], press: [OPEN_GRAPH_SEARCH], fill: [{ selector: GRAPH_SEARCH, value: "ledger" }] },
    { hash: "#/code", texts: ["Ledger 1"], keys: { selector: GRAPH_SEARCH, pressed: [...Array(6).fill("ArrowDown"), "Enter"] } },
    { hash: "#/code", texts: ["Nothing matches “zzz”. The search looks in concepts, areas, and functions and types."], press: [OPEN_GRAPH_SEARCH], fill: [{ selector: GRAPH_SEARCH, value: "zzz" }], selectors: [OPTIONS] },
  ]);
  expect(found!.found["[data-search-group]"]!.map((group) => group.match(/^(Concepts|Areas|Functions and types)/)?.[0])).toEqual(["Concepts", "Functions and types"]);
  expect(found!.found[OPTIONS]).toEqual(["RuleOne chargeA card is charged once.", "FlowCheckoutThe cart charges the card.", "chargesrc/pay/card.ts:1"]);
  expect(found!.found[CHOSEN]).toEqual([]);
  expect(concept!.hash).toBe("#/code/concepts?concept=One+charge");
  expect(concept!.found[`[data-concept="One charge"] ${OPEN}`]).toHaveLength(1);
  expect(wrapped!.found[CHOSEN]).toEqual(["chargesrc/pay/card.ts:1"]);
  expect(area!.hash).toBe("#/code/areas?area=payments");
  expect(area!.found[`[data-area="payments"] ${OPEN}`]).toHaveLength(1);
  expect(all!.hash).toBe("#/code/concepts?q=ledger");
  expect(none!.found[OPTIONS]).toEqual([]);
});
