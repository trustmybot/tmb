// H3's outcome measure (CODE_GRAPH.md, "Outcome measures"), on small hand-written graphs and texts,
// with no repo and no compiler: how a text hit and a call become answers at the named-symbol level,
// and how precision and recall are counted, pooled and split by how many symbols share X's name.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BENCH_REPOS } from "./repos.ts";
import {
  ARMS,
  callAnswers,
  callLines,
  callLinks,
  graphUses,
  keyUses,
  locator,
  nameSharing,
  nodeOfSpan,
  rollUp,
  scoreUses,
  type SymbolRow,
  TS_CONSTRUCTORS,
  textAnswers,
  type UsesQuestion,
  usesQuestions,
  usesRepos,
  usesTable,
  usesTargets,
  wordLines,
} from "./uses.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const row = (id: number, path: string, kind: string, name: string, parent: number | null, start: number, end: number, unnamed = false, named: number | null = null): SymbolRow => ({
  id,
  path,
  kind,
  name,
  parent,
  named,
  unnamed,
  start,
  end,
});

// cart.ts
//  1  // the total of a cart
//  2  export class Cart {
//  3    total() { return 1; }
//  4    constructor() {}
//  5  }
//  6  export function total() { return 2; }
//
// app.ts
//  1  import { total as sum } from "./cart";
//  2  export function report(cart: Cart) {
//  3    return [1].map(() => cart.total());
//  4  }
//  5  export function checkout() {
//  6    return total() + sum();
//  7  }
//  8  export function build() {
//  9    function inner() { return new Cart(); }
// 10    return inner();
// 11  }
const CART = ["// the total of a cart", "export class Cart {", "  total() { return 1; }", "  constructor() {}", "}", "export function total() { return 2; }"].join("\n");
const APP = [
  'import { total as sum } from "./cart";',
  "export function report(cart: Cart) {",
  "  return [1].map(() => cart.total());",
  "}",
  "export function checkout() {",
  "  return total() + sum();",
  "}",
  "export function build() {",
  "  function inner() { return new Cart(); }",
  "  return inner();",
  "}",
].join("\n");
const TEXTS = new Map([
  ["cart.ts", CART],
  ["app.ts", APP],
]);
const ROWS: SymbolRow[] = [
  row(1, "cart.ts", "file", "cart.ts", null, 1, 6),
  row(2, "cart.ts", "type", "Cart", 1, 2, 5),
  row(3, "cart.ts", "method", "total", 2, 3, 3),
  row(4, "cart.ts", "method", "constructor", 2, 4, 4),
  row(5, "cart.ts", "function", "total", 1, 6, 6),
  row(10, "app.ts", "file", "app.ts", null, 1, 11),
  row(11, "app.ts", "function", "report", 10, 2, 4),
  row(12, "app.ts", "function", "", 11, 3, 3, true),
  row(13, "app.ts", "function", "checkout", 10, 5, 7),
  row(14, "app.ts", "function", "build", 10, 8, 11),
  row(15, "app.ts", "function", "inner", 14, 9, 9),
];
const ROLLED = rollUp(ROWS, TS_CONSTRUCTORS);
const AT = locator(ROWS, ROLLED);
// The compiler's calls: `cart.total()` in the unnamed function reaches the method; `total()` and
// the aliased `sum()` in checkout reach the function; `new Cart()` in inner reaches the class and
// its constructor; `inner()` in build reaches inner.
const KEY = keyUses(
  [
    { file: "app.ts", line: 3, callees: [3] },
    { file: "app.ts", line: 6, callees: [5] },
    { file: "app.ts", line: 6, callees: [5] },
    { file: "app.ts", line: 9, callees: [2, 4] },
    { file: "app.ts", line: 10, callees: [15] },
  ],
  AT,
  ROLLED,
);
// The graph's edges: from the unnamed function to the method, from checkout to the function at
// both calls, from inner to the constructor.
const GRAPH = graphUses(
  [
    { src: 12, dst: 3 },
    { src: 13, dst: 5 },
    { src: 15, dst: 4 },
  ],
  ROLLED,
);
const QUESTIONS = usesQuestions({ rows: ROWS, rolled: ROLLED, key: KEY, graph: GRAPH, texts: TEXTS, at: AT });
const question = (id: number) => QUESTIONS.find((q) => q.symbol === id)!;

