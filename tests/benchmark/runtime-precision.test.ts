// Runtime must-edge precision (tests/benchmark/README.md, "May edges are scored apart"; CODE_GRAPH.md,
// Benchmark detail): each must edge judged against the calls seen at runtime from its node on its line,
// as judged, and again with may edges and without targets that are never what runs. The rules first on
// plain data, then the targets read from a built graph, then the lines scoreRuntime prints. Every
// fixture is invented, and every expectation written from the rule by hand.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BASE_LAYER } from "../../src/engine/graph/database/db.ts";
import { resolveCommit } from "../../src/engine/graph/git-source.ts";
import { withGraph } from "./graph.ts";
import { classBases, graphLinks, mustEdgeVerdicts, NOT_JUDGED_TARGETS, type NotJudgedTarget, type RuntimeNode, runtimeNodes, scoreRuntime, targetsThatCannotRun } from "./python.ts";
import { RUNTIME_VERSION, type RuntimeEdge, type RuntimeFile } from "./python_runtime.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** A folder of the given files, committed, and its commit. */
function commitFixture(prefix: string, sources: Record<string, string>): { dir: string; commit: string } {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  for (const [file, text] of Object.entries(sources)) writeFileSync(path.join(dir, file), text);
  for (const args of [["init", "-q"], ["add", "."], ["commit", "-q", "-m", "fixture"]]) {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  }
  return { dir, commit: resolveCommit(dir, "HEAD")! };
}

const NONE: ReadonlyMap<number, NotJudgedTarget> = new Map();
const NO_ROLL: ReadonlyMap<number, number> = new Map();
const call = (caller: number, line: number, callees: number[], lines?: readonly [number, number]) => ({ caller, line, callees, ...(lines === undefined ? {} : { lines }) });

describe("must edges judged against the calls seen at runtime, as judged", () => {
  test("right when an explicit call from the same node on the line reached the target, contradicted when calls stand there and none did, unseen when none stands there", () => {
    const must = [
      { src: 1, line: 3, dst: 10 }, // reached: right
      { src: 1, line: 4, dst: 11 }, // an explicit call there reached 12: contradicted
      { src: 1, line: 5, dst: 13 }, // only an implicit call there: contradicted
      { src: 1, line: 6, dst: 14 }, // no call there: unseen
      { src: 2, line: 3, dst: 10 }, // another node's line 3: unseen
    ];
    const got = mustEdgeVerdicts(must, [], [call(1, 3, [10]), call(1, 4, [12])], [call(1, 5, [13])], NO_ROLL, NONE);
    expect(got.asJudged).toEqual({ right: 1, contradicted: 2, unseen: 2 });
  });

  test("an implicit call that reached the target does not make the edge right", () => {
    const got = mustEdgeVerdicts([{ src: 1, line: 5, dst: 13 }], [], [], [call(1, 5, [13])], NO_ROLL, NONE);
    expect(got.asJudged).toEqual({ right: 0, contradicted: 1, unseen: 0 });
  });

  test("a call into a nested def counts for the named symbol around it, and two defs nested in the same one count for each other", () => {
    // 20 is a named function; 21 and 22 are defs nested in it.
    const around = new Map([
      [21, 20],
      [22, 20],
    ]);
    const must = [
      { src: 1, line: 3, dst: 20 },
      { src: 1, line: 4, dst: 22 },
    ];
    const calls = [call(1, 3, [21]), call(1, 4, [21])];
    expect(mustEdgeVerdicts(must, [], calls, [], around, NONE).asJudged).toEqual({ right: 2, contradicted: 0, unseen: 0 });
    expect(mustEdgeVerdicts(must, [], calls, [], NO_ROLL, NONE).asJudged).toEqual({ right: 0, contradicted: 2, unseen: 0 });
  });

  test("a call that spans lines stands on each line of its span, and no further", () => {
    const must = [
      { src: 1, line: 5, dst: 10 },
      { src: 1, line: 7, dst: 10 },
      { src: 1, line: 8, dst: 10 },
    ];
    expect(mustEdgeVerdicts(must, [], [call(1, 7, [10], [5, 7])], [], NO_ROLL, NONE).asJudged).toEqual({ right: 2, contradicted: 0, unseen: 1 });
  });

  test("a call whose ends map to no node stands nowhere, and no must edges is nothing judged", () => {
    expect(mustEdgeVerdicts([{ src: 1, line: 3, dst: 10 }], [], [{ unmapped: "the callee: no node starts on its line" }], [], NO_ROLL, NONE).asJudged).toEqual({ right: 0, contradicted: 0, unseen: 1 });
    expect(mustEdgeVerdicts([], [], [call(1, 3, [10])], [], NO_ROLL, NONE)).toEqual({
      asJudged: { right: 0, contradicted: 0, unseen: 0 },
      withMay: { right: 0, rightByMay: 0, notJudged: { variable: 0, protocol: 0, abstract: 0, unnamedClass: 0 }, contradicted: 0, implicitConfirms: 0, unseen: 0 },
    });
  });
});

