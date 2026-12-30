// The Code Graph's areas and concepts: what each read answers from the graph, which of them start a build,
// and what the map, an area and a concept draw, broken ones, code that is gone and none at all included.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import path from "node:path";
import { upsertArea, upsertConcept } from "@trustmybot/code-graph";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PassingConcept } from "../../../src/dashboard/answers/index.ts";
import { CodeGraphView } from "../../../src/dashboard/graph/index.ts";
import { literalStart } from "../../../src/dashboard/graph/code-graph.ts";
import { commitFiles, gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { graphDashboard, heldRunner } from "./graph-dashboard.ts";
import { type HandGraph, type HandFile, insertGraph, LAYER } from "./graph-rows.ts";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const CODE = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code");
const { MapLevel } = await import(path.join(CODE, "MapLevel.tsx"));
const { layoutMap } = await import(path.join(CODE, "mapLayout.ts"));
const { AreaLevel } = await import(path.join(CODE, "AreaLevel.tsx"));
const { ConceptLevel } = await import(path.join(CODE, "ConceptLevel.tsx"));
const { DepGraph } = await import(path.join(CODE, "DepGraph.tsx"));
const { FileLevel } = await import(path.join(CODE, "FileLevel.tsx"));
const { FunctionLevel } = await import(path.join(CODE, "FunctionLevel.tsx"));
const { FolderListing } = await import(path.join(CODE, "FolderListing.tsx"));
const { stepsText } = await import(path.join(CODE, "PassingConcepts.tsx"));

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
const mapPage = (data: object = read().areaMap()) => {
  at("#/code");
  return renderToStaticMarkup(createElement(MapLevel, { data: { ...data, ...BASE } }));
};
const areaPage = (name: string, more = "", data: object = read().area(name)) => {
  at(`#/code?area=${name}${more}`);
  const client = new QueryClient();
  for (const { name: one } of read().areas().areas) client.setQueryData([`graph/area?name=${one}`], { ...read().area(one), ...BASE });
  for (const { name: one } of read().concepts().concepts) client.setQueryData([`graph/concept?${new URLSearchParams({ name: one })}`], { ...read().concept(one), ...BASE });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(AreaLevel, { data: { ...data, ...BASE } })));
};
const conceptPage = (name: string, params = `concept=${name}`) => {
  at(`#/code?${params}`);
  return renderToStaticMarkup(createElement(ConceptLevel, { data: { ...read().concept(name), ...BASE } }));
};
/** What is drawn alone, without what only a screen reader reads. */
const seen = (html: string) => words(html.replaceAll(/<span class="sr-only">[^<]*<\/span>/g, ""));
/** Each dotted box of a concept's steps: what holds them, by kind, name and full path, and what its rows show. */
const stepBoxesIn = (html: string) =>
  html.split('data-holder="').slice(1).map((box) => {
    const [kind, title, name] = [/^\w+/, /<h4 title="([^"]*)"/, /data-holder-name="true"[^>]*>([^<]*)</].map((part) => { const found = part.exec(box)!; return found[1] ?? found[0]; });
    return { kind, title, name, rows: Array.from(box.matchAll(/<(a|div) [^>]*data-box="step"[^]*?<\/\1>/g), ([row]) => seen(row).replaceAll(/^\||\|$/g, "")) };
  });