describe("a whole-word text search, as grep -w", () => {
  test("matches the name with no word character on either side, case-sensitive", () => {
    const text = ["total", "cart.total()", "subtotal", "totals", "total_x", "Total", "$total", "x=total;"].join("\n");
    expect(wordLines(text, "total")).toEqual([1, 2, 7, 8]);
  });

  test("a name with a regular expression's characters is matched as written", () => {
    expect(wordLines("a.$b(1)\nab", "$b")).toEqual([1]);
    expect(wordLines("anything", "")).toEqual([]);
  });
});

describe("a call-shaped text search", () => {
  test("matches the whole-word name followed by optional spaces or tabs and an opening parenthesis", () => {
    const text = ["total()", "cart.total (1)", "x = total\t(2)", "subtotal()", "totals()", "Total()", "total", "total<T>(x)", "total\n(", "// see total() above"].join("\n");
    expect(callLines(text, "total")).toEqual([1, 2, 3, 11]);
  });

  test("a name with a regular expression's characters is matched as written; an empty name matches nothing", () => {
    expect(callLines("a.$b(1)\nab(1)", "$b")).toEqual([1]);
    expect(callLines("anything()", "")).toEqual([]);
  });

  test("a call line is counted; an import, a type annotation and a longer name sharing the prefix are not", () => {
    const rows = [row(1, "a.ts", "file", "a.ts", null, 1, 1), row(2, "a.ts", "function", "total", 1, 1, 1), row(10, "b.ts", "file", "b.ts", null, 1, 12)];
    rows.push(row(11, "b.ts", "function", "pay", 10, 2, 4), row(12, "b.ts", "function", "show", 10, 5, 7), row(13, "b.ts", "function", "sum", 10, 8, 10));
    const texts = new Map([
      ["a.ts", "export function total() { return 1; }"],
      ["b.ts", ['import { total } from "./a";', "export function pay() {", "  return total();", "}", "export function show(t: typeof total) {", "  return t;", "}", "export function sum() {", "  return totalOf(1);", "}"].join("\n")],
    ]);
    const rolled = rollUp(rows, TS_CONSTRUCTORS);
    const at = locator(rows, rolled);
    expect([...callAnswers("total", texts, at, { file: "a.ts", line: 1 })]).toEqual([11]);
    expect([...textAnswers("total", texts, at, { file: "a.ts", line: 1 })].sort()).toEqual([10, 11, 12].sort());
  });
});

