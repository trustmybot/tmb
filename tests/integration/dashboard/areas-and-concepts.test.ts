// The Code page's Areas and Concepts parts, run as `tmb dashboard` over a repo whose graph the planner
// named areas and concepts in: opening an entry puts it in the address, an address opens its entry, the
// search filters, and a press on a step or a pattern opens the code it names.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openGraphDb, openProjectStore, searchCode } from "../../../src/engine/index.ts";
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
    { hash: "#/code", texts: ["Show all in Concepts"], press: [OPEN_GRAPH_SEARCH], fill: [{ selector: GRAPH_SEARCH, value: "ledger" }] },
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

const SCOPE = "[data-search-scope]";
const REMOVE = `${SCOPE} button`;
const OUTSIDE = '[data-search-group="Outside payments"] [role="option"]';

test("the search opened from an open area searches inside it, and its label goes with a press or with Backspace", () => {
  const [opened, inside, pressed, , backspaced, kept, , escaped] = renderSteps(base, [
    { hash: "#/code/areas?area=payments", texts: ["One charge"], press: ['[data-area="payments"] [data-search-in]'], selectors: [SCOPE, OPTIONS] },
    { hash: "#/code?area=payments", texts: ["Functions and types"], fill: [{ selector: GRAPH_SEARCH, value: "ch" }], selectors: [OPTIONS] },
    { hash: "#/code?area=payments", texts: ["The cart charges the card."], press: [REMOVE], selectors: [SCOPE] },
    { hash: "#/code?area=shop", texts: ["in shop"], fill: [{ selector: GRAPH_SEARCH, value: "" }] },
    { hash: "#/code?area=shop", texts: [], keys: { selector: GRAPH_SEARCH, pressed: ["Backspace"] }, selectors: [SCOPE, GRAPH_SEARCH] },
    { hash: "#/code?area=shop", texts: ["Functions and types"], fill: [{ selector: GRAPH_SEARCH, value: "charge" }], keys: { selector: GRAPH_SEARCH, pressed: ["Backspace"] }, selectors: [SCOPE] },
    { hash: "#/code?area=shop", texts: ["in shop"], selectors: [SCOPE] },
    { hash: "#/code?area=shop", texts: [], keys: { selector: GRAPH_SEARCH, pressed: ["Escape"] }, selectors: [SCOPE, GRAPH_SEARCH] },
  ]);
  expect(opened!.hash).toBe("#/code?area=payments");
  expect(opened!.found[SCOPE]).toEqual(["in payments"]);
  expect(opened!.found[OPTIONS]).toEqual(["FlowCheckout", "RuleOne charge"]);
  expect(opened!.labels).toContain("Remove “in payments” from the search");
  expect(inside!.found[OPTIONS]!.at(-1)).toBe("chargesrc/pay/card.ts:1");
  expect(inside!.found[OPTIONS]!.join()).not.toContain("src/cart.ts");
  expect(pressed!.hash).toBe("#/code");
  expect(pressed!.found[SCOPE]).toEqual([]);
  expect(backspaced!.hash).toBe("#/code");
  expect(backspaced!.found[SCOPE]).toEqual([]);
  expect(backspaced!.found[GRAPH_SEARCH]).toHaveLength(1);
  expect(kept!.hash).toBe("#/code?area=shop");
  expect(kept!.found[SCOPE]).toEqual(["in shop"]);
  expect(escaped!.hash).toBe("#/code");
  expect(escaped!.found[GRAPH_SEARCH]).toEqual([]);
});

test("the area label of a file and of a function searches in the area with the code still open", () => {
  const [file, fn] = renderSteps(base, [
    { hash: "#/code?file=src%2Fcart.ts", texts: ["Functions and types"], press: ['[data-file-summary] [data-search-in="shop"]'], selectors: [SCOPE] },
    { hash: "#/code?file=src%2Fpay%2Fcard.ts&fn=charge", texts: ["Callers and calls"], press: ['[data-areas] [data-search-in="payments"]'], selectors: [SCOPE] },
  ]);
  expect(file!.hash).toBe("#/code?file=src%2Fcart.ts&area=shop");
  expect(file!.found[SCOPE]).toEqual(["in shop"]);
  expect(fn!.hash).toBe("#/code?file=src%2Fpay%2Fcard.ts&fn=charge&area=payments");
  expect(fn!.found[SCOPE]).toEqual(["in payments"]);
});

test("a search that finds nothing in its area says so and lists what is outside apart, and an unknown area links the closest", () => {
  const [nothing, unknown, chosen] = renderSteps(base, [
    { hash: "#/code?area=payments", texts: ["No concept or area in the area payments matches", "Outside payments"], fill: [{ selector: GRAPH_SEARCH, value: "ledger" }], selectors: [OUTSIDE, OPTIONS] },
    { hash: "#/code?area=paymens", texts: ['no area "paymens" in the code graph; the closest is payments'], fill: [{ selector: GRAPH_SEARCH, value: "" }], selectors: ["[data-closest-area]"] },
    { hash: "#/code?area=paymens", texts: ["One charge"], press: ["[data-closest-area]"], selectors: [SCOPE] },
  ]);
  expect(nothing!.found[OUTSIDE]).toEqual(["ConceptLedger 1", "ConceptLedger 2", "ConceptLedger 3"]);
  expect(nothing!.found[OPTIONS]).toHaveLength(3);
  expect(unknown!.found["[data-closest-area]"]).toEqual(["payments"]);
  expect(chosen!.hash).toBe("#/code?area=payments");
  expect(chosen!.found[SCOPE]).toEqual(["in payments"]);
});

test("the search answers with one request, and an unknown area with a 404 that names the closest", async () => {
  const [typed] = renderSteps(base, [{ hash: "#/code?area=payments", texts: ["Functions and types"], fill: [{ selector: GRAPH_SEARCH, value: "charge" }] }]);
  expect(typed!.reads.filter((read) => read.includes("graph/search"))).toHaveLength(1);
  const unknown = await fetch(new URL("api/graph/search?q=charge&area=paymens", base));
  expect(unknown.status).toBe(404);
  expect(await unknown.json()).toMatchObject({ error: "not_found", areas: ["payments"] });
});

test("the search gives the same concepts, areas and code as tmb's own, in the same order, in the project and in an area", async () => {
  const db = openGraphDb(scratch);
  try {
    for (const words of ["charge", "how does the card work", "ledger shop", "chec"]) {
      for (const area of [undefined, "shop", "payments"]) {
        const params = new URLSearchParams({ q: words, ...(area === undefined ? {} : { area }) });
        const answer = (await (await fetch(new URL(`api/graph/search?${params}`, base))).json()) as Record<"concepts" | "areas", { first: { name: string }[] }> & { hits: { path: string; qualifiedName: string }[] };
        const topics = (type: "concept" | "area") => searchCode(db, "base", { words, area, types: [type], limit: 5 }).topics!.map(({ name }) => name);
        const code = searchCode(db, "base", { words, area, types: ["code"], limit: 30, symbolsOnly: true, productFirst: true }).code!;
        expect(answer.concepts.first.map(({ name }) => name)).toEqual(topics("concept"));
        expect(answer.areas.first.map(({ name }) => name)).toEqual(topics("area"));
        expect(answer.hits.map(({ path, qualifiedName }) => [path, qualifiedName])).toEqual(code.map((hit) => (hit.kind === "symbol" ? [hit.path, hit.qualifiedName] : [])));
      }
    }
  } finally {
    db.close();
  }
});
