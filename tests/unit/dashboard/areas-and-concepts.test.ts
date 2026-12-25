// The Code page's Areas and Concepts: what each read answers from the graph, that neither starts a
// build, and what each view draws of nested and broken areas, flows, rules, code that is gone and none at all.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import path from "node:path";
import { upsertArea, upsertConcept } from "@trustmybot/code-graph";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CodeGraphView } from "../../../src/dashboard/graph/index.ts";
import { literalStart } from "../../../src/dashboard/graph/code-graph.ts";
import { commitFiles, gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { graphDashboard, heldRunner } from "./graph-dashboard.ts";
import { type HandGraph, insertGraph, LAYER } from "./graph-rows.ts";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const CODE = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code");
const { Areas, areaTree, percentOf } = await import(path.join(CODE, "AreasView.tsx"));
const { Concepts } = await import(path.join(CODE, "ConceptsView.tsx"));

const PLANNER = { kind: "agent", role: "planner", host: "h" } as never;
const FILES = {
  "docs/shop.md": "# Shop\n\n## Paying\n",
  "src/shop/cart.ts": "x\n",
  "src/shop/pay/card.ts": "x\n",
  "src/shop/pay/refund.ts": "x\n",
  "src/api/routes.ts": "x\n",
  "tools/seed.sh": "x\n",
};
const GRAPH: HandGraph = {
  files: {
    "docs/shop.md": {},
    "src/shop/cart.ts": { lang: "typescript", symbols: [{ name: "Cart", kind: "type" }, { name: "Cart.total", kind: "method", parent: "Cart" }] },
    "src/shop/pay/card.ts": { lang: "typescript", symbols: [{ name: "charge" }] },
    "src/shop/pay/refund.ts": { lang: "typescript", symbols: [{ name: "refund" }] },
    "src/api/routes.ts": { lang: "typescript", symbols: [{ name: "checkout" }] },
    "tools/seed.sh": {},
  },
};

const global = globalThis as { window?: unknown };
const at = (hash: string) => (global.window = { location: { hash }, addEventListener() {}, removeEventListener() {} });

let record: TestRecord;
let db: Database;
let commit: string;

beforeEach(() => {
  record = openRecord({ base_branch: "main" });
  commit = gitRepo(record.dir, FILES);
  record.builtAt(commit);
  db = record.openGraph();
  insertGraph(db, GRAPH);
});

afterEach(() => {
  delete global.window;
  db.close();
  record.close();
});

function area(name: string, include: string[], parent?: string, exclude: string[] = []): void {
  const result = upsertArea(db, PLANNER, { name, purpose: `What ${name} does.`, include, exclude, parent }, commit);
  if ("reason" in result) throw new Error(result.reason);
}

function concept(name: string, kind: "flow" | "rule", anchors: [string, string][], designPage?: string, body = `How ${name} works.`): void {
  const result = upsertConcept(db, PLANNER, { name, kind, body, anchors: anchors.map(([file, qualifiedName]) => ({ path: file, qualifiedName })), designPage }, { repoDir: record.dir, commit });
  if (result.concept === null) throw new Error(JSON.stringify(result));
}

function seed(): void {
  area("shop", ["src/shop"]);
  area("payments", ["src/shop/pay/**"], "shop", ["src/shop/pay/refund.ts"]);
  area("api", ["src/api/routes.ts", "src/*/routes.ts"]);
  concept("Checkout", "flow", [["src/api/routes.ts", "checkout"], ["src/shop/cart.ts", "Cart.total"], ["src/shop/pay/card.ts", "charge"]], "docs/shop.md#paying");
  concept("One total", "rule", [["src/shop/cart.ts", ""], ["src/shop/pay/refund.ts", "refund"]]);
}

/** Marks what a re-check of the graph would find once a step's code and an area's folder are gone. */
function breakSome(): void {
  db.run("UPDATE concept_anchors SET present = 0 WHERE qualified_name = 'refund'");
  db.run("UPDATE concepts SET status = 'broken', status_reason = 'refund is gone' WHERE name = 'One total'");
  db.run("UPDATE areas SET status = 'broken', status_reason = 'no file matches src/api' WHERE name = 'api'");
}

const read = () => new CodeGraphView(db, LAYER);
const BASE = { commit: "1234567890", baseBranch: "main" };
const areasPage = (hash = "#/code/areas") => {
  at(hash);
  return renderToStaticMarkup(createElement(Areas, { data: { ...read().areas(), ...BASE } }));
};
const conceptsPage = (hash = "#/code/concepts") => {
  at(hash);
  return renderToStaticMarkup(createElement(Concepts, { data: { ...read().concepts(), ...BASE } }));
};
const words = (html: string) => textOf(html, "|").replaceAll(/\|+/g, "|").replaceAll("&lt;", "<");
/** The markup of the entry that starts with `mark`, up to the next `next`. */
const partOf = (html: string, mark: string, next: string) => html.slice(html.indexOf(mark)).split(next, 2)[next.startsWith(mark.slice(0, 5)) ? 1 : 0] ?? "";
const entryOf = (html: string, name: string) => partOf(html, `data-concept="${name}"`, 'data-concept="');
const areaOf = (html: string, name: string) => partOf(html, `data-area="${name}"`, 'data-area="');
const hrefsIn = (html: string) => Array.from(html.matchAll(/href="([^"]*)"/g), (m) => decodeURIComponent(m[1]!.replaceAll("&amp;", "&")));

describe("the read of the areas", () => {
  test("gives each area its parent, files and concepts, the built-in one last, and counts the files in none", () => {
    seed();
    const { files, unplaced, areas } = read().areas();
    expect({ files, unplaced }).toEqual({ files: 6, unplaced: 2 });
    expect(areas.map((a) => [a.name, a.parent, a.files, a.status])).toEqual([["api", null, 1, "ok"], ["payments", "shop", 1, "ok"], ["shop", null, 3, "ok"], ["tests", null, 0, "ok"]]);
    expect(areas.map((a) => a.concepts.map((c) => c.name))).toEqual([["Checkout"], ["Checkout"], ["Checkout", "One total"], []]);
  });

  test("opens a pattern at its file, its folder or the folder its wildcard starts in, and nowhere once that is gone", () => {
    seed();
    const placesOf = (name: string) => read().areas().areas.find((a) => a.name === name)!.include.map((i) => i.place);
    expect(placesOf("shop")).toEqual([{ dir: "src/shop" }]);
    expect(placesOf("payments")).toEqual([{ dir: "src/shop/pay" }]);
    expect(placesOf("api")).toEqual([{ file: "src/api/routes.ts" }, { dir: "src" }]);
    db.run("UPDATE areas SET include = '[\"src/old\"]' WHERE name = 'api'");
    expect(placesOf("api")).toEqual([null]);
    expect(["*.md", "./src/", "src/a{b,c}/d.ts", "docs"].map(literalStart)).toEqual([".", "src", "src", "docs"]);
  });
});

describe("the read of the concepts", () => {
  test("keeps the steps in their stored order and names each step's main area once", () => {
    seed();
    breakSome();
    const { concepts } = read().concepts();
    const flow = concepts.find((c) => c.name === "Checkout")!;
    expect(flow.steps.map((s) => s.qualifiedName)).toEqual(["checkout", "Cart.total", "charge"]);
    expect(flow.areas).toEqual(["api", "shop", "payments"]);
    expect(flow.designPage).toEqual({ path: "docs/shop.md", heading: "paying", present: true });
    const rule = concepts.find((c) => c.name === "One total")!;
    expect(rule).toMatchObject({ status: "broken", statusReason: "refund is gone", designPage: null, areas: ["shop"] });
    expect(rule.steps.map((s) => s.present)).toEqual([true, false]);
  });
});

describe("the routes", () => {
  test("answer a graph behind the base branch as it is and start no build", async () => {
    seed();
    commitFiles(record.dir, { "b.txt": "b\n" }, "second");
    const { runner, calls } = heldRunner();
    const { get, buildsNow } = graphDashboard(record, runner);
    for (const route of ["areas", "concepts"]) {
      const answer = await get(`/api/graph/${route}`);
      expect(answer.status).toBe(200);
      expect(await answer.json()).toMatchObject({ commit, baseBranch: "main" });
    }
    await Bun.sleep(0);
    expect(calls).toHaveLength(0);
    expect((await buildsNow()).map((b) => b.state)).toEqual(["idle"]);
  });

  test("of a repo with no graph say it is not built and start no build, and wait for one that another read started", async () => {
    db.run("DELETE FROM layers");
    const { runner, calls, nextStart } = heldRunner();
    const { get } = graphDashboard(record, runner);
    for (const route of ["areas", "concepts"]) {
      const answer = await get(`/api/graph/${route}`);
      expect(answer.status).toBe(409);
      expect(await answer.json()).toMatchObject({ error: "not_indexed" });
    }
    expect(calls).toHaveLength(0);
    const started = nextStart();
    await get("/api/graph/tree?path=.");
    await started;
    expect(await (await get("/api/graph/areas")).json()).toMatchObject({ error: "building", build: { state: "running" } });
  });
});

describe("the Areas view", () => {
  test("nests each area under its parent with its purpose, files, share and state in words", () => {
    seed();
    const html = areasPage();
    expect(Array.from(html.matchAll(/data-area="([^"]+)"/g), (m) => m[1])).toEqual(["api", "shop", "payments", "tests"]);
    expect(html).toMatch(/<ul aria-label="Areas in shop"[^>]*><li id="area-payments"/);
    const shop = words(areaOf(html, "shop"));
    for (const text of ["|shop|", "|up to date|", "|3 files, 50%|", "|What shop does.|"]) expect(shop).toContain(text);
    expect(areaOf(html, "shop")).toContain('aria-valuenow="3"');
    expect(words(html)).toContain("|2 files are in no area.|");
  });

  test("opens to its patterns, what it excludes, its child areas and its concepts, each linked", () => {
    seed();
    const html = areasPage();
    expect(hrefsIn(areaOf(html, "shop"))).toEqual(["#/code?dir=src/shop", "#/code/areas?area=payments", "#/code/concepts?concept=Checkout", "#/code/concepts?concept=One+total"]);
    const payments = words(areaOf(html, "payments"));
    expect(payments).toContain("|Excludes|src/shop/pay/refund.ts|");
    expect(payments).toContain("|Flow|Checkout|");
    expect(hrefsIn(areaOf(html, "api")).slice(0, 2)).toEqual(["#/code?file=src/api/routes.ts", "#/code?dir=src"]);
    expect(words(areaOf(html, "tests"))).toContain("|Every file the built-in test rule matches.|");
  });

  test("says that an area is broken with an icon, the word and the reason", () => {
    seed();
    breakSome();
    const api = areaOf(areasPage(), "api");
    expect(words(api)).toContain("|broken|");
    expect(words(api)).toContain("|no file matches src/api|");
    expect(api).toContain("octicon-unlink");
  });

  test("lists the functions an area holds by name when it has no pattern", () => {
    seed();
    const result = upsertArea(db, PLANNER, { name: "totals", purpose: "Totals.", include: [], exclude: [], placements: [{ path: "src/shop/cart.ts", qualifiedName: "Cart.total" }] }, commit);
    expect(result).toHaveProperty("area");
    expect(hrefsIn(areaOf(areasPage(), "totals"))[0]).toBe("#/code?file=src/shop/cart.ts&fn=Cart.total");
  });

  test("opens the area its address names, and no other", () => {
    seed();
    const html = areasPage("#/code/areas?area=payments");
    expect(areaOf(html, "payments")).toContain('aria-expanded="true"');
    expect(areaOf(html, "shop")).toContain('aria-expanded="false"');
  });

  test("a search keeps the areas it finds by name or purpose with the areas around them", () => {
    seed();
    const shown = (q: string) => Array.from(areasPage(`#/code/areas?q=${q}`).matchAll(/data-area="([^"]+)"/g), (m) => m[1]);
    expect(shown("PAYM")).toEqual(["shop", "payments"]);
    expect(shown("what+api")).toEqual(["api"]);
    expect(words(areasPage("#/code/areas?q=zzz"))).toContain("No areas match “zzz”");
  });

  test("with only the built-in area, says what an area is and that the planner writes them", () => {
    const text = words(areasPage());
    expect(text).toContain("No areas yet");
    expect(text).toContain("An area is a named part of the code");
    expect(text).toContain("The planner writes the areas");
  });

  test("nests to any depth, and keeps an area whose parent is not there at the top", () => {
    const named = (name: string, parent: string | null) => ({ name, parent });
    const shape = (nodes: { area: { name: string }; children: never[] }[]): unknown[] => nodes.map((n) => [n.area.name, shape(n.children)]);
    expect(shape(areaTree([named("a", null), named("b", "a"), named("c", "b"), named("d", "gone")], () => true))).toEqual([["a", [["b", [["c", []]]]]], ["d", []]]);
    expect([percentOf(1, 1000), percentOf(0, 9), percentOf(0, 0), percentOf(9, 9)]).toEqual(["<1%", "0%", "0%", "100%"]);
  });
});

describe("the Concepts view", () => {
  test("groups flows and rules, each folded with its kind, name, steps and areas", () => {
    seed();
    const html = conceptsPage();
    expect(words(html)).toContain("|Flows (1)|");
    expect(words(html)).toContain("|Rules (1)|");
    expect(html).not.toContain('aria-expanded="true"');
    expect(words(entryOf(html, "Checkout"))).toMatch(/^[^|]*\|Flow\|Checkout\|3 steps · api, shop, payments\|/);
    expect(words(entryOf(html, "One total"))).toMatch(/^[^|]*\|Rule\|One total\|2 places · /);
    expect(entryOf(html, "Checkout")).toContain("octicon-workflow");
    expect(entryOf(html, "One total")).toContain("octicon-law");
  });

  test("a flow's steps are numbered in the stored order, each with its path and a link to its function; the design page links to its file", () => {
    seed();
    const flow = entryOf(conceptsPage(), "Checkout");
    expect(words(flow)).toContain("|How Checkout works.|Steps|1|checkout|src/api/routes.ts|2|Cart.total|src/shop/cart.ts|3|charge|src/shop/pay/card.ts|Design page|docs/shop.md#paying|");
    expect(hrefsIn(flow)).toEqual(["#/code?file=src/api/routes.ts&fn=checkout", "#/code?file=src/shop/cart.ts&fn=Cart.total", "#/code?file=src/shop/pay/card.ts&fn=charge", "#/code?file=docs/shop.md"]);
  });

  test("a rule's places have no number, a whole file opens as a file, and code that is gone says so and has no link", () => {
    seed();
    breakSome();
    const rule = entryOf(conceptsPage(), "One total");
    expect(words(rule)).toContain("|One total|broken|");
    expect(words(rule)).toContain("|refund is gone|");
    expect(words(rule)).toContain("|Places in the code|cart.ts|src/shop/cart.ts|refund|code is gone|src/shop/pay/refund.ts|");
    expect(rule).toContain("octicon-file-removed");
    expect(hrefsIn(rule)).toEqual(["#/code?file=src/shop/cart.ts"]);
  });

  test("a design page the graph does not hold is named without a link", () => {
    seed();
    db.run("UPDATE concepts SET design_page = 'docs/gone.md' WHERE name = 'Checkout'");
    const flow = entryOf(conceptsPage(), "Checkout");
    expect(words(flow)).toContain("|docs/gone.md|");
    expect(hrefsIn(flow)).toHaveLength(3);
  });

  test("a link into the code carries the repo and nothing this view has open", () => {
    seed();
    expect(hrefsIn(entryOf(conceptsPage("#/code/concepts?repo=shop&concept=Checkout&q=check"), "Checkout"))[0]).toBe("#/code?repo=shop&file=src/api/routes.ts&fn=checkout");
  });

  test("a search finds a concept by its name or its text", () => {
    seed();
    const shown = (q: string) => Array.from(conceptsPage(`#/code/concepts?q=${q}`).matchAll(/data-concept="([^"]+)"/g), (m) => m[1]);
    expect(shown("checkout+works")).toEqual(["Checkout"]);
    expect(shown("one+TOTAL")).toEqual(["One total"]);
    expect(words(conceptsPage("#/code/concepts?q=zzz"))).toContain("No concepts match “zzz”");
  });

  test("text from the graph is drawn as text", () => {
    concept("<b>Bold</b>", "rule", [["src/shop/cart.ts", ""]], undefined, '<img src="x" onerror="alert(1)">');
    const html = conceptsPage();
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;b&gt;Bold&lt;/b&gt;");
  });

  test("with none, says what a concept is and that the planner writes them", () => {
    const text = words(conceptsPage());
    expect(text).toContain("No concepts yet");
    expect(text).toContain("A concept is a flow");
    expect(text).toContain("The planner writes the concepts");
  });
});