describe("the named-symbol level", () => {
  test("an unnamed function, a function nested in another and a constructor count for the named symbol around them", () => {
    expect(ROLLED.get(12)).toBe(11);
    expect(ROLLED.get(15)).toBe(14);
    expect(ROLLED.get(4)).toBe(2);
    expect(ROLLED.get(3)).toBe(3);
  });

  test("a field counts for its type; a line outside every node, for the file", () => {
    const rows = [row(1, "a.ts", "file", "a.ts", null, 1, 9), row(2, "a.ts", "type", "A", 1, 2, 5), row(3, "a.ts", "field", "x", 2, 3, 3)];
    const rolled = rollUp(rows, TS_CONSTRUCTORS);
    const at = locator(rows, rolled);
    expect(at("a.ts", 3)).toBe(2);
    expect(at("a.ts", 8)).toBe(1);
    expect(at("b.ts", 1)).toBeUndefined();
  });

  test("a call in a global variable's value counts for it; in a statement binding several, for the file", () => {
    const rows = [row(1, "a.ts", "file", "a.ts", null, 1, 9), row(2, "a.ts", "global_variable", "x", 1, 1, 1), row(3, "a.ts", "global_variable", "a", 1, 2, 2), row(4, "a.ts", "global_variable", "b", 1, 2, 2)];
    const at = locator(rows, rollUp(rows, TS_CONSTRUCTORS));
    expect(at("a.ts", 1)).toBe(2);
    expect(at("a.ts", 2)).toBe(1);
  });

  test("a call in an unnamed function or a nested function is in the key, and the graph's answer, for the named symbol around it", () => {
    expect([...question(3).key]).toEqual([11]);
    expect([...question(3).answers.graph]).toEqual([11]);
    expect([...question(2).key]).toEqual([14]);
    expect([...question(2).answers.graph]).toEqual([14]);
  });

  test("a call in an unnamed function in a global variable's value counts for the variable, in the key, the graph's answer and both text arms", () => {
    // b.ts: 1 `const found = xs.find((x) => total(x));` The graph stores the callback under the file
    // and names the variable as its named symbol.
    const rows = [row(1, "a.ts", "file", "a.ts", null, 1, 1), row(2, "a.ts", "function", "total", 1, 1, 1), row(10, "b.ts", "file", "b.ts", null, 1, 1)];
    rows.push(row(11, "b.ts", "global_variable", "found", 10, 1, 1), row(12, "b.ts", "function", "", 10, 1, 1, true, 11));
    const texts = new Map([
      ["a.ts", "export function total(x) { return x; }"],
      ["b.ts", "const found = xs.find((x) => total(x));"],
    ]);
    const rolled = rollUp(rows, TS_CONSTRUCTORS);
    expect(rolled.get(12)).toBe(11);
    const at = locator(rows, rolled);
    const key = keyUses([{ file: "b.ts", line: 1, callees: [2] }], at, rolled);
    const graph = graphUses([{ src: 12, dst: 2 }], rolled);
    const [q] = usesQuestions({ rows, rolled, key, graph, texts, at });
    expect([...q!.key]).toEqual([11]);
    expect([...q!.answers.graph]).toEqual([11]);
    expect([...q!.answers["text-word"]]).toEqual([11]);
    expect([...q!.answers["text-call"]]).toEqual([11]);
  });

  test("an unnamed function's stored named symbol is rolled up further when it is no named symbol itself", () => {
    // A callback whose stored named symbol is a function nested in another counts for the outer one.
    const rows = [row(1, "a.ts", "file", "a.ts", null, 1, 9), row(2, "a.ts", "function", "build", 1, 1, 9), row(3, "a.ts", "function", "inner", 2, 2, 8), row(4, "a.ts", "function", "", 1, 3, 3, true, 3)];
    expect(rollUp(rows, TS_CONSTRUCTORS).get(4)).toBe(2);
  });

  test("X calling a function nested in it is X calling itself: no question", () => {
    expect(QUESTIONS.some((q) => q.symbol === 14 || q.symbol === 15)).toBe(false);
  });

  test("named symbols sharing a simple name are counted, files aside", () => {
    const sharing = nameSharing(ROWS, ROLLED);
    expect(sharing.get("total")).toBe(2);
    expect(sharing.get("Cart")).toBe(1);
    expect(sharing.has("constructor")).toBe(false);
    expect(sharing.has("inner")).toBe(false);
  });

  test("a declaration is the node with its lines, by name first when a type and its method share a line, else a node of its name on its first line", () => {
    const rows = [row(1, "s.ts", "file", "s.ts", null, 1, 30), row(2, "s.ts", "type", "Server", 1, 25, 25), row(3, "s.ts", "method", "stop", 2, 25, 25), row(4, "s.ts", "function", "f", 1, 27, 29)];
    expect(nodeOfSpan(rows, { start: 25, end: 25 }, ["stop"])).toBe(3);
    expect(nodeOfSpan(rows, { start: 25, end: 25 }, ["Server"])).toBe(2);
    expect(nodeOfSpan(rows, { start: 27, end: 28 }, ["f"])).toBe(4);
    expect(nodeOfSpan(rows, { start: 27, end: 28 }, ["g"])).toBeUndefined();
  });
});

describe("the graph arm's edges", () => {
  test("an edge with no call state, a use that is no call, is left out; an edge with any call state is kept", () => {
    const edges = [
      { src: 1, dst: 9, path: "a.ts", callState: null }, // rows.map(toTask): a function passed as a value
      { src: 2, dst: 9, path: "a.ts", callState: null }, // class A extends B: a parent class
      { src: 3, dst: 9, path: "a.ts", callState: "linked" },
      { src: 4, dst: 9, path: "a.ts", callState: "outside" },
    ];
    expect(callLinks(edges, new Set(["a.ts"]))).toEqual([
      { src: 3, dst: 9 },
      { src: 4, dst: 9 },
    ]);
  });

  test("an edge from a file not read is left out", () => {
    expect(callLinks([{ src: 1, dst: 9, path: "b.ts", callState: "linked" }], new Set(["a.ts"]))).toEqual([]);
    expect(callLinks([], new Set(["a.ts"]))).toEqual([]);
  });
});

