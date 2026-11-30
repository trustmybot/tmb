// The Python benchmark's runtime ground truth (CODE_GRAPH.md, Benchmark detail: "Recall gets a
// second ground truth: the calls seen when the repo's own tests run"), on a small fixture package
// and its plain test script, with no network: the collector tells an explicit call from an implicit
// one and counts a generator's call once however often it resumes, a decorated function maps to
// its node, and runtime edge recall counts as the page defines it. Every expectation is written
// from the rule, by hand, against the line numbers of tests/fixtures/benchmark-runtime.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveCommit } from "../../src/engine/graph/git-source.ts";
import { withGraph } from "./graph.ts";
import { RUNTIME_UNMAPPED, runtimeCalls, runtimeEndNode, runtimeNodes, scoreRuntime } from "./python.ts";
import { COLLECTOR, type RuntimeEdge, type RuntimeFile } from "./python_runtime.ts";
import { runtimeEdgeRecall } from "./score.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(60_000);

const FIXTURE = path.join(import.meta.dir, "..", "fixtures", "benchmark-runtime");
const CART = "shop/cart.py";
const SCRIPT = "run_tests.py";

/** The collector needs sys.monitoring, Python 3.12 or later: TMB_RUNTIME_PYTHON names it, else python3 on the path. */
const PYTHON = process.env.TMB_RUNTIME_PYTHON?.trim() || "python3";
const version = spawnSync(PYTHON, ["-c", "import sys; print(sys.version_info >= (3, 12))"], { encoding: "utf8" });
const pythonMissing = version.status !== 0 ? `no ${PYTHON} to run the collector` : version.stdout.trim() !== "True" ? `${PYTHON} is older than 3.12, which has no sys.monitoring` : null;

let repo = "";
let sha = "";
let runtime: RuntimeFile;