describe("must edges judged with may edges and without targets that cannot run", () => {
  test("a contradicted must edge to a base-class method is right when a may edge of the same node and line names the override a call there reached", () => {
    // `pump.start()` on line 3: a must edge to Pump.start (10), may edges to Rotary.start (11) and Piston.start (12); the tests ran Rotary.start.
    const must = [{ src: 1, line: 3, dst: 10 }];
    const may = [
      { src: 1, line: 3, dst: 11 },
      { src: 1, line: 3, dst: 12 },
    ];
    const got = mustEdgeVerdicts(must, may, [call(1, 3, [11])], [], NO_ROLL, NONE);
    // The row as judged does not move.
    expect(got.asJudged).toEqual({ right: 0, contradicted: 1, unseen: 0 });
    expect(got.withMay).toMatchObject({ right: 0, rightByMay: 1, contradicted: 0 });
  });

  test("an implicit call reaching the may edge's target, or a def nested in it, counts too", () => {
    const must = [{ src: 1, line: 3, dst: 10 }];
    expect(mustEdgeVerdicts(must, [{ src: 1, line: 3, dst: 11 }], [], [call(1, 3, [11])], NO_ROLL, NONE).withMay.rightByMay).toBe(1);
    expect(mustEdgeVerdicts(must, [{ src: 1, line: 3, dst: 11 }], [call(1, 3, [31])], [], new Map([[31, 11]]), NONE).withMay.rightByMay).toBe(1);
  });

  test("it stays contradicted when no may edge does: none there, one of another line or node, or one whose target no call reached", () => {
    const must = [{ src: 1, line: 3, dst: 10 }];
    const ran = [call(1, 3, [11])];
    for (const may of [[], [{ src: 1, line: 4, dst: 11 }], [{ src: 2, line: 3, dst: 11 }], [{ src: 1, line: 3, dst: 12 }]]) {
      expect(mustEdgeVerdicts(must, may, ran, [], NO_ROLL, NONE).withMay).toMatchObject({ rightByMay: 0, contradicted: 1 });
    }
  });

  test("a contradicted edge whose target cannot run is not judged, counted in its own class; a right or unseen one is counted as before", () => {
    const cannotRun = new Map<number, NotJudgedTarget>([
      [10, "variable"],
      [11, "protocol"],
      [12, "abstract"],
      [13, "unnamedClass"],
    ]);
    const must = [10, 11, 12, 13].map((dst, i) => ({ src: 1, line: 3 + i, dst }));
    const ran = [3, 4, 5, 6].map((line) => call(1, line, [99]));
    const got = mustEdgeVerdicts([...must, { src: 1, line: 9, dst: 10 }, { src: 1, line: 10, dst: 13 }], [], [...ran, call(1, 9, [10])], [], NO_ROLL, cannotRun);
    expect(got.asJudged).toEqual({ right: 1, contradicted: 4, unseen: 1 });
    expect(got.withMay).toEqual({ right: 1, rightByMay: 0, notJudged: { variable: 1, protocol: 1, abstract: 1, unnamedClass: 1 }, contradicted: 0, implicitConfirms: 0, unseen: 1 });
  });

  test("a may edge that names what ran is counted before the target's class", () => {
    const got = mustEdgeVerdicts([{ src: 1, line: 3, dst: 10 }], [{ src: 1, line: 3, dst: 11 }], [call(1, 3, [11])], [], NO_ROLL, new Map([[10, "abstract" as const]]));
    expect(got.withMay).toMatchObject({ rightByMay: 1, notJudged: { abstract: 0 } });
  });

  test("still contradicted counts how many an implicit call confirms", () => {
    const must = [
      { src: 1, line: 3, dst: 10 },
      { src: 1, line: 4, dst: 10 },
    ];
    const got = mustEdgeVerdicts(must, [], [call(1, 3, [12]), call(1, 4, [12])], [call(1, 3, [10])], NO_ROLL, NONE);
    expect(got.withMay).toMatchObject({ contradicted: 2, implicitConfirms: 1 });
  });
});

