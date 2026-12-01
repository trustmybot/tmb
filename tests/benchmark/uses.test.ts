// H3's outcome measure (CODE_GRAPH.md, "Outcome measures"), on small hand-written graphs and texts,
// with no repo and no compiler: how a text hit and a call become answers at the named-symbol level,
// and how precision and recall are counted, pooled and split by how many symbols share X's name.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveCommit } from "../../src/engine/graph/git-source.ts";
import { NODE_LABELS } from "../../src/engine/graph/languages/contract.ts";
import type { RuntimeFile } from "./python_runtime.ts";
import { BENCH_REPOS } from "./repos.ts";
import {
  lineJudge,
  measurePythonUses,
  printPythonUses,
  type PythonQuestion,
  pythonQuestions,
  pythonTable,
  type SeenCall,
  scorePython,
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
  test("every TypeScript repo of the set by default, or the TypeScript or Python one named; another name is refused", () => {
    expect(usesRepos(undefined)).toEqual(BENCH_REPOS.filter((r) => r.language === "typescript"));
    const tmb = usesRepos("tmb");
    expect(Array.isArray(tmb) && tmb.map((r) => r.repo)).toEqual(["tmb"]);
    const python = BENCH_REPOS.find((r) => r.language === "python")!;
    expect(usesRepos(python.repo)).toEqual([python]);
    const other = BENCH_REPOS.find((r) => r.language !== "python" && r.language !== "typescript")!;
    expect(usesRepos(other.repo)).toEqual({ error: expect.stringContaining("no TypeScript or Python repo") });
  });

  test("a Python repo with no runtime calls is named with the command that collects them, and is not scored", async () => {
    const python = BENCH_REPOS.find((r) => r.language === "python")!;
    const before = process.env.TMB_RUNTIME_DIR;
    const empty = mkdtempSync(path.join(tmpdir(), "tmb-no-runtime-"));
    process.env.TMB_RUNTIME_DIR = empty;
    const errors: string[] = [];
    const shown = console.error;
    console.error = (m: string) => errors.push(m);
    try {
      expect(await printPythonUses({ repo: python.repo, folder: path.join(empty, "no-such-repo"), sha: python.pinned.commit })).toBe(false);
    } finally {
      console.error = shown;
      if (before === undefined) delete process.env.TMB_RUNTIME_DIR;
      else process.env.TMB_RUNTIME_DIR = before;
      rmSync(empty, { recursive: true, force: true });
    }
    expect(errors).toEqual([expect.stringContaining(`bun tests/benchmark/python_runtime.ts ${python.repo}`)]);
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

// Python (CODE_GRAPH.md, "H3 for Python judges precision too against the calls seen at runtime,
// only on call lines the tests ran"). The rules first, on plain data: one file, `m.py`, whose named
// symbols are X (id 1), Y (id 2, another symbol of X's name) and the callers 10, 11 and 12.
describe("Python: a use judged on its line against the calls the tests ran", () => {
  const ROWS = [
    row(100, "m.py", NODE_LABELS.file, "m.py", null, 1, 40),
    row(1, "m.py", NODE_LABELS.function, "relay", 100, 1, 2),
    row(2, "m.py", NODE_LABELS.function, "relay", 100, 3, 4),
    row(10, "m.py", NODE_LABELS.function, "a", 100, 10, 19),
    row(11, "m.py", NODE_LABELS.function, "b", 100, 20, 29),
    row(12, "m.py", NODE_LABELS.function, "c", 100, 30, 39),
  ];
  const rolled = rollUp(ROWS, new Set(["__init__"]));
  const at = locator(ROWS, rolled);
  const call = (line: number, callees: number[], explicit = true, lines?: [number, number]): SeenCall => ({ file: "m.py", line, callees, explicit, ...(lines === undefined ? {} : { lines }) });

  test("a use on a line no test ran is unjudged; one where a run call reached X is right; one where the run calls reached only others is wrong", () => {
    const judge = lineJudge([call(11, [1]), call(21, [2])], rolled);
    expect(judge({ file: "m.py", line: 11 }, 1)).toBe("right");
    expect(judge({ file: "m.py", line: 21 }, 1)).toBe("wrong");
    expect(judge({ file: "m.py", line: 31 }, 1)).toBe("unjudged");
    expect(judge({ file: "other.py", line: 11 }, 1)).toBe("unjudged");
  });

  test("a use confirmed only by an implicit call on its line, such as a decorator's, is right", () => {
    expect(lineJudge([call(12, [1], false)], rolled)({ file: "m.py", line: 12 }, 1)).toBe("right");
  });

  test("a line with several calls is right when any of them reached X", () => {
    const judge = lineJudge([call(13, [2]), call(13, [1]), call(13, [])], rolled);
    expect(judge({ file: "m.py", line: 13 }, 1)).toBe("right");
  });

  test("a call that spans lines stands on every line of its span", () => {
    const judge = lineJudge([call(16, [1], true, [14, 16])], rolled);
    expect([14, 15, 16, 17].map((line) => judge({ file: "m.py", line }, 1))).toEqual(["right", "right", "right", "unjudged"]);
  });

  test("an unjudged answer is in neither side of precision and is counted on its own; recall is of the runtime's callers", () => {
    // The tests ran a call to X in `a`, and a call to Y in `b`; `c` never ran.
    const seen = [call(11, [1]), call(21, [2])];
    const q: PythonQuestion = {
      symbol: 1,
      name: "relay",
      file: "m.py",
      sharing: 2,
      key: [{ file: "m.py", line: 11 }],
      answers: {
        "text-word": [{ file: "m.py", line: 11 }, { file: "m.py", line: 21 }, { file: "m.py", line: 31 }, { file: "m.py", line: 3 }],
        "text-call": [{ file: "m.py", line: 21 }],
        graph: [{ file: "m.py", line: 11 }, { file: "m.py", line: 31 }],
      },
    };
    const s = scorePython([q], at, lineJudge(seen, rolled), () => false).symbols.pooled;
    expect(s.questions).toBe(1);
    // text-word: a right, b wrong, c and Y unjudged.
    expect(s.arms["text-word"]).toEqual({ precision: { n: 1, of: 2 }, recall: { n: 1, of: 1 }, unjudged: 2 });
    expect(s.arms["text-call"]).toEqual({ precision: { n: 0, of: 1 }, recall: { n: 0, of: 1 }, unjudged: 0 });
    expect(s.arms.graph).toEqual({ precision: { n: 1, of: 1 }, recall: { n: 1, of: 1 }, unjudged: 1 });
  });

  test("an answer with several uses is right when any is right, and X's own uses are left out", () => {
    const seen = [call(11, [1]), call(12, [2]), call(1, [2])];
    const q: PythonQuestion = {
      symbol: 1,
      name: "relay",
      file: "m.py",
      sharing: 2,
      key: [{ file: "m.py", line: 11 }],
      answers: { "text-word": [{ file: "m.py", line: 12 }, { file: "m.py", line: 11 }, { file: "m.py", line: 1 }], "text-call": [], graph: [] },
    };
    expect(scorePython([q], at, lineJudge(seen, rolled), () => false).symbols.pooled.arms["text-word"].precision).toEqual({ n: 1, of: 1 });
  });

  test("of the runtime uses the graph misses, those at an unresolved call site of that caller are reported, the rest silent", () => {
    const q: PythonQuestion = {
      symbol: 1,
      name: "relay",
      file: "m.py",
      sharing: 2,
      key: [{ file: "m.py", line: 11 }, { file: "m.py", line: 21 }, { file: "m.py", line: 33, lines: [29, 33] }],
      answers: { "text-word": [], "text-call": [], graph: [] },
    };
    // Line 11 is unresolved in `a`; line 29 is unresolved but in `b`, not in `c`, whose call spans 29 to 33.
    const unresolved = (file: string, line: number) => file === "m.py" && (line === 11 || line === 29);
    expect(scorePython([q], at, lineJudge([], rolled), unresolved).missed).toEqual({ n: 3, reported: 1, silent: 2 });
  });

  test("a question whose callers are only X itself is no question", () => {
    const q: PythonQuestion = { symbol: 10, name: "a", file: "m.py", sharing: 1, key: [{ file: "m.py", line: 12 }], answers: { "text-word": [], "text-call": [], graph: [] } };
    expect(scorePython([q], at, lineJudge([], rolled), () => false).symbols.pooled.questions).toBe(0);
  });

  test("the sample is drawn per split by a fixed seed, the same each time, and only from symbols an explicit run call reaches from another", () => {
    const rows = [row(100, "m.py", NODE_LABELS.file, "m.py", null, 1, 400)];
    const seen: SeenCall[] = [];
    for (let i = 0; i < 30; i++) {
      // Thirty symbols of one name and thirty of names their own, each called once from the next caller.
      rows.push(row(1 + i, "m.py", NODE_LABELS.function, "shared", 100, 1 + i * 10, 2 + i * 10), row(200 + i, "m.py", NODE_LABELS.function, `own${i}`, 100, 3 + i * 10, 4 + i * 10));
      rows.push(row(500 + i, "m.py", NODE_LABELS.function, `caller${i}`, 100, 5 + i * 10, 9 + i * 10));
      seen.push(call(6 + i * 10, [1 + i]), call(7 + i * 10, [200 + i]));
    }
    seen.push(call(8, [500], false));
    const rolledHere = rollUp(rows, new Set());
    const input = { rows, rolled: rolledHere, at: locator(rows, rolledHere), seen, graph: [], texts: new Map([["m.py", ""]]), sample: { perSplit: 5, seed: 7 } };
    const first = pythonQuestions(input);
    expect(first.candidates).toBe(60);
    expect(first.questions.filter((q) => q.sharing === 1)).toHaveLength(5);
    expect(first.questions.filter((q) => q.sharing === 30)).toHaveLength(5);
    expect(first.questions.some((q) => q.symbol >= 500)).toBe(false);
    expect(pythonQuestions(input).questions.map((q) => q.symbol)).toEqual(first.questions.map((q) => q.symbol));
  });

  test("the table names each arm's precision, recall and unjudged answers at both levels, and the graph's misses", () => {
    const table = pythonTable("fixture", scorePython([], at, lineJudge([], rolled), () => false));
    for (const arm of ARMS) for (const head of [`${arm} precision`, `${arm} recall`, `${arm} unjudged`]) expect(table).toContain(head);
    for (const head of ["named symbols, all", "named symbols, name shared by 2 to 4", "files, all", "reported as unresolved", "neither returned nor reported"]) expect(table).toContain(head);
  });
});

// The same on a small Python package, tests/fixtures/benchmark-uses, whose graph tmb builds by
// name-based resolution, against a hand-written runtime file. `relay` is a function of two modules,
// pkg/a.py and pkg/b.py; pkg/app.py imports a's and reaches b's through its module. Each expectation
// is counted by hand from the fixture's lines.
describe("Python: what uses X on a fixture package", () => {
  const FIXTURE = path.join(import.meta.dir, "..", "fixtures", "benchmark-uses");
  let repo = "";
  let sha = "";
  const runtime = JSON.parse(readFileSync(path.join(FIXTURE, "runtime.json"), "utf8")) as RuntimeFile;

  beforeAll(() => {
    repo = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-benchmark-uses-")));
    cpSync(FIXTURE, repo, { recursive: true });
    for (const args of [["init", "-q"], ["add", "."], ["commit", "-q", "-m", "fixture"]]) {
      const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    }
    sha = resolveCommit(repo, "HEAD")!;
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  test("a name two symbols share: the text searches return the callers of both, the graph those of the one", async () => {
    const m = await measurePythonUses(repo, sha, "nameBased", runtime);
    const relay = m.questions.filter((q) => q.name === "relay");
    expect(relay.map((q) => q.file).sort()).toEqual(["pkg/a.py", "pkg/b.py"]);
    const a = relay.find((q) => q.file === "pkg/a.py")!;
    const linesIn = (uses: readonly { file: string; line: number }[]) => uses.map((u) => `${u.file}:${u.line}`).sort();
    // Both text searches return b.py's own `def relay(` and `caller_b`'s call of b's relay.
    for (const arm of ["text-word", "text-call"] as const) expect(linesIn(a.answers[arm])).toEqual(expect.arrayContaining(["pkg/b.py:1", "pkg/app.py:19"]));
    expect(linesIn(a.answers.graph)).toEqual(["pkg/a.py:6", "pkg/app.py:11", "pkg/app.py:15", "pkg/app.py:40"]);
  });

  test("precision on run lines, recall of the runtime's callers, at named-symbol and file level, and the graph's misses", async () => {
    const m = await measurePythonUses(repo, sha, "nameBased", runtime);
    expect(m.questions.map((q) => q.name).sort()).toEqual(["deco", "go", "relay", "relay"]);
    const s = m.scores;
    expect(s.symbols.pooled.questions).toBe(4);
    expect(s.symbols.pooled.arms["text-word"]).toEqual({ precision: { n: 8, of: 12 }, recall: { n: 7, of: 9 }, unjudged: 6 });
    expect(s.symbols.pooled.arms["text-call"]).toEqual({ precision: { n: 7, of: 11 }, recall: { n: 7, of: 9 }, unjudged: 4 });
    expect(s.symbols.pooled.arms.graph).toEqual({ precision: { n: 3, of: 4 }, recall: { n: 3, of: 9 }, unjudged: 1 });
    expect(s.symbols.bySharing["2 to 4"].questions).toBe(2);
    expect(s.files.arms["text-word"]).toEqual({ precision: { n: 2, of: 3 }, recall: { n: 2, of: 3 }, unjudged: 1 });
    expect(s.files.arms.graph).toEqual({ precision: { n: 1, of: 1 }, recall: { n: 1, of: 3 }, unjudged: 0 });
    // b's relay is missed at `greet`, `caller_b` and `shadow`, each unresolved there, and at `patched`,
    // whose `relay` the tests rebound to b's while the graph links a's: silent. Runner.go is missed at
    // two unresolved calls.
    expect(s.missed).toEqual({ n: 6, reported: 5, silent: 1 });
  });
});
