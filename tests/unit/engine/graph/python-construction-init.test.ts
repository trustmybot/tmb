// A Python construction in type-based resolution (README.md, "Calls"): `C(...)` keeps the class as
// its target and gains, as a further target and a must edge, the one `__init__` def Python's lookup
// proves runs: C's own, or the first one C's method resolution order reaches. When any step of the
// proof fails, a decorated class, a binding other than one plain def, a `__new__`, a metaclass, a
// library class first, or a def held by a function, the construction reaches the class alone. The
// fixtures are small programs of their own; each expectation is read off the rule.
import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildLayer } from "../../../../src/engine/graph/build.ts";
import { openGraphDb } from "../../../../src/engine/graph/database/db.ts";
import { installPinnedTools } from "../../../lib/pinned-tools.ts";
import { git } from "../../../lib/git.ts";
import { restoreEnv, setEnv } from "../../../lib/env.ts";

setDefaultTimeout(30_000);

// Type-based resolution loads pyright from tmb's tools folder; the setup installs tmb's pinned copy there.
beforeAll(installPinnedTools);

let project: string;
let bin: string;
let gitOnly: string;

const lines = (...l: string[]) => `${l.join("\n")}\n`;

function commit(files: Record<string, string>): string {
  for (const [file, text] of Object.entries({ ".gitignore": ".tmb/\n", ...files })) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "first");
  return git(project, "rev-parse", "HEAD");
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-construction-init-")));
  bin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-construction-init-bin-")));
  gitOnly = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-construction-init-git-")));
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  symlinkSync(realGit, path.join(gitOnly, "git"));
  // A stand-in Python on the PATH that names no package folder: the standard library's stubs are all pyright reads outside the repo.
  const python = path.join(bin, "python3");
  writeFileSync(python, `#!/bin/sh\necho '${JSON.stringify({ path: [], prefix: "/fake/prefix" })}'\n`);
  chmodSync(python, 0o755);
  setEnv("PATH", `${bin}${path.delimiter}${gitOnly}`);
  git(project, "init", "-q", "-b", "main");
});

afterEach(() => {
  restoreEnv();
  rmSync(project, { recursive: true, force: true });
  rmSync(bin, { recursive: true, force: true });
  rmSync(gitOnly, { recursive: true, force: true });
});

type Row = { file: string; src: string; dst_name: string; line: number; pos: number; dst: string | null; call_state: string | null; strategy: string; kind: string };

async function typeBased(files: Record<string, string>): Promise<{ db: Database; rows: Row[] }> {
  const sha = commit(files);
  const db = openGraphDb(project, null);
  const stats = await buildLayer(db, project, sha, "b", { force: true, strategy: "type-based" });
  expect(stats.strategyNote).toBeNull();
  const rows = db
    .query(
      `SELECT s.path AS file, s.qualified_name AS src, e.dst_name, e.line, e.pos, d.path || ':' || d.qualified_name AS dst, e.call_state, e.strategy, e.kind
       FROM edges e JOIN symbols s ON s.id = e.src_id LEFT JOIN symbols d ON d.id = e.dst_id
       WHERE e.layer = 'b' ORDER BY s.path, e.line, e.pos, d.qualified_name`,
    )
    .all() as Row[];
  return { db, rows };
}

/**
 * The call of `name` written on `line` of `file`: its state and every node it reaches, the call's
 * own row first. The state is on the call's first row alone; each further target is a row of its own
 * at the call's place, with no state.
 */
function callAt(rows: Row[], file: string, name: string, line: number): { state: string; target: string | null; more: string[] } {
  const found = rows.filter((r) => r.file === file && r.dst_name === name && r.line === line && (r.kind === "calls" || r.kind === "instantiates"));
  const own = found.filter((r) => r.call_state !== null);
  if (own.length !== 1) throw new Error(`${own.length} calls of ${name} on ${file}:${line}: ${JSON.stringify(found)}`);
  // Every row of the call is at the same place.
  expect(new Set(found.map((r) => `${r.src}:${r.pos}`)).size).toBe(1);
  return { state: own[0]!.call_state!, target: own[0]!.dst, more: found.filter((r) => r.call_state === null).map((r) => r.dst!).sort() };
}

const withInit = (cls: string, init: string) => ({ state: "resolved", target: cls, more: [init] });
const alone = (cls: string) => ({ state: "resolved", target: cls, more: [] });