describe("a class's bases read from its signature", () => {
  test("each base's dotted name, its subscript dropped, keyword arguments and starred ones left out", () => {
    expect(classBases("class Sink(Protocol):")).toEqual(["Protocol"]);
    expect(classBases("class Source( Tank, typing_extensions.Protocol[int, str], ):")).toEqual(["Tank", "typing_extensions.Protocol"]);
    expect(classBases("class Meta(Base, metaclass=Registry, *extra):")).toEqual(["Base"]);
    expect(classBases("class Box[T](Generic[T]):")).toEqual(["Generic"]);
  });

  test("a class with no parentheses, or a signature of another shape, has none", () => {
    expect(classBases("class Plain:")).toEqual([]);
    expect(classBases("def f(a, b):")).toEqual([]);
  });
});

describe("targets that are never what runs, read from a built graph", () => {
  const SOURCES: Record<string, string> = {
    "ports.py": [
      "from typing import Protocol", // 1
      "import typing_extensions", // 2
      "", // 3
      "", // 4
      "class Sink(Protocol):", // 5
      "    def put(self, x): ...", // 6
      "", // 7
      "", // 8
      "class Source(typing_extensions.Protocol[int]):", // 9
      "    def take(self): ...", // 10
      "",
    ].join("\n"),
    "pumps.py": [
      "import abc", // 1
      "from abc import ABC, abstractmethod", // 2
      "", // 3
      "", // 4
      "class Pump(ABC):", // 5
      "    @abstractmethod", // 6
      "    def start(self): ...", // 7
      "", // 8
      "    @abc.abstractmethod", // 9
      "    def halt(self): ...", // 10
      "", // 11
      "    def reset(self):", // 12
      "        return 0", // 13
      "",
    ].join("\n"),
    "marks.py": ["def abstractmethod(f):", "    return f", ""].join("\n"),
    "lookalike.py": [
      "from marks import abstractmethod", // 1
      "", // 2
      "", // 3
      "class Protocol:", // 4
      "    def put(self, x):", // 5
      "        return x", // 6
      "", // 7
      "", // 8
      "class Valve(Protocol):", // 9
      "    def put(self, x):", // 10
      "        return x", // 11
      "", // 12
      "    @abstractmethod", // 13
      "    def shut(self):", // 14
      "        return 1", // 15
      "",
    ].join("\n"),
    "tanks.py": [
      "from dataclasses import dataclass", // 1
      "from typing import NamedTuple", // 2
      "", // 3
      "", // 4
      "class Coord(NamedTuple):", // 5
      "    x: int", // 6
      "", // 7
      "", // 8
      "@dataclass", // 9
      "class Seed:", // 10
      "    n: int", // 11
      "", // 12
      "", // 13
      "class Fault(Exception):", // 14
      "    pass", // 15
      "", // 16
      "", // 17
      "class Tank:", // 18
      "    def __init__(self):", // 19
      "        self.level = 0", // 20
      "", // 21
      "", // 22
      "class BigTank(Tank):", // 23
      "    pass", // 24
      "", // 25
      "", // 26
      "def build():", // 27
      "    class Part:", // 28
      "        def __init__(self):", // 29
      "            pass", // 30
      "    return Part()", // 31
      "", // 32
      "", // 33
      "limit = 3", // 34
      "",
    ].join("\n"),
  };
  let fixture = { dir: "", commit: "" };
  beforeAll(() => {
    fixture = commitFixture("tmb-benchmark-must-targets-", SOURCES);
  });
  afterAll(() => rmSync(fixture.dir, { recursive: true, force: true }));

  test("a variable, a Protocol's method, an abstract method and a class the runtime cannot name are each their own class; a class or decorator merely named like one is none", async () => {
    const got = await withGraph(fixture.dir, fixture.commit, {}, (db) => {
      const nodes = runtimeNodes(db);
      const cannotRun = targetsThatCannotRun(db);
      const rows = db.query("SELECT id, path, qualified_name AS qualified FROM symbols WHERE layer = ? AND kind != 'file'").all(BASE_LAYER) as { id: number; path: string; qualified: string }[];
      return { nodes, classes: Object.fromEntries(rows.map((r) => [`${r.path} ${r.qualified}`, cannotRun.get(r.id) ?? "judged"])) };
    });
    expect(got.nodes.size).toBe(5);
    expect(got.classes).toMatchObject({
      // A class with no __init__ or __new__ in its repo chain, a Protocol and an ABC among them.
      "ports.py Sink": "unnamedClass",
      "pumps.py Pump": "unnamedClass",
      "ports.py Sink.put": "protocol",
      "ports.py Source.take": "protocol",
      "pumps.py Pump.start": "abstract",
      "pumps.py Pump.halt": "abstract",
      "pumps.py Pump.reset": "judged",
      "marks.py abstractmethod": "judged",
      "lookalike.py Protocol.put": "judged",
      "lookalike.py Valve.put": "judged",
      "lookalike.py Valve.shut": "judged",
      "tanks.py Coord": "unnamedClass",
      "tanks.py Coord.x": "variable",
      "tanks.py Seed": "unnamedClass",
      "tanks.py Fault": "unnamedClass",
      "tanks.py Tank": "judged",
      "tanks.py Tank.__init__": "judged",
      "tanks.py Tank.level": "variable",
      "tanks.py BigTank": "judged",
      "tanks.py build": "judged",
      "tanks.py Part": "unnamedClass",
      "tanks.py Part.__init__": "unnamedClass",
      "tanks.py limit": "variable",
    });
  });
});

