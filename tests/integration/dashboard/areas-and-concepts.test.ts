// The Code Graph from its areas to its concepts and functions, run as `tmb dashboard` over a repo whose graph
// the planner named areas and concepts in: a press goes one level deeper and the address names it, the filter
// narrows what an area holds, and the search opens what it finds in the graph.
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

const PATH = 'nav[aria-label="Path"]';
const FOCUS = '[data-focus="true"]';
const FILTER = 'input[aria-label="Filter what shop holds"]';

test("a press on an area, then a concept, then its step goes one level deeper each time, and the path back drops what is below", () => {
  const [map, area, concept, step, caller, back] = renderSteps(base, [
    { hash: "#/code", texts: ["The shop."], selectors: ["[data-area-card]", "[data-map-note]", '[aria-label="Code page"] a'] },
    { hash: "#/code", texts: ["One charge"], press: ['[data-area-card="shop"]'], selectors: [PATH] },
    { hash: "#/code?area=shop", texts: ["The cart charges the card."], press: ['ul[aria-label="Concepts"] a[href*="Checkout"]'], selectors: [PATH, "[data-step]"] },
    { hash: "#/code?area=shop&concept=Checkout", texts: ["Callers"], press: ["li[data-step]:nth-child(2) a"], selectors: [PATH] },
    { hash: "#/code?area=shop&concept=Checkout&file=src%2Fpay%2Fcard.ts&fn=charge", texts: ["Callers"], press: ['[aria-label="Used by"] a'], selectors: [PATH] },
    { hash: "#/code?area=shop&concept=Checkout&file=src%2Fpay%2Fcard.ts&fn=charge", texts: ["The cart charges the card."], press: [`${PATH} a[title="Concept: Checkout"]`], selectors: [PATH] },
  ]);
  expect(map!.found["[data-area-card]"]).toEqual(["shopThe shop.2 files2 concepts"]);
  expect(map!.found["[data-map-note]"]![0]).toContain("0 test files are left out.");
  expect(map!.found['[aria-label="Code page"] a']).toEqual(["Code Graph", "Files", "Databases"]);
  expect(area!.hash).toBe("#/code?area=shop");
  expect(concept!.hash).toBe("#/code?area=shop&concept=Checkout");
  expect(concept!.found["[data-step]"]).toEqual(["1checkoutcart.ts", "2chargecard.ts"]);
  expect(step!.hash).toBe("#/code?area=shop&concept=Checkout&file=src%2Fpay%2Fcard.ts&fn=charge");
  expect(caller!.hash).toBe("#/code?area=shop&concept=Checkout&file=src%2Fcart.ts&fn=checkout&walk=src%2Fpay%2Fcard.ts%09charge");
  expect([area, concept, step, caller, back].map((shown) => shown!.found[PATH]![0])).toEqual(["Code Graph/shop", "Code Graph/shop/Checkout", "Code Graph/shop/Checkout/charge", "Code Graph/shop/Checkout/charge/checkout", "Code Graph/shop/Checkout"]);
});

test("an area's filter narrows its concepts, smaller areas and files, and stays in the address", () => {
  const [filtered] = renderSteps(base, [
    { hash: "#/code?area=shop", texts: ["Shows 2 of 2 concepts, 1 of 1 smaller area, 1 of 2 files."], fill: [{ selector: FILTER, value: "card" }, { selector: FILTER, value: "money card" }], selectors: ['ul[aria-label="Smaller areas"] a'] },
  ]);
  expect(filtered!.hash).toBe("#/code?area=shop&q=money+card");
  expect(filtered!.found['ul[aria-label="Smaller areas"] a']).toEqual(["payments"]);
});

test("the addresses of the earlier Areas and Concepts tabs open the same in the graph, and a folder's opens Files", () => {
  const [area, concept, folder, all] = renderSteps(base, [
    { hash: "#/code/areas?area=payments&q=pay", texts: ["Takes the money."], selectors: [FOCUS] },
    { hash: "#/code/concepts?concept=Checkout", texts: ["shop.md"], press: ["[data-design-page] a"] },
    { hash: "#/code?dir=src%2Fpay", texts: ["card.ts"], selectors: ['[aria-label="Code page"] a[aria-current="page"]'] },
    { hash: "#/code/areas", texts: ["The shop."], selectors: ["[data-area-card]"] },
  ]);
  expect(area!.hash).toBe("#/code?area=payments");
  expect(area!.found[FOCUS]![0]).toContain("payments");
  expect(concept!.hash).toBe("#/code?file=docs%2Fshop.md");
  expect(folder!.hash).toBe("#/code/files?dir=src%2Fpay");
  expect(folder!.found['[aria-label="Code page"] a[aria-current="page"]']).toEqual(["Files"]);
  expect(all!.found["[data-area-card]"]).toHaveLength(1);
});