describe("the text search's answer", () => {
  test("a shared name answers the callers of every symbol of that name", () => {
    // Cart.total is called from report only; the text search for `total` also answers checkout,
    // which calls the function total, and the file, whose comment and import say `total`.
    const q = question(3);
    expect(q.sharing).toBe(2);
    expect([...q.answers["text-word"]].sort()).toEqual([1, 5, 10, 11, 13].sort());
    expect([...q.answers.graph]).toEqual([11]);
  });

  test("an aliased import the text search misses: the caller writes another name", () => {
    const rows = [row(1, "a.ts", "file", "a.ts", null, 1, 2), row(2, "a.ts", "function", "total", 1, 1, 1), row(10, "b.ts", "file", "b.ts", null, 1, 4), row(11, "b.ts", "function", "pay", 10, 2, 4)];
    const texts = new Map([
      ["a.ts", "export function total() { return 1; }"],
      ["b.ts", 'import { total as sum } from "./a";\nexport function pay() {\n  return sum();\n}'],
    ]);
    const rolled = rollUp(rows, TS_CONSTRUCTORS);
    const at = locator(rows, rolled);
    const key = keyUses([{ file: "b.ts", line: 3, callees: [2] }], at, rolled);
    const graph = graphUses([{ src: 11, dst: 2 }], rolled);
    const [q] = usesQuestions({ rows, rolled, key, graph, texts, at });
    expect([...q!.key]).toEqual([11]);
    expect([...q!.answers["text-word"]]).toEqual([10]);
    const scores = scoreUses([q!]);
    expect(scores.pooled.arms["text-word"]).toEqual({ precision: { n: 0, of: 1 }, recall: { n: 0, of: 1 } });
    expect(scores.pooled.arms.graph).toEqual({ precision: { n: 1, of: 1 }, recall: { n: 1, of: 1 } });
  });

  test("the whole-word arm's answer to a question is as before: every line that says the name", () => {
    // The comment (cart.ts 1), the method (cart.ts 3), the import (the file app.ts), report and checkout.
    expect([...question(5).answers["text-word"]].sort()).toEqual([1, 3, 10, 11, 13].sort());
  });

  test("the call-shaped arm drops the comment and the import line of a shared name, and keeps both symbols' calls", () => {
    // Each declaration of the other `total`, written `total() {`, still counts: the function for the
    // method's question, the method for the function's.
    expect([...question(3).answers["text-call"]].sort()).toEqual([5, 11, 13].sort());
    expect([...question(5).answers["text-call"]].sort()).toEqual([3, 11, 13].sort());
  });

  test("X's own declaration is left out", () => {
    // The function total is declared on cart.ts line 6; that line is no answer, so total itself is none.
    expect(textAnswers("total", TEXTS, AT, { file: "cart.ts", line: 6 }).has(5)).toBe(false);
    expect(textAnswers("total", TEXTS, AT, { file: "cart.ts", line: 0 }).has(5)).toBe(true);
    expect(question(5).answers["text-word"].has(5)).toBe(false);
    expect(callAnswers("total", TEXTS, AT, { file: "cart.ts", line: 6 }).has(5)).toBe(false);
    expect(question(5).answers["text-call"].has(5)).toBe(false);
  });
});