const legendOf = (html: string) => /<ul [^>]*data-legend[^]*?<\/ul>/.exec(html)![0];
const words = (html: string) => textOf(html, "|").replaceAll(/\|+/g, "|").replaceAll("&lt;", "<");
/** The markup of the entry that starts with `mark`, up to the next `next`. */
const partOf = (html: string, mark: string, next: string) => html.slice(html.indexOf(mark)).split(next, 2)[next.startsWith(mark.slice(0, 5)) ? 1 : 0] ?? "";
/** The markup of the element of `tag` that `mark` labels. */
const labelled = (html: string, tag: string, mark: string) => new RegExp(`<${tag}[^>]*aria-label="${mark}"[^]*?</${tag}>`).exec(html)?.[0] ?? "";
const panelOf = (html: string) => /<aside[^]*<\/aside>/.exec(html)![0];
const canvasOf = (html: string) => html.slice(0, html.indexOf("<aside"));
/** One side's column, up to the next one. */
const columnOf = (html: string, side: "Used by" | "Uses") => canvasOf(html).split(`aria-label="${side}"`)[1]!.split(side === "Used by" ? 'aria-label="Uses"' : "data-focus")[0]!;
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
  const CHECKOUT: Omit<PassingConcept, "steps"> = { name: "Checkout", kind: "flow", status: "verified", of: 3 };
  const ONE_TOTAL: Omit<PassingConcept, "steps"> = { name: "One total", kind: "rule", status: "verified", of: 2 };

  test("are those with an anchor on the file or in it, each once with its steps, in every read of the file", () => {
    seed();
    concept("Round trip", "flow", [["src/shop/cart.ts", "Cart.total"], ["src/api/routes.ts", "checkout"], ["src/shop/cart.ts", "Cart"]]);
    const cart: PassingConcept[] = [{ ...CHECKOUT, steps: [2] }, { ...ONE_TOTAL, steps: [1] }, { name: "Round trip", kind: "flow", status: "verified", steps: [1, 3], of: 3 }];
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
    expect(sentence(cart)).toBe("1 function in this file (typescript), in the area shop (Search in shop), in the concepts One total (rule), Checkout (flow). Show its folder in Files");
    expect(hrefsIn(cart)).toEqual(["#/code?area=shop", "#/code?file=src/shop/cart.ts&in=shop", "#/code?concept=One+total", "#/code?concept=Checkout", "#/code/files?dir=src/shop"]);
    expect(sentence(filePage("tools/seed.sh"))).toBe("0 functions in this file. Show its folder in Files");
  });

  test("names a function's areas in its panel, each with the link that searches in it and keeps the function open", () => {
    seed();
    const total = functionPage("src/shop/cart.ts", "Cart.total");
    expect(words(total)).toContain("|Areas:|shop|Search in shop|");
    expect(hrefsIn(total)).toEqual(expect.arrayContaining(["#/code?area=shop", "#/code?file=src/shop/cart.ts&fn=Cart.total&in=shop"]));
  });

  test("lists a function's concepts, and its file's apart only when they differ", () => {
    seed();
    const total = functionPage("src/shop/cart.ts", "Cart.total");
    expect(words(total)).toContain("|Concepts:|Flow|Checkout|step 2 of 3|Concepts of its file:|Flow|Checkout|step 2 of 3|Rule|One total|");
    expect(hrefsIn(total)).toContain("#/code?concept=One+total");
    expect(functionPage("src/shop/pay/card.ts", "charge")).not.toContain("Concepts of its file");
    expect(words(functionPage("src/shop/cart.ts", "Cart"))).toContain("|Concepts: none|Concepts of its file:|");
  });

  test("counts a file's concepts beside its area in the folder listing, and links the area", () => {
    seed();
    const html = page("#/code/files?dir=src/shop", createElement(FolderListing, { data: { ...read().tree("src/shop")!, ...BASE }, repo: null }));
    const cart = partOf(html, 'data-path="src/shop/cart.ts"', 'data-path="');
    expect(words(cart)).toContain("|shop|2 concepts|");
    expect(cart).toContain("Flow: Checkout, step 2 of 3\nRule: One total");
    expect(hrefsIn(cart)).toContain("#/code?area=shop");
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
  const READS = ["areas", "area?name=shop", "concept?name=Checkout"];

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

  test("the map, where the page opens, answers the graph as it is and starts the build that brings it up to date", async () => {
    seed();
    commitFiles(record.dir, { "b.txt": "b\n" }, "second");
    const { runner, nextStart } = heldRunner();
    const { get } = graphDashboard(record, runner);
    const started = nextStart();
    expect(await (await get("/api/graph/area-map")).json()).toMatchObject({ commit, testFiles: 0 });
    await started;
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

/** The map's data with these areas and links. */
const mapOf = (names: string[], links: [from: string, to: string, calls: number, imports: number][] = [], rest: object = {}) => ({
  areas: names.map((name) => ({ name, purpose: `What ${name} does.`, files: 2, status: "ok", concepts: 1 })),
  links: links.map(([from, to, calls, imports]) => ({ from, to, calls, imports })),
  testFiles: 0,
  unplaced: 0,
  toUpdate: { areas: [], concepts: [] },
  ...rest,
});
const noteOf = (html: string) => textOf(/<p data-map-note[^]*?<\/p>/.exec(html)![0], " ").replaceAll(/\s+/g, " ").trim();

describe("the map of the areas", () => {
  test("shows the top areas as cards that open them, with name, purpose, files and concepts, and no state on them", () => {
    seed();
    breakSome();
    const html = mapPage();
    const cards = Array.from(html.matchAll(/<a [^>]*data-area-card="([^"]+)"[^]*?<\/a>/g));
    expect(cards.map((card) => [card[1], words(card[0]).replaceAll(/^\||\|$/g, "")])).toEqual([["api", "api|What api does.|1 file|1 concept"], ["shop", "shop|What shop does.|3 files|2 concepts"]]);
    expect(cards.map((card) => hrefsIn(card[0])[0])).toEqual(["#/code?area=api", "#/code?area=shop"]);
    expect(html).not.toContain("broken");
  });

  test("draws a link between two areas with its arrow, dashed when it is imports alone, and says the same in the panel", () => {
    const html = mapPage(mapOf(["web", "core", "docs"], [["web", "core", 9, 2], ["core", "web", 0, 1]]));
    const drawn = Array.from(html.matchAll(/<path data-from="(\w+)" data-to="(\w+)"[^>]*>/g));
    expect(drawn.map((link) => [link[1], link[2], link[0].includes("stroke-dasharray")])).toEqual([["web", "core", false], ["core", "web", true]]);
    for (const link of drawn) expect(link[0]).toContain("marker-end");
    expect(words(panelOf(html))).toContain("|web|Uses core|core|Uses web|docs|Uses no other area|");
    expect(words(html)).toContain("|Calls and imports|Imports only|");
  });

  test("tells in one line the test files left out, and the files in no area only when there are any, and nothing of what needs an update", () => {
    expect(noteOf(mapPage(mapOf(["web"], [], { testFiles: 1036 })))).toBe("1,036 test files are left out.");
    const html = mapPage(mapOf(["web"], [], { testFiles: 1, unplaced: 2, toUpdate: { areas: ["web"], concepts: ["Paging"] } }));
    expect(noteOf(html)).toBe("1 test file is left out. 2 files are in no area.");
    expect(html).not.toMatch(/octicon-alert|an update/);
  });

  test("with no area written, says what an area is, who writes them, and links to Files", () => {
    const html = mapPage();
    for (const text of ["No areas yet", "An area is a named part of the code", "The planner writes the areas"]) expect(words(html)).toContain(text);
    expect(hrefsIn(html)).toEqual(["#/code/files"]);
  });

  test("places the areas so that the heaviest links point right, in at most four columns, no two in one place", () => {
    const names = ["shared", "engine", "syncer", "cli", "build", "docs", "a", "b"];
    const links = ([["cli", "engine", 9], ["cli", "syncer", 3], ["syncer", "engine", 8], ["engine", "shared", 5], ["engine", "build", 1], ["build", "cli", 4], ["shared", "a", 2], ["a", "b", 2]] as const).map(([from, to, calls]) => ({ from, to, calls, imports: 0 }));
    const { at: places, width, height } = layoutMap(names, links) as { at: Map<string, { x: number; y: number }>; width: number; height: number };
    const against = links.filter(({ from, to }) => places.get(from)!.x > places.get(to)!.x);
    expect(against.map(({ from, to }) => [from, to])).toEqual([["engine", "build"]]);
    expect(new Set([...places.values()].map(({ x }) => x)).size).toBeLessThanOrEqual(4);
    expect(new Set([...places.values()].map(({ x, y }) => `${x},${y}`)).size).toBe(names.length);
    for (const { x, y } of places.values()) expect(x >= 0 && y >= 0 && x < width && y < height).toBe(true);
  });

  test("narrows its cards and gaps to the room it has, no further than its words can be read", () => {
    const names = ["a", "b", "c", "d"];
    const links = [["a", "b"], ["b", "c"], ["c", "d"]].map(([from, to]) => ({ from, to, calls: 1, imports: 0 }));
    const inRoom = (room?: number) => layoutMap(names, links, room) as { width: number; cardWidth: number; columnGap: number };
    const [full, least] = [inRoom(), inRoom(0)];
    expect(inRoom(full.width)).toEqual(full);
    for (const room of [full.width - 1, least.width + 1, 1004]) {
      const fitted = inRoom(room);
      expect(fitted.width).toBeLessThanOrEqual(room);
      expect(fitted.cardWidth < full.cardWidth && fitted.cardWidth >= least.cardWidth && fitted.columnGap >= least.columnGap).toBe(true);
    }
    expect(inRoom(least.width - 1)).toEqual(least);
  });
});

const totalFunctionPage = () => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(FunctionLevel, { data: { ...read().functionByName("src/shop/cart.ts", "Cart.total")!, ...BASE } })));

/** A project of two languages, whose concept has a step of each and whose first step a Go function calls. */
function twoLanguages(): void {
  insertGraph(db, {
    files: {
      ...GRAPH.files,
      "src/shop/cart.py": { lang: "python", symbols: [{ name: "Cart", kind: "type", signature: "class Cart(Struct):" }, { name: "Cart.total", kind: "field", parent: "Cart", signature: "total: int = 0" }] },
      "src/api/main.go": { lang: "go", symbols: [{ name: "Shape", kind: "type", signature: "type Shape interface { Area() int }" }, { name: "main", signature: "func main()" }] },
      "src/api/seed.ts": { lang: "typescript", symbols: [{ name: "Seed.rows", kind: "field", signature: "rows = []" }, { name: "crate_gone", signature: "trigger crate_gone", lang: "sql" }] },
    },
    edges: [{ from: "src/api/main.go:main", to: "src/shop/cart.py:Cart", kind: "instantiates" }],
  });
  area("shop", ["src/shop"]);
  concept("Cart", "rule", [["src/shop/cart.py", "Cart"], ["src/shop/cart.py", "Cart.total"]]);
  concept("Seeds", "flow", [["src/shop/cart.py", "Cart.total"], ["src/api/seed.ts", "Seed.rows"], ["src/api/seed.ts", "crate_gone"], ["src/api/routes.ts", ""]]);
}

/** The icons drawn in some markup, by the class octicons gives them. */
const iconsIn = (html: string) => new Set(Array.from(html.matchAll(/octicon octicon-([\w-]+)/g), (icon) => icon[1]!));

describe("the legend of the icons", () => {
  const TIPS = ["A part of the project and its files.", "One thing the code does: a flow (steps in order) or a rule (what always holds)."];
  const entriesOf = (html: string) => legendOf(html).split("<li>").slice(1).map((entry) => textOf(entry.replace(/<div [^>]*role="tooltip"[^]*?<\/div>/, "")));

  test("names an area and a concept alone in the map, a file and an area with no concept open", () => {
    seed();
    for (const html of [mapPage(), mapPage(mapOf([])), areaPage("tests")]) expect(entriesOf(html)).toEqual(["Area", "Concept"]);
  });

  test("names beside them the kinds of the boxes in view, each once, those that share an icon together, in one order", () => {
    twoLanguages();
    expect(entriesOf(conceptPage("Cart"))).toEqual(["Area", "Concept", "Rule", "Class", "Function", "Attribute", "File"]);
    expect(entriesOf(conceptPage("Seeds"))).toEqual(["Area", "Concept", "Flow", "Trigger", "Attribute, Property", "File", "Folder"]);
    expect(entriesOf(areaPage("shop"))).toEqual(["Area", "Concept", "Files in no area", "Flow", "Rule"]);
    expect(entriesOf(areaPage("shop", "&open=concept:Cart"))).toEqual(["Area", "Concept", "Files in no area", "Flow", "Rule", "Class", "Attribute", "File"]);
  });

  test("holds every icon the boxes of a concept and its steps draw, and no other", () => {
    twoLanguages();
    for (const name of ["Cart", "Seeds"]) {
      const html = conceptPage(name);
      const boxes = iconsIn(canvasOf(html).split("</header>")[1]!);
      expect(iconsIn(legendOf(html))).toEqual(new Set([...boxes, "stack", "note"]));
    }
  });

  test("names the box of the files in no area, with its icon, only while one stands beside the area", () => {
    seed();
    const none = [{ area: null, calls: 1, imports: 0, files: [] }];
    const shop = { ...read().area("shop"), usedBy: [], uses: [] };
    for (const beside of [{ usedBy: none }, { uses: none }, { usedBy: none, uses: none }]) {
      const html = areaPage("shop", "", { ...shop, ...beside });
      expect(entriesOf(html)).toEqual(["Area", "Concept", "Files in no area", "Rule"]);
      expect(iconsIn(legendOf(html))).toContain("circle-slash");
    }
    const without = areaPage("shop", "", { ...shop, uses: [{ ...none[0], area: "api" }] });
    expect(entriesOf(without)).toEqual(["Area", "Concept", "Rule"]);
    expect(iconsIn(legendOf(without))).not.toContain("circle-slash");
  });

  test("tells what an area and a concept are as the description of their words, which take focus, and nothing in the line", () => {
    seed();
    for (const html of [mapPage(), areaPage("shop"), conceptPage("Checkout"), totalFunctionPage()]) {
      const legend = legendOf(html);
      const described = Array.from(legend.matchAll(/<button type="button" class="[^"]*" aria-describedby="([^"]+)"/g), ([, id]) => id!);
      expect(described.map((id) => textOf(legend.split(`id="${id}"`)[1]!.split("</div>")[0]!.replace(/^[^>]*>/, "")))).toEqual(TIPS);
      expect(legend).not.toMatch(/underline|decoration-/);
      expect(html).toMatch(/<\/h2><ul role="list" aria-label="Icons"/);
    }
  });

  test("draws an area and a concept each with its own icon, hidden from a screen reader", () => {
    const legend = legendOf(mapPage(mapOf([])));
    expect(Array.from(legend.matchAll(/<svg (?=[^>]*aria-hidden="true")[^>]*octicon octicon-([\w-]+)[^]*?<\/svg><span[^>]*>(\w+)</g), ([, icon, word]) => [icon, word])).toEqual([["stack", "Area"], ["note", "Concept"]]);
  });

  test("puts the words on one baseline, with or without an icon", () => {
    seed();
    const legend = legendOf(conceptPage("Checkout"));
    expect(legend).toMatch(/^<ul [^>]*\bitems-baseline\b/);
    expect(legend.match(/<svg/g)).toHaveLength(legend.match(/<\/svg><span class="self-baseline">/g)!.length);
  });

  test("comes before the Area Graph's legend of its lines", () => {
    const html = mapPage(mapOf(["web", "core"], [["web", "core", 9, 2]]));
    expect(html.indexOf("data-legend")).toBeLessThan(html.indexOf('aria-label="Edge kinds"'));
    expect(html).toContain('aria-label="Edge kinds"');
  });
});

describe("the title over a graph", () => {
  const titleOf = (html: string) => /<header data-tour="code-graph"[^]*?<h2[^>]*>([^<]*)<\/h2>/.exec(html)![1]!;

  test("is Area Graph on the map, inside an area and on a concept", () => {
    seed();
    expect([mapPage(), areaPage("shop"), conceptPage("Checkout")].map(titleOf)).toEqual(["Area Graph", "Area Graph", "Area Graph"]);
  });

  test("is Dependency Graph on a file and on a function", () => {
    seed();
    at("#/code?file=src/shop/cart.ts");
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    client.setQueryData(["graph/files?"], { ...read().files(), ...BASE });
    const file = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(DepGraph, { focus: "src/shop/cart.ts", repo: null })));
    expect([file, totalFunctionPage()].map(titleOf)).toEqual(["Dependency Graph", "Dependency Graph"]);
  });
});

describe("a count of concepts", () => {
  const countsIn = (html: string) => Array.from(html.matchAll(/<svg (?=[^>]*aria-hidden="true")[^>]*octicon octicon-note[^]*?<\/svg>([^<]*)<\/span>/g), ([, count]) => count);

  test("carries the note icon on an area's card in the map, on the open area's card and on a smaller area's box", () => {
    seed();
    expect(countsIn(mapPage())).toEqual(["1 concept", "2 concepts"]);
    const html = areaPage("shop");
    expect(countsIn(html.split("data-stats")[1]!.split("</div>")[0]!)).toEqual(["2 concepts"]);
    expect(countsIn(labelled(html, "section", "Inside shop"))).toEqual(["1 concept"]);
  });
});

describe("the word for a piece of code", () => {
  const fileOf = (path: string) => read().file(path)!.symbols.map(({ qualifiedName, word }) => [qualifiedName, word]);
  const ENTRY = (word: string, qualifiedName: string) => expect.objectContaining({ word, qualifiedName });

  test("is that of its own language in every read of it", () => {
    twoLanguages();
    expect(fileOf("src/shop/cart.py")).toEqual([["Cart", "Class"]]);
    expect(fileOf("src/api/seed.ts")).toEqual([["crate_gone", "Trigger"]]);
    expect(read().concept("Seeds").steps.map(({ word }) => word)).toEqual(["Attribute", "Property", "Trigger", null]);
    expect(read().concept("Cart").usedBy).toEqual([ENTRY("Function", "main")]);
    expect(read().functionByName("src/shop/cart.py", "Cart")).toMatchObject({ word: "Class", callers: [ENTRY("Function", "main")] });
    expect(read().functionByName("src/api/main.go", "main")!.callees).toEqual([ENTRY("Class", "Cart")]);
    expect(read().search("shape").hits).toEqual([ENTRY("Interface", "Shape")]);
  });

  test("is File for a caller at a file's top level", () => {
    insertGraph(db, { files: GRAPH.files, edges: [{ from: "src/api/routes.ts", to: "src/shop/pay/card.ts:charge" }] });
    expect(read().functionByName("src/shop/pay/card.ts", "charge")!.callers).toMatchObject([{ id: null, word: "File" }]);
  });

  test("shows in the boxes' names and tips, a function's card and panel, and a file's table", () => {
    twoLanguages();
    const functionHtml = (file: string, fn: string) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(FunctionLevel, { data: { ...read().functionByName(file, fn)!, ...BASE } })));
    const html = functionHtml("src/api/main.go", "main");
    expect(columnOf(html, "Uses")).toContain('title="Class: Cart · src/shop/cart.py · called at 1"');
    expect(words(columnOf(html, "Uses"))).toContain("|Class: |Cart|");
    const card = functionHtml("src/shop/cart.py", "Cart");
    expect(words(canvasOf(card).split("data-focus")[1]!)).toContain("|Class|Cart|");
    expect(words(panelOf(card))).toContain("|Cart|Class in |src/shop/cart.py|");
    expect(conceptPage("Cart")).toContain('title="Attribute: Cart.total in src/shop/cart.py"');
    at("#/code?file=src/shop/cart.py");
    const table = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(FileLevel, { data: { ...read().file("src/shop/cart.py")!, ...BASE } })));
    expect(words(table.split("Functions and types")[1]!)).toContain("|Class|");
  });
});

