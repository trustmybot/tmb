// The Code page's Areas and Concepts: what each read answers from the graph, that neither starts a
// build, and what each view draws of nested and broken areas, flows, rules, code that is gone and none at all.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import path from "node:path";
import { upsertArea, upsertConcept } from "@trustmybot/code-graph";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CodeGraphView } from "../../../src/dashboard/graph/index.ts";
import { literalStart } from "../../../src/dashboard/graph/code-graph.ts";
import { commitFiles, gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { graphDashboard, heldRunner } from "./graph-dashboard.ts";
import { type HandGraph, type HandFile, insertGraph, LAYER } from "./graph-rows.ts";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const CODE = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code");
const { Areas, areaTree, percentOf } = await import(path.join(CODE, "AreasView.tsx"));
const { FileLevel } = await import(path.join(CODE, "FileLevel.tsx"));
const { FunctionLevel } = await import(path.join(CODE, "FunctionLevel.tsx"));
const { FolderListing } = await import(path.join(CODE, "FolderListing.tsx"));
const { stepsText } = await import(path.join(CODE, "PassingConcepts.tsx"));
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

/** How many queries `run` makes over the graph. */
function queriesOf(run: (view: CodeGraphView) => unknown): number {
  let count = 0;
  const counted = new Proxy(db, {
    get(target, key) {
      const value = Reflect.get(target, key, target) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (key === "query" || key === "prepare") count++;
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  run(new CodeGraphView(counted, LAYER));
  return count;
}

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

describe("the reads of the areas, the concepts and the search", () => {
  test("each make the same number of queries for 1 and for 30 areas and concepts", () => {
    const add = (i: number) => {
      area(`area ${i}`, ["src/shop", "src/shop/pay/*", "src/api/routes.ts"]);
      concept(`Concept ${i}`, "flow", [["src/shop/cart.ts", "Cart.total"], ["src/api/routes.ts", "checkout"]], "docs/shop.md#paying");
    };
    const counts = () => ({ areas: queriesOf((v) => v.areas()), concepts: queriesOf((v) => v.concepts()), search: queriesOf((v) => v.search("concept area")), map: queriesOf((v) => v.areaMap()), area: queriesOf((v) => v.area("area 1")), concept: queriesOf((v) => v.concept("Concept 1")) });
    add(1);
    const one = counts();
    for (let i = 2; i <= 30; i++) add(i);
    expect(read().concepts().concepts).toHaveLength(30);
    expect(counts()).toEqual(one);
  });
});

describe("the concepts that pass through a file or a function", () => {
  const CHECKOUT = { name: "Checkout", kind: "flow", status: "verified", of: 3 };
  const ONE_TOTAL = { name: "One total", kind: "rule", status: "verified", of: 2 };

  test("are those with an anchor on the file or in it, each once with its steps, in every read of the file", () => {
    seed();
    concept("Round trip", "flow", [["src/shop/cart.ts", "Cart.total"], ["src/api/routes.ts", "checkout"], ["src/shop/cart.ts", "Cart"]]);
    const cart = [{ ...CHECKOUT, steps: [2] }, { ...ONE_TOTAL, steps: [1] }, { name: "Round trip", kind: "flow", status: "verified", steps: [1, 3], of: 3 }];
    expect(read().file("src/shop/cart.ts")!.concepts).toEqual(cart);
    expect(read().files().files.find((f) => f.path === "src/shop/cart.ts")!.concepts).toEqual(cart);
    expect(read().tree("src/shop")!.children.find((c) => c.path === "src/shop/cart.ts")).toMatchObject({ concepts: cart });
    expect(read().file("tools/seed.sh")!.concepts).toEqual([]);
  });

  test("of a function are those that name it, with its file's beside them", () => {
    seed();
    const total = read().functionByName("src/shop/cart.ts", "Cart.total")!;
    expect(total.concepts).toEqual([{ ...CHECKOUT, steps: [2] }]);
    expect(total.fileConcepts.map((c) => c.name)).toEqual(["Checkout", "One total"]);
    expect(read().functionByName("src/shop/cart.ts", "Cart")!.concepts).toEqual([]);
  });

  test("keep one whose code is gone, with its state", () => {
    seed();
    breakSome();
    expect(read().file("src/shop/pay/refund.ts")!.concepts).toEqual([{ ...ONE_TOTAL, status: "broken", steps: [2] }]);
  });

  test("cost the same number of queries however many files the graph holds", () => {
    seed();
    const counts = () => [(v: CodeGraphView) => v.tree("src/shop"), (v: CodeGraphView) => v.files(), (v: CodeGraphView) => v.file("src/shop/cart.ts"), (v: CodeGraphView) => v.functionByName("src/shop/cart.ts", "Cart.total")].map(queriesOf);
    const before = counts();
    const more = Object.fromEntries(Array.from({ length: 40 }, (_, i): [string, HandFile] => [`src/shop/more${i}.ts`, { lang: "typescript", symbols: [{ name: `f${i}` }] }]));
    insertGraph(db, { files: { ...GRAPH.files, ...more } });
    expect(read().tree("src/shop")!.children).toHaveLength(42);
    expect(counts()).toEqual(before);
  });
});

describe("the Code graph view beside the code", () => {
  const page = (hash: string, element: unknown) => {
    at(hash);
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, element as never));
  };
  const filePage = (file: string) => {
    const hash = `#/code?file=${file}`;
    const html = page(hash, createElement(FileLevel, { data: { ...read().file(file)!, ...BASE } }));
    return /<p data-file-summary[^]*?<\/p>/.exec(html)![0];
  };
  const functionPage = (file: string, fn: string) => page(`#/code?file=${file}&fn=${fn}`, createElement(FunctionLevel, { data: { ...read().functionByName(file, fn)!, ...BASE } }));
  const sentence = (html: string) => textOf(html, "").replaceAll(/\s+/g, " ").trim();

  test("opens a file's page with its areas and concepts, each linked, and names no concept when there is none", () => {
    seed();
    breakSome();
    const cart = filePage("src/shop/cart.ts");
    expect(sentence(cart)).toBe("1 function in this file (typescript), in the area shop (Search in shop), in the concepts One total (rule, broken), Checkout (flow).");
    expect(hrefsIn(cart)).toEqual(["#/code/areas?area=shop", "#/code?file=src/shop/cart.ts&area=shop", "#/code/concepts?concept=One+total", "#/code/concepts?concept=Checkout"]);
    expect(sentence(filePage("tools/seed.sh"))).toBe("0 functions in this file.");
  });

  test("names a function's areas in its panel, each with the link that searches in it and keeps the function open", () => {
    seed();
    const total = functionPage("src/shop/cart.ts", "Cart.total");
    expect(words(total)).toContain("|Areas:|shop|Search in shop|");
    expect(hrefsIn(total)).toEqual(expect.arrayContaining(["#/code/areas?area=shop", "#/code?file=src/shop/cart.ts&fn=Cart.total&area=shop"]));
  });

  test("lists a function's concepts, and its file's apart only when they differ", () => {
    seed();
    const total = functionPage("src/shop/cart.ts", "Cart.total");
    expect(words(total)).toContain("|Concepts:|Flow|Checkout|step 2 of 3|Concepts of its file:|Flow|Checkout|step 2 of 3|Rule|One total|");
    expect(hrefsIn(total)).toContain("#/code/concepts?concept=One+total");
    expect(functionPage("src/shop/pay/card.ts", "charge")).not.toContain("Concepts of its file");
    expect(words(functionPage("src/shop/cart.ts", "Cart"))).toContain("|Concepts: none|Concepts of its file:|");
  });

  test("counts a file's concepts beside its area in the folder listing, and links the area", () => {
    seed();
    const html = page("#/code?dir=src/shop", createElement(FolderListing, { data: { ...read().tree("src/shop")!, ...BASE }, repo: null }));
    const cart = partOf(html, 'data-path="src/shop/cart.ts"', 'data-path="');
    expect(words(cart)).toContain("|shop|2 concepts|");
    expect(cart).toContain("Flow: Checkout, step 2 of 3\nRule: One total");
    expect(hrefsIn(cart)).toContain("#/code/areas?area=shop");
  });

  test("writes a flow's steps as numbers and runs", () => {
    const text = (...steps: number[]) => stepsText({ name: "x", kind: "flow", status: "verified", steps, of: 9 });
    expect([text(5), text(2, 3), text(3, 4, 5, 6), text(1, 3, 4, 5, 9)]).toEqual(["step 5 of 9", "steps 2 and 3 of 9", "steps 3 to 6 of 9", "steps 1, 3 to 5 and 9 of 9"]);
    expect(stepsText({ name: "x", kind: "rule", status: "verified", steps: [1], of: 2 })).toBeNull();
  });

  test("draws a concept's name as text", () => {
    concept("<b>Bold</b>", "rule", [["src/shop/cart.ts", "Cart.total"]]);
    for (const html of [filePage("src/shop/cart.ts"), functionPage("src/shop/cart.ts", "Cart.total")]) {
      expect(html).not.toContain("<b>Bold");
      expect(html).toContain("&lt;b&gt;Bold&lt;/b&gt;");
    }
  });
});

describe("the routes", () => {
  const READS = ["areas", "concepts", "area-map", "area?name=shop", "concept?name=Checkout"];

  test("of one area and one concept answer an unknown name with a 404 and the closest names, or every name", async () => {
    seed();
    const { get } = graphDashboard(record, heldRunner().runner);
    const answerOf = async (route: string) => {
      const answer = await get(`/api/graph/${route}`);
      return [answer.status, await answer.json()];
    };
    expect(await answerOf("area?name=shp")).toEqual([404, expect.objectContaining({ error: "not_found", areas: ["shop"] })]);
    expect(await answerOf("area")).toEqual([404, expect.objectContaining({ areas: expect.arrayContaining(["api", "payments", "shop"]) })]);
    expect(await answerOf("concept?name=Chekout")).toEqual([404, expect.objectContaining({ error: "not_found", concepts: ["Checkout"] })]);
    expect(await answerOf("concept?name=Nothing")).toEqual([404, expect.objectContaining({ concepts: expect.arrayContaining(["Checkout", "One total"]) })]);
  });

  test("answer a graph behind the base branch as it is and start no build", async () => {
    seed();
    commitFiles(record.dir, { "b.txt": "b\n" }, "second");
    const { runner, calls } = heldRunner();
    const { get, buildsNow } = graphDashboard(record, runner);
    for (const route of READS) {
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
    for (const route of READS) {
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
    expect(hrefsIn(areaOf(html, "shop"))).toEqual(["#/code?area=shop", "#/code?dir=src/shop", "#/code/areas?area=payments", "#/code/concepts?concept=Checkout", "#/code/concepts?concept=One+total"]);
    const payments = words(areaOf(html, "payments"));
    expect(payments).toContain("|Excludes|src/shop/pay/refund.ts|");
    expect(payments).toContain("|Flow|Checkout|");
    expect(hrefsIn(areaOf(html, "api")).slice(0, 3)).toEqual(["#/code?area=api", "#/code?file=src/api/routes.ts", "#/code?dir=src"]);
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
    const result = upsertArea(db, PLANNER, { name: "totals", purpose: "Totals.", include: [], exclude: [], symbols: [{ path: "src/shop/cart.ts", qualifiedName: "Cart.total" }] }, commit);
    expect(result).toHaveProperty("area");
    expect(hrefsIn(areaOf(areasPage(), "totals"))).toContain("#/code?file=src/shop/cart.ts&fn=Cart.total");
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

  test("a search finds a concept by any word of its name, its text or its steps", () => {
    seed();
    const shown = (q: string) => Array.from(conceptsPage(`#/code/concepts?q=${q}`).matchAll(/data-concept="([^"]+)"/g), (m) => m[1]);
    expect(shown("checkout+works")).toEqual(["Checkout"]);
    expect(shown("one+TOTAL")).toEqual(["Checkout", "One total"]);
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