describe("a construction reaches the class and the __init__ that runs", () => {
  const SHAPES = lines(
    "class Base:", // 1
    "    def __init__(self, n=0):",
    "        self.n = n",
    "",
    "", // 5
    "class Child(Base):",
    "    pass",
    "",
    "",
    "class Grandchild(Child):", // 10
    "    pass",
    "",
    "",
    "class Left:",
    "    def __init__(self):", // 15
    "        self.side = 1",
    "",
    "",
    "class Right:",
    "    def __init__(self):", // 20
    "        self.side = 2",
    "",
    "",
    "class Both(Left, Right):",
    "    pass", // 25
    "",
    "",
    "class Via(Base):",
    "    pass",
    "", // 30
    "",
    "class Own(Base):",
    "    def __init__(self):",
    "        super().__init__(1)",
    "", // 35
    "",
    "class Diamond(Via, Own):",
    "    pass",
    "",
    "", // 40
    "class Typed(metaclass=type):",
    "    def __init__(self):",
    "        self.t = 1",
    "",
    "", // 45
    "class Wrap:",
    "    def __init__(self, f):",
    "        self.f = f",
    "",
    "", // 50
    "@Wrap",
    "def wrapped():",
    "    return 0",
    "",
    "", // 55
    "def go():",
    "    Base()",
    "    Child()",
    "    Grandchild()",
    "    Both()", // 60
    "    Diamond()",
    "    Typed()",
    "    return 0",
  );

  test("a class's own __init__, one level and two levels up, and through multiple inheritance in method resolution order", async () => {
    const { db, rows } = await typeBased({ "pkg/__init__.py": "", "pkg/shapes.py": SHAPES });
    expect(callAt(rows, "pkg/shapes.py", "Base", 57)).toEqual(withInit("pkg/shapes.py:Base", "pkg/shapes.py:Base.__init__"));
    expect(callAt(rows, "pkg/shapes.py", "Child", 58)).toEqual(withInit("pkg/shapes.py:Child", "pkg/shapes.py:Base.__init__"));
    expect(callAt(rows, "pkg/shapes.py", "Grandchild", 59)).toEqual(withInit("pkg/shapes.py:Grandchild", "pkg/shapes.py:Base.__init__"));
    // The first base in the order decides: Left before Right.
    expect(callAt(rows, "pkg/shapes.py", "Both", 60)).toEqual(withInit("pkg/shapes.py:Both", "pkg/shapes.py:Left.__init__"));
    // Diamond, Via, Own, Base: Own comes before Base in the order, so Own's __init__ runs.
    expect(callAt(rows, "pkg/shapes.py", "Diamond", 61)).toEqual(withInit("pkg/shapes.py:Diamond", "pkg/shapes.py:Own.__init__"));
    // Naming `type` as the metaclass is the default one.
    expect(callAt(rows, "pkg/shapes.py", "Typed", 62)).toEqual(withInit("pkg/shapes.py:Typed", "pkg/shapes.py:Typed.__init__"));
    db.close();
  });

  test("a bare decorator line that is a class calls it, and runs its __init__", async () => {
    const { db, rows } = await typeBased({ "pkg/__init__.py": "", "pkg/shapes.py": SHAPES });
    expect(callAt(rows, "pkg/shapes.py", "Wrap", 51)).toEqual(withInit("pkg/shapes.py:Wrap", "pkg/shapes.py:Wrap.__init__"));
    db.close();
  });

  test("a construction of an imported class, by name and through a module's attribute, reaches the inherited __init__", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/shapes.py": SHAPES,
      "app/__init__.py": "",
      "app/main.py": lines("import pkg.shapes as shapes", "from pkg.shapes import Child", "", "", "def go():", "    Child()", "    return shapes.Grandchild()"),
    });
    expect(callAt(rows, "app/main.py", "Child", 6)).toEqual(withInit("pkg/shapes.py:Child", "pkg/shapes.py:Base.__init__"));
    expect(callAt(rows, "app/main.py", "Grandchild", 7)).toEqual(withInit("pkg/shapes.py:Grandchild", "pkg/shapes.py:Base.__init__"));
    db.close();
  });
});