describe("an area in the graph", () => {
  const link = (name: string | null, calls: number, imports: number, files: number[] = []) => ({ area: name, calls, imports, files });
  const partNamed = (html: string, label: string) => labelled(html, "section", label);
  /** Each box of the column called `title`: what it says, and where it leads. */
  const boxesIn = (html: string, title: string) => Array.from(partNamed(html, title).matchAll(/<(a|div) [^>]*data-box[^]*?<\/\1>/g), (box) => [words(box[0]).replaceAll(/^\||\|$/g, ""), hrefsIn(box[0])[0] ?? null]);
  /** Each heading of the column called `title` over its concepts of one kind: what it says, and whether it has an icon. */
  const headingsIn = (html: string, title: string) => Array.from(partNamed(html, title).matchAll(/<h4[^]*?<\/h4>/g), ([heading]) => [words(heading).replaceAll(/^\||\|$/g, ""), heading.includes("<svg")]);
  const coverageIn = (html: string, title: string) => {
    const line = /<p data-coverage[^]*?<\/p>/.exec(partNamed(html, title))![0];
    return [textOf(line, "").trim(), hrefsIn(line)[0] ?? null];
  };

  test("stands under the areas that use it and over those it uses, with calls and imports in words; no area is no link", () => {
    seed();
    const html = areaPage("shop", "", { ...read().area("shop"), usedBy: [link(null, 1, 0), link("api", 812, 30)], uses: [link("core", 0, 1)] });
    const canvas = canvasOf(html);
    expect(words(partNamed(canvas, "Used by"))).toContain("|Used by|· 1 area|Files in no area|1 call|api|812 calls, 30 imports|");
    expect(hrefsIn(partNamed(canvas, "Used by"))).toEqual(["#/code?area=api"]);
    expect(words(partNamed(canvas, "Uses"))).toContain("|Uses|· 1 area|core|1 import|");
    expect(words(canvas)).toContain("|Area|shop|What shop does.|3 files|2 concepts|");
    expect(Array.from(canvas.matchAll(/data-link="(\w+)"/g), (m) => m[1])).toEqual(["usedBy", "usedBy", "uses", "inside"]);
  });

  test("a neighbour's link names it alone: the area before it and the boxes open in that are gone", () => {
    seed();
    const html = areaPage("shop", "&open=payments%0Aconcept:Checkout&q=x", { ...read().area("shop"), usedBy: [link("api", 1, 0)], uses: [link("api", 1, 0)] });
    for (const side of ["Used by", "Uses"]) expect(hrefsIn(partNamed(html, side))).toEqual(["#/code?area=api"]);
  });

  test("holds to the right its smaller areas and, under them, the concepts in none, their kind told once by a heading and in each name, and no folder or file", () => {
    seed();
    const html = areaPage("shop");
    expect(words(partNamed(html, "Inside shop"))).toContain("|Inside shop|· 1 smaller area, 1 concept|");
    expect(boxesIn(html, "Inside shop")).toEqual([
      ["Area: |payments|1 concept", "#/code?area=shop&open=payments"],
      ["Rule: |One total", "#/code?area=shop&open=concept:One+total"],
    ]);
    expect(words(partNamed(html, "Inside shop"))).toContain("|Rules|1|");
    expect(headingsIn(html, "Inside shop")).toEqual([["Rules|1", true]]);
    expect(partNamed(html, "Inside shop")).toContain('<span class="sr-only">Rule: </span>');
    for (const icon of ["octicon-stack", "octicon-law"]) expect(partNamed(html, "Inside shop")).toContain(icon);
    for (const hidden of ["cart.ts", "refund.ts", "card.ts", "Folder"]) expect(html.split("</header>")[1]).not.toContain(hidden);
  });

  test("a concept's name takes up to two lines, with no text of it in the box", () => {
    seed();
    const box = partNamed(areaPage("shop"), "Inside shop");
    expect(box).toMatch(/<span data-name="true" class="line-clamp-2 [^"]*whitespace-normal[^"]*">One total</);
    expect(box).not.toContain("How One total works.");
  });

  test("a smaller area opens to its concepts, says that it is open, and closes by a second press", () => {
    seed();
    const html = areaPage("shop", "&open=payments");
    expect(boxesIn(html, "Inside shop")[0]).toEqual(["Area: |payments|1 concept|Open", "#/code?area=shop"]);
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(boxesIn(html, "Inside payments")).toEqual([["Flow: |Checkout", "#/code?area=shop&open=payments\nconcept:Checkout"]]);
    expect(words(panelOf(html))).toContain("|payments|");
    expect(words(panelOf(html))).toContain("|What payments does.|");
  });

  test("a flow opens to its numbered steps, each opening its function with the boxes kept, in a dotted box named after their file", () => {
    seed();
    const html = areaPage("shop", "&open=payments%0Aconcept:Checkout");
    const open = "#/code?area=shop&open=payments\nconcept:Checkout";
    expect(boxesIn(html, "Steps of Checkout")).toEqual([
      ["1|Function: |checkout| in src/api/routes.ts", `${open}&file=src/api/routes.ts&fn=checkout`],
      ["2|Method: |Cart.total| in src/shop/cart.ts", `${open}&file=src/shop/cart.ts&fn=Cart.total`],
      ["3|Function: |charge| in src/shop/pay/card.ts", `${open}&file=src/shop/pay/card.ts&fn=charge`],
    ]);
    const column = partNamed(html, "Steps of Checkout");
    expect(stepBoxesIn(column)).toEqual([
      { kind: "file", title: "src/api/routes.ts", name: "routes.ts", rows: ["1|checkout"] },
      { kind: "file", title: "src/shop/cart.ts", name: "cart.ts", rows: ["2|Cart.total"] },
      { kind: "file", title: "src/shop/pay/card.ts", name: "card.ts", rows: ["3|charge"] },
    ]);
    expect(column).toContain('title="Method: Cart.total in src/shop/cart.ts"');
    expect(words(column)).toContain("|Steps of Checkout|· 3 steps|");
    expect(column.slice(0, column.indexOf(">"))).not.toContain("border-dashed");
    expect(column).not.toContain("data-connections");
    const link = /<a data-connections[^]*?<\/a>/.exec(panelOf(html))![0];
    expect(hrefsIn(link)).toEqual([`${open}&concept=Checkout`]);
  });

  test("a rule opens to its places with no number, a whole file and code that is gone told in words", () => {
    seed();
    breakSome();
    const html = areaPage("shop", "&open=concept:One+total");
    expect(boxesIn(html, "Places of One total")).toEqual([["File: |cart.ts|, src/shop/cart.ts", "#/code?area=shop&open=concept:One+total&file=src/shop/cart.ts"], ["Code: |refund| in src/shop/pay/refund.ts|code is gone", null]]);
    expect(partNamed(html, "Places of One total")).toContain("octicon-file-code");
    expect(stepBoxesIn(partNamed(html, "Places of One total"))).toEqual([
      { kind: "folder", title: "src/shop", name: "shop", rows: ["cart.ts"] },
      { kind: "file", title: "src/shop/pay/refund.ts", name: "refund.ts", rows: ["refund|code is gone"] },
    ]);
  });

  test("a variable among a concept's steps is told as one", () => {
    insertGraph(db, { files: { ...GRAPH.files, "src/shop/rate.ts": { lang: "typescript", symbols: [{ name: "RATE", kind: "global_variable" }] } } });
    area("shop", ["src/shop"]);
    concept("Rate", "rule", [["src/shop/rate.ts", "RATE"]]);
    expect(boxesIn(areaPage("shop", "&open=concept:Rate"), "Places of Rate").map(([told]) => told)).toEqual(["Variable: |RATE| in src/shop/rate.ts"]);
  });

  test("the panel explains the open concept by its text, state and areas, with the way to its connections", () => {
    seed();
    breakSome();
    const panel = panelOf(areaPage("shop", "&open=concept:One+total"));
    expect(words(panel)).toContain("|One total|broken|refund is gone|How One total works.|Show connections|Areas:|shop|");
  });

  test("the panel of an area gives its purpose, state and figures, and lists or filters nothing it holds", () => {
    seed();
    const panel = panelOf(areaPage("shop"));
    expect(words(panel)).toContain("|What shop does.|Search in shop|2|Concepts|3|Files|1|Smaller areas|");
    expect(panel).not.toMatch(/<ul|<input/);
    for (const held of ["Checkout", "One total", "payments", "cart.ts"]) expect(panel).not.toContain(held);
    expect(hrefsIn(panelOf(areaPage("payments")))[0]).toBe("#/code?area=shop");
  });

  test("a box the address names that is not there any more is told, with the rest as it was", () => {
    seed();
    const html = areaPage("shop", "&open=gone");
    expect(words(partNamed(html, "Inside gone"))).toContain("|It is not here any more.|");
    expect(boxesIn(html, "Inside shop")).toHaveLength(2);
    expect(words(panelOf(html))).toContain("|What shop does.|");
  });

  test("keeps 6 px over a column's search and 12 px under it, and the line from its open concept leaves from the middle of the box", () => {
    seed();
    for (let i = 0; i < 9; i++) concept(`Step ${i}`, "flow", [["src/shop/cart.ts", "Cart.total"]]);
    const html = areaPage("shop", "&open=concept:Step+0");
    const column = partNamed(html, "Inside shop");
    expect(column).toMatch(/<div data-search-room="true" style="padding:6px 0 12px"><div role="search"/);
    const top = Number(/--y:([\d.]+)px/.exec(column)![1]);
    const lineY = Number(Array.from(html.matchAll(/data-link="inside" d="M[\d.]+,([\d.]+)/g)).at(-1)![1]);
    const [title, search, smallerArea, flowsHeading, halfABox] = [22, 6 + 36 + 12, 42 + 4, 22 + 4, 42 / 2];
    expect(boxesIn(html, "Inside shop")[1]![0]).toContain("Step 0|Open");
    expect(lineY - top).toBe(title + search + smallerArea + flowsHeading + halfABox);
  });

  test("an address that names an open folder shows the area with what still fits", () => {
    seed();
    const graphOf = (more: string) => canvasOf(areaPage("shop", more));
    expect(graphOf("&open=src/shop/pay/")).toBe(graphOf(""));
    expect(graphOf("&open=payments%0Asrc/shop/pay/")).toBe(graphOf("&open=payments"));
  });

  test("says how many of its files are in no concept, with a link to the folder that holds them in Files", () => {
    seed();
    expect(coverageIn(areaPage("shop"), "Inside shop")).toEqual(["No file is left out: its 3 files are in concepts. Show in Files", "#/code/files?dir=src/shop"]);
    breakSome();
    expect(coverageIn(areaPage("shop"), "Inside shop")).toEqual(["1 of its 3 files is in no concept. Show in Files", "#/code/files?dir=src/shop/pay"]);
  });

  test("with no concept says so, with the same link, and with no file has no link", () => {
    area("shop", ["src/shop"]);
    area("payments", ["src/shop/pay/**"], "shop");
    expect(coverageIn(areaPage("shop"), "Inside shop")).toEqual(["It has no concept yet. It holds 3 files. Show in Files", "#/code/files?dir=src/shop"]);
    expect(boxesIn(areaPage("shop"), "Inside shop")).toHaveLength(1);
    expect(coverageIn(areaPage("shop", "&open=payments"), "Inside payments")[0]).toBe("It has no concept yet. It holds 2 files. Show in Files");
    expect(coverageIn(areaPage("tests"), "Inside tests")).toEqual(["It holds no product file.", null]);
  });

  test("says in the panel that it is broken, with an icon, the word and the reason", () => {
    seed();
    breakSome();
    const html = areaPage("api");
    expect(words(panelOf(html))).toContain("|broken|no file matches src/api|");
    expect(panelOf(html)).toContain("octicon-unlink");
    expect(canvasOf(html)).not.toContain("broken");
  });
});

describe("where a graph stands in its room", () => {
  const centredIn = (html: string) => {
    const stage = /<div data-graph-scroller="" class="([^"]*)"><div data-centred="(\w+)" class="([^"]*)">/.exec(html);
    return stage && { how: stage[2], margin: stage[3], scrolls: stage[1]!.includes("overflow-x-auto") && stage[1]!.split(" ").includes("grid") };
  };

  test("the Dependency Graph of a concept and of a function is centred across it by margins that never cut its left edge", () => {
    seed();
    for (const html of [conceptPage("Checkout"), totalFunctionPage()]) expect(centredIn(html)).toEqual({ how: "across", margin: "mx-auto", scrolls: true });
  });

  test("the Area Graph of all top areas is centred both ways, its note outside at the top left, and that of one area starts at the left", () => {
    seed();
    const html = mapPage();
    expect(centredIn(html)).toEqual({ how: "both", margin: "m-auto", scrolls: true });
    expect(html.indexOf("data-map-note")).toBeLessThan(html.indexOf("data-centred"));
    expect(centredIn(areaPage("shop"))).toBeNull();
  });
});

describe("a concept in the graph", () => {
  const stepsOf = (html: string) => canvasOf(html).split("data-steps")[1]!;

  test("shows its text and its steps in order, each opening its function and keeping the area and the concept", () => {
    seed();
    const html = conceptPage("Checkout", "area=shop&concept=Checkout");
    expect(seen(canvasOf(html))).toContain("|Flow|Checkout|How Checkout works.|Steps in order| |3|routes.ts|1|checkout|cart.ts|2|Cart.total|card.ts|3|charge|");
    expect(hrefsIn(stepsOf(html))).toEqual(["#/code?area=shop&concept=Checkout&file=src/api/routes.ts&fn=checkout", "#/code?area=shop&concept=Checkout&file=src/shop/cart.ts&fn=Cart.total", "#/code?area=shop&concept=Checkout&file=src/shop/pay/card.ts&fn=charge"]);
    expect(hrefsIn(panelOf(html))).toContain("#/code?file=docs/shop.md");
  });

  test("a rule's places have no number, a whole file opens as a file, and code that is gone says so and has no link", () => {
    seed();
    breakSome();
    const html = conceptPage("One total");
    const places = stepsOf(html);
    expect(stepBoxesIn(places).map(({ name, rows }) => [name, rows])).toEqual([["shop", ["cart.ts"]], ["refund.ts", ["refund|code is gone"]]]);
    expect(places).toContain("octicon-file-removed");
    expect(hrefsIn(places)).toEqual(["#/code?concept=One+total&area=shop&file=src/shop/cart.ts"]);
    expect(words(panelOf(html))).toContain("|One total|broken|refund is gone|");
    expect(panelOf(html)).toContain("octicon-unlink");
  });

  test("shows what uses its steps and what they use by file, with the line of each call, and counts what is left out", () => {
    insertGraph(db, {
      files: { ...GRAPH.files, "src/shop.css": { lang: "css", symbols: [{ name: ".total", kind: "selector" }] } },
      edges: [{ from: "src/api/routes.ts:checkout", to: "src/shop/cart.ts:Cart.total" }, { from: "src/shop/cart.ts:Cart.total", to: "src/shop/pay/card.ts:charge" }, { from: "src/shop/cart.ts:Cart.total", to: "src/shop.css:.total" }],
    });
    concept("Totals", "flow", [["src/shop/cart.ts", "Cart.total"]]);
    const html = conceptPage("Totals");
    expect(words(columnOf(html, "Used by"))).toContain("Used by · 1|src/api/routes.ts |1|Function: |checkout|:1|");
    expect(words(columnOf(html, "Uses"))).toContain("Uses · 1|src/shop/pay/card.ts |1|Function: |charge|called at 1|");
    expect(words(panelOf(html))).toContain("Left out: 1 other entry, such as CSS selectors and variables (1 it uses).");
  });

  test("a design page the graph does not hold is named without a link", () => {
    seed();
    db.run("UPDATE concepts SET design_page = 'docs/gone.md' WHERE name = 'Checkout'");
    const panel = panelOf(conceptPage("Checkout"));
    expect(words(panel)).toContain("|docs/gone.md|");
    expect(hrefsIn(panel).filter((href) => href.includes("gone"))).toEqual([]);
  });

  test("text from the graph is drawn as text", () => {
    concept("<b>Bold</b>", "rule", [["src/shop/cart.ts", ""]], undefined, '<img src="x" onerror="alert(1)">');
    const html = conceptPage("<b>Bold</b>", "");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>Bold");
    expect(html).toContain("&lt;b&gt;Bold&lt;/b&gt;");
  });
});