beforeAll(() => {
  repo = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-benchmark-runtime-")));
  cpSync(FIXTURE, repo, { recursive: true });
  for (const args of [["init", "-q"], ["add", "."], ["commit", "-q", "-m", "fixture"]]) {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  }
  sha = resolveCommit(repo, "HEAD")!;
  if (pythonMissing !== null) return;
  const out = path.join(repo, "..", `${path.basename(repo)}.json`);
  const r = spawnSync(PYTHON, ["-B", COLLECTOR, repo, out, SCRIPT], { cwd: repo, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`the collector failed: ${r.stderr}`);
  runtime = JSON.parse(readFileSync(out, "utf8")) as RuntimeFile;
  rmSync(out, { force: true });
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

/** The edges from one function to another, by their qualified names. */
const between = (caller: string, callee: string): RuntimeEdge[] => runtime.edges.filter((e) => e.caller[2] === caller && e.callee[2] === callee);

describe("runtime edge recall's arithmetic", () => {
  test("of the explicit calls that map to nodes, the share the graph links from the same node at the same line", () => {
    const calls = [
      { caller: 1, line: 3, callees: [10] },
      { caller: 1, line: 4, callees: [11] },
      { caller: 2, line: 8, callees: [12] },
      { unmapped: "the callee: a generator expression or a comprehension, which is no node" },
    ];
    const graph = [
      { src: 1, line: 3, dst: 10 },
      { src: 2, line: 8, dst: 99 },
    ];
    expect(runtimeEdgeRecall(calls, graph)).toEqual({ n: 1, of: 3, unmapped: { "the callee: a generator expression or a comprehension, which is no node": 1 }, otherLine: 0 });
  });

  test("a call the graph links at another line is a miss, and counted apart", () => {
    expect(runtimeEdgeRecall([{ caller: 1, line: 3, callees: [10] }], [{ src: 1, line: 5, dst: 10 }])).toEqual({ n: 0, of: 1, unmapped: {}, otherLine: 1 });
  });

  test("two runtime edges that map to the same call count once", () => {
    const twice = [
      { caller: 1, line: 3, callees: [10] },
      { caller: 1, line: 3, callees: [10] },
    ];
    expect(runtimeEdgeRecall(twice, [{ src: 1, line: 3, dst: 10 }])).toMatchObject({ n: 1, of: 1 });
  });

  test("a construction is found by an edge to the class or to its `__init__`", () => {
    const construct = [{ caller: 1, line: 3, callees: [20, 21] }];
    expect(runtimeEdgeRecall(construct, [{ src: 1, line: 3, dst: 21 }])).toMatchObject({ n: 1, of: 1 });
    expect(runtimeEdgeRecall(construct, [{ src: 1, line: 3, dst: 20 }])).toMatchObject({ n: 1, of: 1 });
  });

  test("no calls is a share of nothing", () => {
    expect(runtimeEdgeRecall([], [])).toEqual({ n: 0, of: 0, unmapped: {}, otherLine: 0 });
  });
});

describe("the collector", () => {
  if (pythonMissing !== null) {
    console.warn(`skipped: the runtime collector: ${pythonMissing}`);
    test.skip(`the runtime collector (skipped: ${pythonMissing})`, () => {});
    return;
  }

  test("the plain test script is one test, passed, and the collector made no fault", () => {
    expect(runtime.tests).toEqual({ passed: 1, failed: 0, errored: 0, skipped: 0 });
    expect(runtime.faults).toBe(0);
  });

  test("a call written as a call is explicit: a function, a method, and a decorated method", () => {
    expect(between("checkout", "price")).toEqual([{ caller: [CART, 30, "checkout"], callee: [CART, 5, "price"], line: 35, kind: "explicit", via: "call", count: 5 }]);
    // co_firstlineno of a decorated function is its first decorator's line, 17, not the `def`'s, 18.
    expect(between("checkout", "Cart.count")).toEqual([{ caller: [CART, 30, "checkout"], callee: [CART, 17, "Cart.count"], line: 32, kind: "explicit", via: "call", count: 1 }]);
    expect(between("<module>", "test_checkout")).toMatchObject([{ kind: "explicit", line: 9 }]);
  });

  test("a construction is explicit, to `__init__`, naming the class constructed", () => {
    expect(between("Cart.__add__", "Cart.__init__")).toEqual([{ caller: [CART, 21, "Cart.__add__"], callee: [CART, 10, "Cart.__init__"], line: 22, kind: "explicit", via: "construct", count: 1, class: [CART, "Cart"] }]);
  });

  test("a property, an operator and a call from a builtin are implicit", () => {
    expect(between("checkout", "Cart.total")).toMatchObject([{ kind: "implicit", via: "LOAD_ATTR", line: 31 }]);
    expect(between("checkout", "Cart.__add__")).toMatchObject([{ kind: "implicit", via: "BINARY_OP", line: 36 }]);
    // `sum(map(price, ...))`: map calls price, though the caller's instruction is a call, of sum.
    expect(between("Cart.total", "price")).toMatchObject([{ kind: "implicit", via: "a call of another callable", line: 15, count: 2 }]);
  });

  test("a generator resumed five times is called once, where it is made, and never again", () => {
    expect(runtime.edges.filter((e) => e.callee[2] === "numbers")).toEqual([{ caller: [CART, 30, "checkout"], callee: [CART, 25, "numbers"], line: 34, kind: "explicit", via: "call", count: 1 }]);
  });

  test("a call outside the repo, such as `len` or `list`, is no edge", () => {
    for (const e of runtime.edges) for (const end of [e.caller, e.callee]) expect([CART, SCRIPT]).toContain(end[0]);
  });
});

describe("runtime edges mapped to the graph", () => {
  if (pythonMissing !== null) {
    test.skip(`runtime edges mapped to the graph (skipped: ${pythonMissing})`, () => {});
    return;
  }

  test("a decorated function maps to its node, which starts at its decorator as co_firstlineno does", async () => {
    const got = await withGraph(repo, sha, {}, (db) => {
      const nodes = runtimeNodes(db);
      return { count: runtimeEndNode([CART, 17, "Cart.count"], "callee", nodes), byDef: runtimeEndNode([CART, 18, "Cart.count"], "callee", nodes), logged: runtimeEndNode([CART, 1, "logged"], "callee", nodes) };
    });
    expect(got.count).toMatchObject({ path: CART, name: "count", start: 17 });
    expect(got.byDef).toEqual({ unmapped: RUNTIME_UNMAPPED.none });
    expect(got.logged).toMatchObject({ name: "logged", start: 1 });
  });

  test("a module's top level and a class body are callers, mapped to the file and the type; a module is no callee", async () => {
    const got = await withGraph(repo, sha, {}, (db) => {
      const nodes = runtimeNodes(db);
      return {
        module: runtimeEndNode([SCRIPT, 1, "<module>"], "caller", nodes),
        body: runtimeEndNode([CART, 9, "Cart"], "caller", nodes),
        calleeModule: runtimeEndNode([SCRIPT, 1, "<module>"], "callee", nodes),
        genexpr: runtimeEndNode([CART, 15, "Cart.total.<locals>.<genexpr>"], "callee", nodes),
        other: runtimeEndNode(["elsewhere.py", 1, "f"], "callee", nodes),
      };
    });
    expect(got.module).toMatchObject({ path: SCRIPT, kind: "file" });
    expect(got.body).toMatchObject({ path: CART, kind: "type", name: "Cart" });
    expect(got.calleeModule).toEqual({ unmapped: RUNTIME_UNMAPPED.module });
    expect(got.genexpr).toEqual({ unmapped: RUNTIME_UNMAPPED.anonymous });
    expect(got.other).toEqual({ unmapped: RUNTIME_UNMAPPED.file });
  });

  test("every explicit edge of the fixture maps, and the graph's recall against them is counted", async () => {
    const got = await withGraph(repo, sha, {}, (db) => ({ calls: runtimeCalls(runtime.edges, runtimeNodes(db)), score: scoreRuntime(db, runtime) }));
    const explicit = runtime.edges.filter((e) => e.kind === "explicit");
    expect(got.calls).toHaveLength(explicit.length);
    expect(got.calls.filter((c) => "unmapped" in c)).toEqual([]);
    expect(got.score.recall.of).toBe(explicit.length);
    // Of the 8, name-based resolution misses two: `cart.count()` on a parameter whose type is not
    // written, and `@logged`, which runs as a call but which the graph counts as a use (CODE_GRAPH.md,
    // "What a call is"). Both constructions are found by the graph's edge to the class.
    expect(got.score.recall).toEqual({ n: 6, of: 8, unmapped: {}, otherLine: 0 });
    expect(got.score.detail[0]).toContain(`${explicit.length} explicit edges, ${runtime.edges.length - explicit.length} implicit (not scored)`);
  });
});