describe("the scores", () => {
  const q = (symbol: string, sharing: number, key: string[], text: string[], graph: string[], call: string[] = []): UsesQuestion<string> => ({
    symbol,
    sharing,
    key: new Set(key),
    answers: { "text-word": new Set(text), "text-call": new Set(call), graph: new Set(graph) },
  });

  test("precision and recall per arm, pooled and split by 1, 2 to 4, and 5 or more symbols sharing the name", () => {
    const scores = scoreUses([
      q("a", 1, ["p", "q"], ["p", "q", "r"], ["p"], ["p"]),
      q("b", 2, ["p"], ["p", "s"], ["p"], ["p"]),
      q("c", 4, ["p"], ["p"], ["t"], []),
      q("d", 5, ["p", "q"], ["p", "q", "u", "v"], ["p", "q"], ["p", "u"]),
    ]);
    expect(scores.pooled).toEqual({
      questions: 4,
      arms: { "text-word": { precision: { n: 6, of: 10 }, recall: { n: 6, of: 6 } }, "text-call": { precision: { n: 3, of: 4 }, recall: { n: 3, of: 6 } }, graph: { precision: { n: 4, of: 5 }, recall: { n: 4, of: 6 } } },
    });
    expect(scores.bySharing["1"]).toEqual({ questions: 1, arms: { "text-word": { precision: { n: 2, of: 3 }, recall: { n: 2, of: 2 } }, "text-call": { precision: { n: 1, of: 1 }, recall: { n: 1, of: 2 } }, graph: { precision: { n: 1, of: 1 }, recall: { n: 1, of: 2 } } } });
    expect(scores.bySharing["2 to 4"]).toEqual({ questions: 2, arms: { "text-word": { precision: { n: 2, of: 3 }, recall: { n: 2, of: 2 } }, "text-call": { precision: { n: 1, of: 1 }, recall: { n: 1, of: 2 } }, graph: { precision: { n: 1, of: 2 }, recall: { n: 1, of: 2 } } } });
    expect(scores.bySharing["5 or more"]).toEqual({ questions: 1, arms: { "text-word": { precision: { n: 2, of: 4 }, recall: { n: 2, of: 2 } }, "text-call": { precision: { n: 1, of: 2 }, recall: { n: 1, of: 2 } }, graph: { precision: { n: 2, of: 2 }, recall: { n: 2, of: 2 } } } });
  });

  test("X with itself is left out of the key and every answer; a key left empty is no question", () => {
    const scores = scoreUses([q("a", 1, ["a", "p"], ["a", "p"], ["a"], ["a", "z"]), q("b", 1, ["b"], ["b", "x"], ["b"], ["b"])]);
    expect(scores.pooled).toEqual({ questions: 1, arms: { "text-word": { precision: { n: 1, of: 1 }, recall: { n: 1, of: 1 } }, "text-call": { precision: { n: 0, of: 1 }, recall: { n: 0, of: 1 } }, graph: { precision: { n: 0, of: 0 }, recall: { n: 0, of: 1 } } } });
  });

  test("no question is a share of nothing, read as none", () => {
    const scores = scoreUses([]);
    expect(scores.pooled.questions).toBe(0);
    expect(usesTable("empty", scores)).toContain("none");
  });

  test("the fixture's questions score the graph above the text search on precision", () => {
    const scores = scoreUses(QUESTIONS);
    expect(scores.pooled.arms.graph.precision.n).toBe(scores.pooled.arms.graph.precision.of);
    const table = usesTable("fixture", scores);
    for (const arm of ARMS) for (const head of [`${arm} precision`, `${arm} recall`]) expect(table).toContain(head);
    for (const head of ["text search, whole word", "text search, call-shaped", "code graph", "name shared by 1", "name shared by 2 to 4", "name shared by 5 or more"]) expect(table).toContain(head);
    expect(table.indexOf("text-word precision")).toBeLessThan(table.indexOf("text-call precision"));
    expect(table.indexOf("text-call precision")).toBeLessThan(table.indexOf("graph precision"));
  });
});

describe("the repos", () => {
  test("every TypeScript repo of the set by default, or the one named; another name is refused", () => {
    expect(usesRepos(undefined)).toEqual(BENCH_REPOS.filter((r) => r.language === "typescript"));
    const tmb = usesRepos("tmb");
    expect(Array.isArray(tmb) && tmb.map((r) => r.repo)).toEqual(["tmb"]);
    expect(usesRepos("flask")).toEqual({ error: expect.stringContaining("no TypeScript repo") });
  });

  test("a missing pinned repo is named with the command that fetches it, and is not fetched", () => {
    const hono = BENCH_REPOS.find((r) => r.repo === "hono")!;
    const folder = path.join(tmpdir(), `tmb-no-such-hono-${process.pid}`);
    const before = process.env[hono.fetched!.env];
    process.env[hono.fetched!.env] = folder;
    try {
      const { present, missing } = usesTargets([hono]);
      expect(present).toEqual([]);
      expect(missing).toHaveLength(1);
      expect(missing[0]).toStartWith("hono: ");
      expect(missing[0]).toContain("bun tests/lib/pinned-repo.ts hono");
      expect(existsSync(folder)).toBe(false);
    } finally {
      if (before === undefined) delete process.env[hono.fetched!.env];
      else process.env[hono.fetched!.env] = before;
    }
  });
});