describe("scoreRuntime prints both rows of must-edge precision and the classes", () => {
  const SOURCES: Record<string, string> = {
    "plant.py": [
      "from abc import ABC, abstractmethod", // 1
      "", // 2
      "", // 3
      "class Pump(ABC):", // 4
      "    @abstractmethod", // 5
      "    def start(self): ...", // 6
      "", // 7
      "", // 8
      "class Rotary(Pump):", // 9
      "    def start(self):", // 10
      "        return 1", // 11
      "", // 12
      "", // 13
      "class Gauge:", // 14
      "    pass", // 15
      "", // 16
      "", // 17
      "def level():", // 18
      "    return 2", // 19
      "", // 20
      "", // 21
      "def drain():", // 22
      "    return 3", // 23
      "", // 24
      "", // 25
      "def operate(p: Pump):", // 26
      "    level()", // 27
      "    Gauge()", // 28
      "    p.start()", // 29
      "    drain()", // 30
      "    level()", // 31
      "",
    ].join("\n"),
  };
  const OPERATE: RuntimeEdge["caller"] = ["plant.py", 26, "operate"];
  const LEVEL: RuntimeEdge["callee"] = ["plant.py", 18, "level"];
  const DRAIN: RuntimeEdge["callee"] = ["plant.py", 22, "drain"];
  const ROTARY: RuntimeEdge["callee"] = ["plant.py", 10, "Rotary.start"];
  const answer: RuntimeFile = {
    version: RUNTIME_VERSION,
    python: "3.12",
    command: [],
    tests: { passed: 1, failed: 0, errored: 0, skipped: 0 },
    faults: 0,
    errors: [],
    edges: [
      // `level()`: right.
      { caller: OPERATE, callee: LEVEL, line: 27, kind: "explicit", via: "call", count: 1 },
      // `Gauge()` writes no __init__, so no explicit call names it; an implicit call stands on the line.
      { caller: OPERATE, callee: LEVEL, line: 28, kind: "implicit", via: "property", count: 1 },
      // `p.start()` ran Rotary.start, which a may edge names.
      { caller: OPERATE, callee: ROTARY, line: 29, kind: "explicit", via: "call", count: 1 },
      // `drain()`: an explicit call to another node, and an implicit one to drain.
      { caller: OPERATE, callee: LEVEL, line: 30, kind: "explicit", via: "call", count: 1 },
      { caller: OPERATE, callee: DRAIN, line: 30, kind: "implicit", via: "property", count: 1 },
      // Line 31 never ran.
    ],
  };
  let fixture = { dir: "", commit: "" };
  beforeAll(() => {
    fixture = commitFixture("tmb-benchmark-must-precision-", SOURCES);
  });
  afterAll(() => rmSync(fixture.dir, { recursive: true, force: true }));

  test("as judged, then with may edges and without targets that cannot run, each class with its count", async () => {
    const got = await withGraph(fixture.dir, fixture.commit, {}, (db) => {
      const nodes = runtimeNodes(db);
      const id = (qualified: string) => nodes.get("plant.py")!.find((n: RuntimeNode) => n.qualified === qualified)!.id;
      // `p.start()`: a must edge to Pump.start and a may edge to Rotary.start, written by hand as the build writes them.
      if (!graphLinks(db, nodes).some((g) => g.line === 29)) {
        db.prepare("INSERT INTO edges (layer, src_id, dst_id, dst_name, kind, resolution, line, pos, call_state) VALUES (?, ?, ?, 'start', 'calls', 'exact', 29, 600, 'resolved')").run(BASE_LAYER, id("operate"), id("Pump.start"));
      }
      db.prepare("INSERT INTO may_edges (layer, src_id, dst_id, kind, line, pos, candidates, rule) VALUES (?, ?, ?, 'calls', 29, 600, 1, 'override')").run(BASE_LAYER, id("operate"), id("Rotary.start"));
      return { links: graphLinks(db, nodes).filter((g) => g.src === id("operate")).length, score: scoreRuntime(db, answer) };
    });
    // level, Gauge, p.start, drain, level.
    expect(got.links).toBe(5);
    expect(got.score.must.asJudged).toEqual({ right: 1, contradicted: 3, unseen: 1 });
    expect(got.score.must.withMay).toEqual({ right: 1, rightByMay: 1, notJudged: { variable: 0, protocol: 0, abstract: 0, unnamedClass: 1 }, contradicted: 1, implicitConfirms: 1, unseen: 1 });
    expect(got.score.detail).toContain("runtime must-edge precision, as judged: 1 right, 3 contradicted, 25.0% (1/4) right; 1 unseen, on lines where no call from their node was seen, not judged");
    expect(got.score.detail).toContain(
      "runtime must-edge precision, judged with may edges and without targets that cannot run: 1 right, 1 right by a may edge, 1 still contradicted (1 of them confirmed by an implicit call), 66.7% (2/3) right; 1 not judged, a target that is never what runs; 1 unseen, not judged",
    );
    for (const [k, n] of [["variable", 0], ["protocol", 0], ["abstract", 0], ["unnamedClass", 1]] as const) expect(got.score.detail).toContain(`runtime must edges not judged, ${NOT_JUDGED_TARGETS[k]}: ${n}`);
  });
});