const GRAPH_SEARCH = 'input[aria-label="Find a concept, area or function"]';
const OPEN_GRAPH_SEARCH = 'button[aria-label="Search: Find a concept, area or function"]';
const OPTIONS = '[role="listbox"] [role="option"]';
const CHOSEN = '[role="option"][aria-selected="true"]';

test("the page's search groups what a topic finds, and the arrow keys and Enter open an entry of any group", () => {
  const [found, , concept, , wrapped, , area, , code, none] = renderSteps(base, [
    { hash: "#/code", texts: ["src/pay/card.ts:1"], press: [OPEN_GRAPH_SEARCH], fill: [{ selector: GRAPH_SEARCH, value: "how does charge work" }], selectors: ["[data-search-group]", OPTIONS, CHOSEN] },
    { hash: "#/code", texts: ["One charge"], selectors: [] },
    { hash: "#/code", texts: ["A card is charged once.", "Places in the code"], keys: { selector: GRAPH_SEARCH, pressed: ["ArrowDown", "Enter"] }, selectors: [FOCUS] },
    { hash: "#/code", texts: ["src/pay/card.ts:1"], fill: [{ selector: GRAPH_SEARCH, value: "charge" }], selectors: [OPTIONS] },
    { hash: "#/code", texts: ["One charge"], keys: { selector: GRAPH_SEARCH, pressed: ["ArrowUp"] }, selectors: [CHOSEN] },
    { hash: "#/code", texts: ["Takes the money."], fill: [{ selector: GRAPH_SEARCH, value: "money" }], selectors: [OPTIONS] },
    { hash: "#/code", texts: ["Takes the money."], keys: { selector: GRAPH_SEARCH, pressed: ["ArrowDown", "Enter"] }, selectors: [FOCUS] },
    { hash: "#/code", texts: ["More concepts may match. Add a word to narrow the search."], fill: [{ selector: GRAPH_SEARCH, value: "ledger" }] },
    { hash: "#/code", texts: ["Ledger"], keys: { selector: GRAPH_SEARCH, pressed: ["ArrowUp"] }, selectors: [CHOSEN] },
    { hash: "#/code", texts: ["Nothing matches “zzz”. The search looks in concepts, areas and code."], fill: [{ selector: GRAPH_SEARCH, value: "zzz" }], selectors: [OPTIONS] },
  ]);
  expect(found!.found["[data-search-group]"]!.map((group) => group.match(/^(Concepts|Areas|Code)/)?.[0])).toEqual(["Concepts", "Code"]);
  expect(found!.found[OPTIONS]).toEqual(["RuleOne chargeA card is charged once.", "FlowCheckoutThe cart charges the card.", "Functionchargesrc/pay/card.ts:1"]);
  expect(found!.found[CHOSEN]).toEqual([]);
  expect(concept!.hash).toBe("#/code?concept=One+charge");
  expect(concept!.found[FOCUS]![0]).toContain("One charge");
  expect(wrapped!.found[CHOSEN]).toEqual(["Functionchargesrc/pay/card.ts:1"]);
  expect(area!.hash).toBe("#/code?area=payments");
  expect(area!.found[FOCUS]![0]).toContain("payments");
  expect(code!.found[CHOSEN]![0]).toContain("Ledger");
  expect(none!.found[OPTIONS]).toEqual([]);
});

const SCOPE = "[data-search-scope]";
const REMOVE = `${SCOPE} button`;
const OUTSIDE = '[data-search-group="Outside payments"] [role="option"]';