describe("a construction reaches the class alone when the __init__ that runs is not proven", () => {
  const CASES = lines(
    "from dataclasses import dataclass", // 1
    "",
    "",
    "class Base:",
    "    def __init__(self):", // 5
    "        self.n = 0",
    "",
    "",
    "class Plain:",
    "    pass", // 10
    "",
    "",
    "class Failure(Exception):",
    "    pass",
    "", // 15
    "",
    "class LibraryFirst(Exception, Base):",
    "    pass",
    "",
    "", // 20
    "@dataclass",
    "class Record:",
    "    n: int = 0",
    "",
    "", // 25
    "@dataclass",
    "class RecordOfBase(Base):",
    "    pass",
    "",
    "", // 30
    "def keep(cls):",
    "    return cls",
    "",
    "",
    "@keep", // 35
    "class Kept:",
    "    def __init__(self):",
    "        self.k = 1",
    "",
    "", // 40
    "class BelowKept(Kept):",
    "    pass",
    "",
    "",
    "def setup(self):", // 45
    "    self.a = 1",
    "",
    "",
    "class Assigned:",
    "    __init__ = setup", // 50
    "",
    "",
    "class BelowAssigned(Assigned):",
    "    pass",
    "", // 55
    "",
    "FLAG = True",
    "",
    "",
    "class Guarded:", // 60
    "    if FLAG:",
    "        def __init__(self):",
    "            self.g = 1",
    "",
    "", // 65
    "class Tried:",
    "    try:",
    "        def __init__(self):",
    "            self.t = 1",
    "    except Exception:", // 70
    "        pass",
    "",
    "",
    "class Fresh:",
    "    def __new__(cls):", // 75
    "        return super().__new__(cls)",
    "",
    "    def __init__(self):",
    "        self.f = 1",
    "", // 80
    "",
    "class BelowFresh(Fresh):",
    "    def __init__(self):",
    "        self.b = 1",
    "", // 85
    "",
    "class Meta(type):",
    "    pass",
    "",
    "", // 90
    "class Measured(metaclass=Meta):",
    "    def __init__(self):",
    "        self.m = 1",
    "",
    "", // 95
    "def keep_fn(f):",
    "    return f",
    "",
    "",
    "class DecoratedDef:", // 100
    "    @keep_fn",
    "    def __init__(self):",
    "        self.d = 1",
    "",
    "", // 105
    "class Factory(Base):",
    "    @classmethod",
    "    def make(cls):",
    "        return cls()",
    "", // 110
    "",
    "def go():",
    "    Plain()",
    "    Failure()",
    "    LibraryFirst()", // 115
    "    Record()",
    "    RecordOfBase()",
    "    Kept()",
    "    BelowKept()",
    "    Assigned()", // 120
    "    BelowAssigned()",
    "    Guarded()",
    "    Tried()",
    "    Fresh()",
    "    BelowFresh()", // 125
    "    Measured()",
    "    DecoratedDef()",
    "    return 0",
  );

  test("no class of the repo in the order binds __init__, or a library class comes first", async () => {
    const { db, rows } = await typeBased({ "pkg/__init__.py": "", "pkg/cases.py": CASES });
    expect(callAt(rows, "pkg/cases.py", "Plain", 113)).toEqual(alone("pkg/cases.py:Plain"));
    expect(callAt(rows, "pkg/cases.py", "Failure", 114)).toEqual(alone("pkg/cases.py:Failure"));
    expect(callAt(rows, "pkg/cases.py", "LibraryFirst", 115)).toEqual(alone("pkg/cases.py:LibraryFirst"));
    db.close();
  });

  test("a class in the order is decorated: the decorated class itself, a class below it, and a decorated class with a written __init__", async () => {
    const { db, rows } = await typeBased({ "pkg/__init__.py": "", "pkg/cases.py": CASES });
    expect(callAt(rows, "pkg/cases.py", "Record", 116)).toEqual(alone("pkg/cases.py:Record"));
    expect(callAt(rows, "pkg/cases.py", "RecordOfBase", 117)).toEqual(alone("pkg/cases.py:RecordOfBase"));
    expect(callAt(rows, "pkg/cases.py", "Kept", 118)).toEqual(alone("pkg/cases.py:Kept"));
    expect(callAt(rows, "pkg/cases.py", "BelowKept", 119)).toEqual(alone("pkg/cases.py:BelowKept"));
    db.close();
  });

  test("__init__ bound by assignment, under `if`, under `try`, or as a decorated def", async () => {
    const { db, rows } = await typeBased({ "pkg/__init__.py": "", "pkg/cases.py": CASES });
    expect(callAt(rows, "pkg/cases.py", "Assigned", 120)).toEqual(alone("pkg/cases.py:Assigned"));
    expect(callAt(rows, "pkg/cases.py", "BelowAssigned", 121)).toEqual(alone("pkg/cases.py:BelowAssigned"));
    expect(callAt(rows, "pkg/cases.py", "Guarded", 122)).toEqual(alone("pkg/cases.py:Guarded"));
    expect(callAt(rows, "pkg/cases.py", "Tried", 123)).toEqual(alone("pkg/cases.py:Tried"));
    expect(callAt(rows, "pkg/cases.py", "DecoratedDef", 127)).toEqual(alone("pkg/cases.py:DecoratedDef"));
    db.close();
  });

  test("a class in the order defines __new__, or the class names a metaclass", async () => {
    const { db, rows } = await typeBased({ "pkg/__init__.py": "", "pkg/cases.py": CASES });
    expect(callAt(rows, "pkg/cases.py", "Fresh", 124)).toEqual(alone("pkg/cases.py:Fresh"));
    expect(callAt(rows, "pkg/cases.py", "BelowFresh", 125)).toEqual(alone("pkg/cases.py:BelowFresh"));
    expect(callAt(rows, "pkg/cases.py", "Measured", 126)).toEqual(alone("pkg/cases.py:Measured"));
    db.close();
  });

  test("`cls()` in a classmethod adds no __init__", async () => {
    const { db, rows } = await typeBased({ "pkg/__init__.py": "", "pkg/cases.py": CASES });
    expect(callAt(rows, "pkg/cases.py", "cls", 109).more).toEqual([]);
    db.close();
  });

  test("a class defined inside a function adds no __init__", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/inner.py": lines("def build():", "    class Inner:", "        def __init__(self):", "            self.i = 1", "", "    return Inner()"),
    });
    expect(callAt(rows, "pkg/inner.py", "Inner", 6).more).toEqual([]);
    db.close();
  });
});
