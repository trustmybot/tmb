// A code graph lookup that finds nothing offers the nearest names (trustmybot/tmb#145): an agent
// that guessed a name close to a real one is pointed at it instead of falling back to text search.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openView } from "../../../../src/engine/workspace/fresh.ts";
import { graphAreaUpsert } from "../../../../src/engine/tools/handlers/graph-areas.ts";
import { graphFind, graphSymbol } from "../../../../src/engine/tools/handlers/graph.ts";
import { openProjectStore, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { git } from "../../../lib/git.ts";

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" } as Actor;

setDefaultTimeout(30_000);

/** The misses the graph keeps, counted from its misses table. */
const countMisses = (db: Database): number => (db.query("SELECT count(*) AS n FROM misses").get() as { n: number }).n;

let project: string;
let store: Store;
const context = () => ({ projectDir: project });

const FIXTURE: Record<string, string> = {
  ".gitignore": ".tmb/\n",
  "src/lookups.ts": [
    "export function symbolCard() { return 1; }",
    "export function symbolsNamed() { return 2; }",
    "export function serve() { return 3; }",
    "",
  ].join("\n"),
  "src/many.ts": [
    "export function render() { return 1; }",
    "export function renderA() { return 1; }",
    "export function renderB() { return 1; }",
    "export function renderC() { return 1; }",
    "export function renderD() { return 1; }",
    "export function renderE() { return 1; }",
    "export function renderF() { return 1; }",
    "export function callbackRunner() { [1].map(() => 1); return 0; }",
    "",
  ].join("\n"),
  "src/cart.ts": "export class Cart { total() { return 1; } }\nexport function tsConfig() { return 1; }\n",
};

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-graph-near-names-")));
  git(project, "init", "-q", "-b", "main");
  for (const [file, text] of Object.entries(FIXTURE)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "first");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

async function misses(): Promise<number> {
  const view = await openView(project, store);
  try {
    return countMisses(view.db);
  } finally {
    view.db.close();
  }
}

test("a symbol lookup that finds nothing names the nearest names, each with its file", async () => {
  const answer = await graphSymbol(store, PLANNER, { name: "symbolCards" }, context());
  expect(answer.cards).toEqual([]);
  expect(answer.nearest?.[0]).toEqual({ qualifiedName: "symbolCard", kind: "function", path: "src/lookups.ts" });
  // A name of another case is no miss: the lookup ignores case and answers with the symbol itself.
  const cased = await graphSymbol(store, PLANNER, { name: "symbolcard" }, context());
  expect(cased.cards.map((c) => [c.symbol.qualifiedName, c.symbol.path])).toEqual([["symbolCard", "src/lookups.ts"]]);
  expect(cased.nearest).toBeUndefined();
});

test("a lookup narrowed to a file that does not hold the name offers the exact name first", async () => {
  const answer = await graphSymbol(store, PLANNER, { name: "symbolcard", path: "src/many.ts" }, context());
  expect(answer.cards).toEqual([]);
  expect(answer.nearest?.[0]).toEqual({ qualifiedName: "symbolCard", kind: "function", path: "src/lookups.ts" });
});

test("at most five nearest names, the closest first and ties by the shorter name", async () => {
  const answer = await graphSymbol(store, PLANNER, { name: "renderX" }, context());
  expect(answer.nearest?.length).toBe(5);
  expect(answer.nearest?.map((n) => n.qualifiedName)).toEqual(["render", "renderA", "renderB", "renderC", "renderD"]);
  for (const near of answer.nearest ?? []) expect(near.path).toBe("src/many.ts");
});

test("an unnamed function is never among the nearest names", async () => {
  const answer = await graphSymbol(store, PLANNER, { name: "callback" }, context());
  expect(answer.cards).toEqual([]);
  // The graph holds an unnamed callback whose label starts with the query, so leaving it out is tested.
  const view = await openView(project, store);
  try {
    const unnamed = view.db.query("SELECT name FROM symbols WHERE layer = ? AND unnamed = 1").all(view.layer) as { name: string }[];
    expect(unnamed.some((u) => u.name.toLowerCase().startsWith("callback"))).toBe(true);
  } finally {
    view.db.close();
  }
  const names = answer.nearest?.map((n) => n.qualifiedName) ?? [];
  expect(names).toContain("callbackRunner");
  expect(names.some((n) => n.includes("`"))).toBe(false);
});

test("the empty lookup is still recorded as a miss", async () => {
  const before = await misses();
  await graphSymbol(store, PLANNER, { name: "symbolCards" }, context());
  expect(await misses()).toBe(before + 1);
});

test("a lookup that finds its symbol answers as before, with no nearest names", async () => {
  const answer = await graphSymbol(store, PLANNER, { name: "symbolCard" }, context());
  expect(answer.cards.length).toBe(1);
  expect("nearest" in answer).toBe(false);
});

test("a name far from every name the graph holds offers none", async () => {
  const answer = await graphSymbol(store, PLANNER, { name: "zzzqqqwww" }, context());
  expect(answer.cards).toEqual([]);
  expect("nearest" in answer).toBe(false);
});

test("a search with no hits names the nearest names too", async () => {
  // The search's own word match misses `servx`, which is one edit from `serve`.
  const found = await graphFind(store, PLANNER, { query: "servx" }, context());
  expect(found.hits).toEqual([]);
  expect(found.nearest?.[0]).toEqual({ qualifiedName: "serve", kind: "function", path: "src/lookups.ts" });
  const hit = await graphFind(store, PLANNER, { query: "symbolCard" }, context());
  expect(hit.hits.length).toBeGreaterThan(0);
  expect("nearest" in hit).toBe(false);
  const none = await graphFind(store, PLANNER, { query: "zzzqqqwww" }, context());
  expect(none.hits).toEqual([]);
  expect("nearest" in none).toBe(false);
});

test("a miss on a file path offers no names, not names that start like its extension, while a qualified name is still compared by its last part", async () => {
  for (const name of ["src/missing.ts", "missing.ts"]) {
    const answer = await graphSymbol(store, PLANNER, { name }, context());
    expect(answer.cards).toEqual([]);
    expect("nearest" in answer).toBe(false);
  }
  for (const name of ["Cart.totl", "src/cart.ts#totl"]) {
    const answer = await graphSymbol(store, PLANNER, { name }, context());
    expect(answer.cards).toEqual([]);
    expect(answer.nearest?.map((n) => n.qualifiedName)).toContain("Cart.total");
  }
});

test("with more names sharing the prefix than the candidates read, the closest is still offered", async () => {
  // The fillers share `taz` with the query and sort before `tazzx`, but are far from `tazzy`.
  const fillers = Array.from({ length: 2100 }, (_, i) => `export function taz${String(i).padStart(4, "0")}filler() { return ${i}; }`);
  writeFileSync(path.join(project, "src/fill.ts"), `${fillers.join("\n")}\n`);
  writeFileSync(path.join(project, "src/near.ts"), "export function tazzx() { return 1; }\n");
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "fillers");
  const answer = await graphSymbol(store, PLANNER, { name: "tazzy" }, context());
  expect(answer.cards).toEqual([]);
  expect(answer.nearest?.[0]).toEqual({ qualifiedName: "tazzx", kind: "function", path: "src/near.ts" });
});

test("a search narrowed by an area offers only nearest names the area allows", async () => {
  await graphAreaUpsert(store, PLANNER, { name: "names", purpose: "Lookups.", include: ["src/lookups.ts"] }, context());
  await graphAreaUpsert(store, PLANNER, { name: "render", purpose: "Rendering.", include: ["src/many.ts"] }, context());
  const open = await graphFind(store, PLANNER, { query: "servx" }, context());
  expect(open.nearest?.[0]?.qualifiedName).toBe("serve");
  const inside = await graphFind(store, PLANNER, { query: "servx", area: "render" }, context());
  expect(inside.hits).toEqual([]);
  expect("nearest" in inside).toBe(false);
  const skipped = await graphFind(store, PLANNER, { query: "servx", skip_areas: ["names"] }, context());
  expect(skipped.hits).toEqual([]);
  expect("nearest" in skipped).toBe(false);
  const allowed = await graphFind(store, PLANNER, { query: "servx", area: "names" }, context());
  expect(allowed.nearest?.[0]?.qualifiedName).toBe("serve");
});