test("the search opened from an open area searches inside it, and its label goes with a press or with Backspace", () => {
  const [opened, inside, pressed, , backspaced, kept, , escaped] = renderSteps(base, [
    { hash: "#/code?area=payments", texts: ["One charge"], press: ["aside [data-search-in]"], selectors: [SCOPE, OPTIONS] },
    { hash: "#/code?in=payments", texts: ["src/pay/card.ts:1"], fill: [{ selector: GRAPH_SEARCH, value: "ch" }], selectors: [OPTIONS] },
    { hash: "#/code?in=payments", texts: ["The cart charges the card."], press: [REMOVE], selectors: [SCOPE] },
    { hash: "#/code?in=shop", texts: ["in shop"], fill: [{ selector: GRAPH_SEARCH, value: "" }] },
    { hash: "#/code?in=shop", texts: [], keys: { selector: GRAPH_SEARCH, pressed: ["Backspace"] }, selectors: [SCOPE, GRAPH_SEARCH] },
    { hash: "#/code?in=shop", texts: ["src/pay/card.ts:1"], fill: [{ selector: GRAPH_SEARCH, value: "charge" }], keys: { selector: GRAPH_SEARCH, pressed: ["Backspace"] }, selectors: [SCOPE] },
    { hash: "#/code?in=shop", texts: ["in shop"], selectors: [SCOPE] },
    { hash: "#/code?in=shop", texts: [], keys: { selector: GRAPH_SEARCH, pressed: ["Escape"] }, selectors: [SCOPE, GRAPH_SEARCH] },
  ]);
  expect(opened!.hash).toBe("#/code?area=payments&in=payments");
  expect(opened!.found[SCOPE]).toEqual(["in payments"]);
  expect(opened!.found[OPTIONS]).toEqual(["FlowCheckout", "RuleOne charge"]);
  expect(opened!.labels).toContain("Remove “in payments” from the search");
  expect(inside!.found[OPTIONS]!.at(-1)).toBe("Functionchargesrc/pay/card.ts:1");
  expect(inside!.found[OPTIONS]!.join()).not.toContain("src/cart.ts");
  expect(pressed!.hash).toBe("#/code");
  expect(pressed!.found[SCOPE]).toEqual([]);
  expect(backspaced!.hash).toBe("#/code");
  expect(backspaced!.found[SCOPE]).toEqual([]);
  expect(backspaced!.found[GRAPH_SEARCH]).toHaveLength(1);
  expect(kept!.hash).toBe("#/code?in=shop");
  expect(kept!.found[SCOPE]).toEqual(["in shop"]);
  expect(escaped!.hash).toBe("#/code");
  expect(escaped!.found[GRAPH_SEARCH]).toEqual([]);
});

test("the area label of a file and of a function searches in the area with the code still open", () => {
  const [file, fn] = renderSteps(base, [
    { hash: "#/code?file=src%2Fcart.ts", texts: ["Functions and types"], press: ['[data-file-summary] [data-search-in="shop"]'], selectors: [SCOPE] },
    { hash: "#/code?file=src%2Fpay%2Fcard.ts&fn=charge", texts: ["What calls it is on the left"], press: ['[data-areas] [data-search-in="payments"]'], selectors: [SCOPE] },
  ]);
  expect(file!.hash).toBe("#/code?file=src%2Fcart.ts&in=shop");
  expect(file!.found[SCOPE]).toEqual(["in shop"]);
  expect(fn!.hash).toBe("#/code?file=src%2Fpay%2Fcard.ts&fn=charge&in=payments");
  expect(fn!.found[SCOPE]).toEqual(["in payments"]);
});

test("a search that finds nothing in its area says so and lists what is outside apart, and an unknown area links the closest", () => {
  const [nothing, unknown, chosen] = renderSteps(base, [
    { hash: "#/code?in=payments", texts: ["No concept or area in the area payments matches", "Outside payments"], fill: [{ selector: GRAPH_SEARCH, value: "ledger" }], selectors: [OUTSIDE, OPTIONS] },
    { hash: "#/code?in=paymens", texts: ['no area "paymens" in the code graph; the closest is payments'], fill: [{ selector: GRAPH_SEARCH, value: "" }], selectors: ["[data-closest]"] },
    { hash: "#/code?in=paymens", texts: ["One charge"], press: ["[data-closest]"], selectors: [SCOPE] },
  ]);
  expect(nothing!.found[OUTSIDE]).toEqual(["ConceptLedger 1", "ConceptLedger 2", "ConceptLedger 3"]);
  expect(nothing!.found[OPTIONS]).toHaveLength(3);
  expect(unknown!.found["[data-closest]"]).toEqual(["payments"]);
  expect(chosen!.hash).toBe("#/code?in=payments");
  expect(chosen!.found[SCOPE]).toEqual(["in payments"]);
});

test("the search answers with one request, and an unknown area with a 404 that names the closest", async () => {
  const [typed] = renderSteps(base, [{ hash: "#/code?in=payments", texts: ["src/pay/card.ts:1"], fill: [{ selector: GRAPH_SEARCH, value: "charge" }] }]);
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
