// A Python call whose callee is a value, in type-based resolution (CODE_GRAPH.md, "A called value
// resolves by its type"): when pyright's definition of the callee is a variable, a parameter or an
// attribute of the repo, which is no node, the call is answered from the type pyright gives the
// callee where the call is. One function or bound method of the repo is that function's node when
// every binding of the callee is a plain alias that pyright's definition names as it; an
// instance is the `__call__` its class gives; a class object is what a direct call of the class
// gets when its bindings prove that one class; an alias of a bound method gets the direct call's may
// edges; a type declared only outside the repo is external; anything else stays unresolved. The
// fixtures are small programs of their own; each expectation is read off the rule, not off the
// graph's output.
import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildLayer, EXTRACTOR_VERSION } from "../../../../src/engine/graph/build.ts";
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

function write(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
}

function commit(files: Record<string, string>): string {
  write({ ".gitignore": ".tmb/\n", ...files });
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "first");
  return git(project, "rev-parse", "HEAD");
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-called-")));
  bin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-called-bin-")));
  gitOnly = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-called-git-")));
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

type CallRow = { src: string; dst_name: string; dst: string | null; call_state: string; resolution: string; strategy: string };

function calls(db: Database): CallRow[] {
  return db
    .query(
      `SELECT s.path || ':' || s.qualified_name AS src, e.dst_name, d.path || ':' || d.qualified_name AS dst, e.call_state, e.resolution, e.strategy
       FROM edges e JOIN symbols s ON s.id = e.src_id LEFT JOIN symbols d ON d.id = e.dst_id
       WHERE e.layer = 'b' AND e.call_state IS NOT NULL ORDER BY s.path, e.line, e.dst_name`,
    )
    .all() as CallRow[];
}

function call(rows: CallRow[], src: string, name: string): CallRow {
  const found = rows.filter((r) => r.src === src && r.dst_name === name);
  if (found.length !== 1) throw new Error(`${found.length} calls of ${name} in ${src}: ${JSON.stringify(rows.filter((r) => r.src === src))}`);
  return found[0]!;
}

function mayEdgeCount(db: Database): number {
  return (db.query("SELECT COUNT(*) AS n FROM may_edges WHERE layer = 'b'").get() as { n: number }).n;
}

async function typeBased(files: Record<string, string>) {
  const sha = commit(files);
  const db = openGraphDb(project, null);
  const stats = await buildLayer(db, project, sha, "b", { force: true, strategy: "type-based" });
  expect(stats.strategyNote).toBeNull();
  return { db, rows: calls(db) };
}

const resolvedTo = (dst: string) => ({ dst, call_state: "resolved", strategy: "type-based" });
const unresolved = { dst: null, call_state: "unresolved", strategy: "type-based" };
const external = { dst: null, call_state: "external", strategy: "type-based" };

describe("a value bound to one function of the repo", () => {
  test("a local alias of a function, a bound method held in a variable and an attribute holding a function each get a must edge to the function", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/work.py": lines(
        "def g():",
        "    return 0",
        "",
        "",
        "class Worker:",
        "    def method(self):",
        "        return 1",
        "",
        "",
        "class Holder:",
        "    def __init__(self):",
        "        self.handler = g",
        "",
        "    def fire(self):",
        "        return self.handler()",
        "",
        "",
        "def alias():",
        "    f = g",
        "    return f()",
        "",
        "",
        "def bound(obj: Worker):",
        "    m = obj.method",
        "    return m()",
      ),
    });
    expect(call(rows, "pkg/work.py:alias", "f")).toMatchObject(resolvedTo("pkg/work.py:g"));
    expect(call(rows, "pkg/work.py:bound", "m")).toMatchObject(resolvedTo("pkg/work.py:Worker.method"));
    expect(call(rows, "pkg/work.py:Holder.fire", "handler")).toMatchObject(resolvedTo("pkg/work.py:g"));
    expect(mayEdgeCount(db)).toBe(0);
    db.close();
  });

  test("a class attribute holding a function of another file gets a must edge to the function, recorded like a direct call's type-based must edge", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/impl.py": lines("def run(item):", "    return item"),
      "pkg/api.py": lines("from pkg.impl import run", "", "", "class Api:", "    begin = run"),
      "app/__init__.py": "",
      "app/main.py": lines("from pkg.api import Api", "from pkg.impl import run", "", "", "def go():", "    Api.begin(1)", "    return run(2)"),
    });
    const direct = call(rows, "app/main.py:go", "run");
    expect(direct).toMatchObject(resolvedTo("pkg/impl.py:run"));
    const aliased = call(rows, "app/main.py:go", "begin");
    expect(aliased).toMatchObject(resolvedTo("pkg/impl.py:run"));
    expect(aliased.resolution).toBe(direct.resolution);
    db.close();
  });

  test("a module-level alias, which is a global variable node, keeps the answer it gets today: that node", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/impl.py": lines("def run():", "    return 0"),
      "pkg/api.py": lines("from pkg.impl import run", "", "start = run"),
      "app/__init__.py": "",
      "app/main.py": lines("from pkg.api import start", "", "", "def go():", "    return start()"),
    });
    expect(call(rows, "app/main.py:go", "start")).toMatchObject(resolvedTo("pkg/api.py:start"));
    db.close();
  });
});

describe("a function value is proven by its bindings, not by its type alone", () => {
  // pyright compares two functions of one signature as one type, so a name that may hold either is
  // typed as one of them; only the bindings of the name can prove which function it holds.
  test("a name bound to one of two functions of the same signature, by a conditional expression or by if/else assignments, stays unresolved", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/pick.py": lines(
        "def a():",
        "    return 0",
        "",
        "",
        "def b():",
        "    return 1",
        "",
        "",
        "def ternary(flag: bool):",
        "    pick = a if flag else b",
        "    return pick()",
        "",
        "",
        "def branches(flag: bool):",
        "    if flag:",
        "        pick = a",
        "    else:",
        "        pick = b",
        "    return pick()",
      ),
    });
    expect(call(rows, "pkg/pick.py:ternary", "pick")).toMatchObject(unresolved);
    expect(call(rows, "pkg/pick.py:branches", "pick")).toMatchObject(unresolved);
    db.close();
  });

  test("two assignments of the same function and an alias of an alias each get a must edge; two assignments of different functions do not", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/bind.py": lines(
        "from typing import Callable",
        "",
        "",
        "def g():",
        "    return 0",
        "",
        "",
        "def h(x: int) -> str:",
        "    return str(x)",
        "",
        "",
        "def same(flag: bool):",
        "    if flag:",
        "        f = g",
        "    else:",
        "        f = g",
        "    return f()",
        "",
        "",
        "def different(flag: bool):",
        "    if flag:",
        "        f = g",
        "    else:",
        "        f = h",
        "    return f()",
        "",
        "",
        "def chained():",
        "    first = g",
        "    second = first",
        "    return second()",
        "",
        "",
        "def annotated():",
        "    f: Callable[[], int] = g",
        "    return f()",
      ),
    });
    expect(call(rows, "pkg/bind.py:same", "f")).toMatchObject(resolvedTo("pkg/bind.py:g"));
    expect(call(rows, "pkg/bind.py:different", "f")).toMatchObject(unresolved);
    expect(call(rows, "pkg/bind.py:chained", "second")).toMatchObject(resolvedTo("pkg/bind.py:g"));
    expect(call(rows, "pkg/bind.py:annotated", "f")).toMatchObject(resolvedTo("pkg/bind.py:g"));
    db.close();
  });

  test("a binding by a call, a subscript, an unpacking, a parameter, a for target, a with target or an assignment expression leaves the function unresolved", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/shapes.py": lines(
        "def g():",
        "    return 0",
        "",
        "",
        "def make():",
        "    return g",
        "",
        "",
        "TABLE = (g,)",
        "",
        "",
        "class Opened:",
        "    def __enter__(self):",
        "        return g",
        "",
        "    def __exit__(self, *args):",
        "        return None",
        "",
        "",
        "def from_call():",
        "    f = make()",
        "    return f()",
        "",
        "",
        "def from_subscript():",
        "    f = TABLE[0]",
        "    return f()",
        "",
        "",
        "def from_unpacking():",
        "    f, _ = g, 1",
        "    return f()",
        "",
        "",
        "def from_parameter(f=g):",
        "    return f()",
        "",
        "",
        "def from_loop():",
        "    for f in (g,):",
        "        return f()",
        "",
        "",
        "def from_with():",
        "    with Opened() as f:",
        "        return f()",
        "",
        "",
        "def from_walrus():",
        "    if (f := g):",
        "        return f()",
      ),
    });
    for (const src of ["from_call", "from_subscript", "from_unpacking", "from_parameter", "from_loop", "from_with", "from_walrus"]) {
      expect(call(rows, `pkg/shapes.py:${src}`, "f")).toMatchObject(unresolved);
    }
    db.close();
  });
});

describe("a callable instance and a class held in a variable", () => {
  test("an instance whose class defines __call__ gets a must edge to that __call__, and one whose parent defines it to the parent's", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/calls.py": lines(
        "class Action:",
        "    def __call__(self):",
        "        return 0",
        "",
        "",
        "class Child(Action):",
        "    pass",
        "",
        "",
        "def own():",
        "    act = Action()",
        "    return act()",
        "",
        "",
        "def inherited(child: Child):",
        "    return child()",
      ),
    });
    expect(call(rows, "pkg/calls.py:own", "act")).toMatchObject(resolvedTo("pkg/calls.py:Action.__call__"));
    expect(call(rows, "pkg/calls.py:inherited", "child")).toMatchObject(resolvedTo("pkg/calls.py:Action.__call__"));
    db.close();
  });

  test("a variable holding a class object gets the same answer as a direct call of the class; a parameter typed type[C] stays unresolved", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/make.py": lines(
        "class Thing:",
        "    pass",
        "",
        "",
        "def direct():",
        "    return Thing()",
        "",
        "",
        "def held():",
        "    cls = Thing",
        "    return cls()",
        "",
        "",
        "def typed(kind: type[Thing]):",
        "    return kind()",
      ),
    });
    const direct = call(rows, "pkg/make.py:direct", "Thing");
    expect(direct).toMatchObject(resolvedTo("pkg/make.py:Thing"));
    const row = call(rows, "pkg/make.py:held", "cls");
    expect({ dst: row.dst, call_state: row.call_state, resolution: row.resolution }).toEqual({ dst: direct.dst, call_state: direct.call_state, resolution: direct.resolution });
    // Any subclass of Thing may be passed: the declared type proves no class.
    expect(call(rows, "pkg/make.py:typed", "kind")).toMatchObject(unresolved);
    db.close();
  });
});

describe("a class object is proven by its bindings, not by its declared type", () => {
  const classes = lines(
    "class Base:",
    "    pass",
    "",
    "",
    "class Sub(Base):",
    "    pass",
    "",
    "",
    "class Other:",
    "    pass",
    "",
    "",
    "def make():",
    "    return Sub",
  );

  test("a name annotated type[Base] bound to Sub gets the answer Sub() gets, an alias of Base the answer Base() gets, and a parameter or a bare annotation stays unresolved", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/kinds.py": classes,
      "pkg/use.py": lines(
        "from pkg.kinds import Base, Sub",
        "",
        "",
        "def direct():",
        "    Base()",
        "    return Sub()",
        "",
        "",
        "def annotated():",
        "    K: type[Base] = Sub",
        "    return K()",
        "",
        "",
        "def aliased():",
        "    X = Base",
        "    return X()",
        "",
        "",
        "def parameter(k: type[Base]):",
        "    return k()",
        "",
        "",
        "class Factory:",
        "    k: type[Base]",
        "",
        "    def build(self):",
        "        return self.k()",
      ),
    });
    const sub = call(rows, "pkg/use.py:direct", "Sub");
    const base = call(rows, "pkg/use.py:direct", "Base");
    expect(sub).toMatchObject(resolvedTo("pkg/kinds.py:Sub"));
    for (const [src, name, expected] of [["annotated", "K", sub], ["aliased", "X", base]] as const) {
      const row = call(rows, `pkg/use.py:${src}`, name);
      expect({ dst: row.dst, call_state: row.call_state, resolution: row.resolution }).toEqual({ dst: expected.dst, call_state: expected.call_state, resolution: expected.resolution });
    }
    expect(call(rows, "pkg/use.py:parameter", "k")).toMatchObject(unresolved);
    expect(call(rows, "pkg/use.py:Factory.build", "k")).toMatchObject(unresolved);
    db.close();
  });

  test("a class bound by if/else to two classes, by a conditional expression, by a call result or by a for target stays unresolved", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/kinds.py": classes,
      "pkg/pick.py": lines(
        "from pkg.kinds import Base, Other, Sub, make",
        "",
        "",
        "def branches(flag: bool):",
        "    if flag:",
        "        K = Base",
        "    else:",
        "        K = Other",
        "    return K()",
        "",
        "",
        "def ternary(flag: bool):",
        "    K = Base if flag else Sub",
        "    return K()",
        "",
        "",
        "def from_call():",
        "    K = make()",
        "    return K()",
        "",
        "",
        "def from_loop():",
        "    for K in (Sub,):",
        "        return K()",
      ),
    });
    for (const src of ["branches", "ternary", "from_call", "from_loop"]) {
      expect(call(rows, `pkg/pick.py:${src}`, "K")).toMatchObject(unresolved);
    }
    db.close();
  });

  test("self.attr() where the class body binds attr to a class resolves as that class's call, unless a class below rebinds attr", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/kinds.py": classes,
      "pkg/hold.py": lines(
        "from pkg.kinds import Base, Sub",
        "",
        "",
        "class Kept:",
        "    attr = Base",
        "",
        "    def build(self):",
        "        return self.attr()",
        "",
        "",
        "class Rebound:",
        "    attr = Base",
        "",
        "    def build(self):",
        "        return self.attr()",
        "",
        "",
        "class Below(Rebound):",
        "    attr = Sub",
        "",
        "",
        "class Annotated:",
        "    attr = Base",
        "",
        "    def build(self):",
        "        return self.attr()",
        "",
        "",
        "class AnnotatedBelow(Annotated):",
        "    attr: type[Base]",
      ),
    });
    expect(call(rows, "pkg/hold.py:Kept.build", "attr")).toMatchObject(resolvedTo("pkg/kinds.py:Base"));
    expect(call(rows, "pkg/hold.py:Rebound.build", "attr")).toMatchObject(unresolved);
    expect(call(rows, "pkg/hold.py:Annotated.build", "attr")).toMatchObject(unresolved);
    db.close();
  });
});

describe("an alias of a bound method gets what the direct call gets", () => {
  test("f = obj.m then f() has the must edge and the may edges of obj.m(), and an alias of a plain function has no may edges", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/disp.py": lines(
        "class Base:",
        "    def m(self):",
        "        return 0",
        "",
        "",
        "class Left(Base):",
        "    def m(self):",
        "        return 1",
        "",
        "",
        "class Right(Base):",
        "    def m(self):",
        "        return 2",
        "",
        "",
        "def g():",
        "    return 3",
        "",
        "",
        "def direct(obj: Base):",
        "    return obj.m()",
        "",
        "",
        "def aliased(obj: Base):",
        "    f = obj.m",
        "    return f()",
        "",
        "",
        "def chained(obj: Base):",
        "    f = obj.m",
        "    h = f",
        "    return h()",
        "",
        "",
        "def plain():",
        "    f = g",
        "    return f()",
      ),
    });
    const mayOf = (src: string, name: string): string[] =>
      (
        db
          .query(
            `SELECT d.path || ':' || d.qualified_name AS dst FROM may_edges m JOIN edges e ON e.layer = m.layer AND e.src_id = m.src_id AND e.pos = m.pos JOIN symbols s ON s.id = e.src_id JOIN symbols d ON d.id = m.dst_id
             WHERE m.layer = 'b' AND s.path || ':' || s.qualified_name = ? AND e.dst_name = ? ORDER BY dst`,
          )
          .all(src, name) as { dst: string }[]
      ).map((r) => r.dst);
    const direct = call(rows, "pkg/disp.py:direct", "m");
    expect(direct).toMatchObject(resolvedTo("pkg/disp.py:Base.m"));
    expect(mayOf("pkg/disp.py:direct", "m")).toEqual(["pkg/disp.py:Left.m", "pkg/disp.py:Right.m"]);
    for (const [src, name] of [["pkg/disp.py:aliased", "f"], ["pkg/disp.py:chained", "h"]] as const) {
      expect(call(rows, src, name)).toMatchObject(resolvedTo("pkg/disp.py:Base.m"));
      expect(mayOf(src, name)).toEqual(mayOf("pkg/disp.py:direct", "m"));
    }
    expect(call(rows, "pkg/disp.py:plain", "f")).toMatchObject(resolvedTo("pkg/disp.py:g"));
    expect(mayOf("pkg/disp.py:plain", "f")).toEqual([]);
    db.close();
  });
});

describe("what stays unresolved, and what is external", () => {
  test("a union, an unknown value, Any, an overloaded function of the repo, a nested function and a lambda each stay unresolved", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/edge.py": lines(
        "from typing import Any, overload",
        "",
        "",
        "def a():",
        "    return 0",
        "",
        "",
        "def c(x: int) -> str:",
        "    return str(x)",
        "",
        "",
        "@overload",
        "def over(x: int) -> int: ...",
        "@overload",
        "def over(x: str) -> str: ...",
        "def over(x):",
        "    return x",
        "",
        "",
        "def union(flag: bool):",
        "    pick = a if flag else c",
        "    return pick()",
        "",
        "",
        "def unknown(value):",
        "    return value()",
        "",
        "",
        "def anything(value: Any):",
        "    return value()",
        "",
        "",
        "def overloaded():",
        "    o = over",
        "    return o(1)",
        "",
        "",
        "def nested():",
        "    def inner():",
        "        return 2",
        "    n = inner",
        "    return n()",
        "",
        "",
        "def anonymous():",
        "    lam = lambda: 3",
        "    return lam()",
      ),
    });
    for (const [src, name] of [
      ["union", "pick"],
      ["unknown", "value"],
      ["anything", "value"],
      ["overloaded", "o"],
      ["nested", "n"],
      ["anonymous", "lam"],
    ]) {
      expect(call(rows, `pkg/edge.py:${src}`, name!)).toMatchObject(unresolved);
    }
    db.close();
  });

  test("a function, a class and an instance whose type is declared only outside the repo are external, as a direct call of an outside function is", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/out.py": lines(
        "import os.path",
        "from collections import OrderedDict",
        "from operator import attrgetter",
        "",
        "",
        "def direct():",
        "    return os.path.basename('x')",
        "",
        "",
        "def aliased():",
        "    base = os.path.basename",
        "    return base('x')",
        "",
        "",
        "def held_class():",
        "    kind = OrderedDict",
        "    return kind()",
        "",
        "",
        "def instance():",
        "    bound = attrgetter('name')",
        "    return bound(os)",
      ),
    });
    expect(call(rows, "pkg/out.py:direct", "basename")).toMatchObject(external);
    expect(call(rows, "pkg/out.py:aliased", "base")).toMatchObject(external);
    expect(call(rows, "pkg/out.py:held_class", "kind")).toMatchObject(external);
    expect(call(rows, "pkg/out.py:instance", "bound")).toMatchObject(external);
    db.close();
  });
});

describe("a value whose type any callable satisfies", () => {
  // A value typed `type`, a function type of the language or a Protocol with `__call__` holds
  // whatever was passed: neither outside the repo nor the Protocol's own `__call__` is proven.
  test("a parameter annotated type, one annotated with a Protocol of the repo or of a library that defines __call__, and a value narrowed to types.FunctionType stay unresolved, while an ordinary library instance and a bound builtin method stay external and a repo instance keeps its __call__", async () => {
    const packages = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-called-packages-")));
    try {
      writeFileSync(path.join(packages, "hooks.py"), lines("from typing import Protocol", "", "", "class Hook(Protocol):", "    def __call__(self, value: int) -> int: ..."));
      writeFileSync(path.join(bin, "python3"), `#!/bin/sh\necho '${JSON.stringify({ path: [packages], prefix: "/fake/prefix" })}'\n`);
      const { db, rows } = await typeBased({
        "pkg/__init__.py": "",
        "pkg/any.py": lines(
          "import types",
          "import weakref",
          "from typing import Protocol",
          "from hooks import Hook",
          "",
          "",
          "class Handler(Protocol):",
          "    def __call__(self, value: int) -> int:",
          "        return value",
          "",
          "",
          "class Target:",
          "    def __call__(self):",
          "        return 0",
          "",
          "",
          "def of_type(kind: type):",
          "    return kind()",
          "",
          "",
          "def of_own_protocol(handler: Handler):",
          "    return handler(1)",
          "",
          "",
          "def of_library_protocol(hook: Hook):",
          "    return hook(1)",
          "",
          "",
          "def of_function_type(value: object):",
          "    if isinstance(value, types.FunctionType):",
          "        return value()",
          "    return None",
          "",
          "",
          "def library_instance(target: Target):",
          "    deref = weakref.ref(target)",
          "    return deref()",
          "",
          "",
          "def builtin_method(items: list[int]):",
          "    add = items.append",
          "    return add(1)",
          "",
          "",
          "def repo_instance(target: Target):",
          "    return target()",
        ),
      });
      expect(call(rows, "pkg/any.py:of_type", "kind")).toMatchObject(unresolved);
      expect(call(rows, "pkg/any.py:of_own_protocol", "handler")).toMatchObject(unresolved);
      expect(call(rows, "pkg/any.py:of_library_protocol", "hook")).toMatchObject(unresolved);
      expect(call(rows, "pkg/any.py:of_function_type", "value")).toMatchObject(unresolved);
      expect(call(rows, "pkg/any.py:library_instance", "deref")).toMatchObject(external);
      expect(call(rows, "pkg/any.py:builtin_method", "add")).toMatchObject(external);
      expect(call(rows, "pkg/any.py:repo_instance", "target")).toMatchObject(resolvedTo("pkg/any.py:Target.__call__"));
      db.close();
    } finally {
      rmSync(packages, { recursive: true, force: true });
    }
  });
});

describe("an alias of a repo function a library decorator wrapped", () => {
  test("g = f then g(), where f is decorated with functools.lru_cache, gets the node the direct call f() gets", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/cache.py": lines(
        "import functools",
        "",
        "",
        "@functools.lru_cache(maxsize=None)",
        "def f():",
        "    return 0",
        "",
        "",
        "def direct():",
        "    return f()",
        "",
        "",
        "def aliased():",
        "    g = f",
        "    return g()",
      ),
    });
    const direct = call(rows, "pkg/cache.py:direct", "f");
    expect(direct).toMatchObject(resolvedTo("pkg/cache.py:f"));
    expect(call(rows, "pkg/cache.py:aliased", "g")).toMatchObject(resolvedTo(direct.dst!));
    db.close();
  });
});

describe("every binding the syntax shows, reachable or not", () => {
  // pyright leaves out a binding in a branch it judges unreachable, such as the else of
  // `if TYPE_CHECKING:` or of a version check, though that branch is the one that runs.
  test("a name, a class attribute and a self attribute bound in both branches of TYPE_CHECKING or a version check to different values stay unresolved", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/branch.py": lines(
        "import sys",
        "from typing import TYPE_CHECKING",
        "",
        "",
        "def g():",
        "    return 0",
        "",
        "",
        "def h():",
        "    return 1",
        "",
        "",
        "class C:",
        "    pass",
        "",
        "",
        "class D:",
        "    pass",
        "",
        "",
        "def checking():",
        "    if TYPE_CHECKING:",
        "        f = g",
        "    else:",
        "        f = h",
        "    return f()",
        "",
        "",
        "def version():",
        "    if sys.version_info >= (3, 99):",
        "        f = g",
        "    else:",
        "        f = h",
        "    return f()",
        "",
        "",
        "class Maker:",
        "    if TYPE_CHECKING:",
        "        maker = C",
        "    else:",
        "        maker = D",
        "",
        "    def __init__(self):",
        "        if TYPE_CHECKING:",
        "            self.fn = g",
        "        else:",
        "            self.fn = h",
        "",
        "    def build(self):",
        "        return self.maker()",
        "",
        "    def run(self):",
        "        return self.fn()",
      ),
    });
    expect(call(rows, "pkg/branch.py:checking", "f")).toMatchObject(unresolved);
    expect(call(rows, "pkg/branch.py:version", "f")).toMatchObject(unresolved);
    expect(call(rows, "pkg/branch.py:Maker.build", "maker")).toMatchObject(unresolved);
    expect(call(rows, "pkg/branch.py:Maker.run", "fn")).toMatchObject(unresolved);
    db.close();
  });

  test("a parameter of the same name, a nonlocal rebinding, a global rebinding and an import rebound in an unreachable branch each leave the alias unresolved, while one alias in its scope still resolves", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/impl.py": lines("def g():", "    return 0", "", "", "def h():", "    return 1"),
      "pkg/scopes.py": lines(
        "from typing import TYPE_CHECKING",
        "from pkg.impl import g, h",
        "",
        "if not TYPE_CHECKING:",
        "    from pkg.impl import h as g",
        "",
        "handler = h",
        "",
        "",
        "def parameter(f=None):",
        "    if TYPE_CHECKING:",
        "        f = h",
        "    return f()",
        "",
        "",
        "def closure():",
        "    f = h",
        "",
        "    def rebind():",
        "        nonlocal f",
        "        if not TYPE_CHECKING:",
        "            f = g",
        "",
        "    rebind()",
        "    return f()",
        "",
        "",
        "def rebind_global():",
        "    global handler",
        "    if not TYPE_CHECKING:",
        "        handler = g",
        "",
        "",
        "def through_global():",
        "    f = handler",
        "    return f()",
        "",
        "",
        "def imported():",
        "    f = g",
        "    return f()",
        "",
        "",
        "def plain():",
        "    f = h",
        "    return f()",
      ),
    });
    expect(call(rows, "pkg/scopes.py:parameter", "f")).toMatchObject(unresolved);
    expect(call(rows, "pkg/scopes.py:closure", "f")).toMatchObject(unresolved);
    expect(call(rows, "pkg/scopes.py:through_global", "f")).toMatchObject(unresolved);
    expect(call(rows, "pkg/scopes.py:imported", "f")).toMatchObject(unresolved);
    expect(call(rows, "pkg/scopes.py:plain", "f")).toMatchObject(resolvedTo("pkg/impl.py:h"));
    db.close();
  });
});

describe("an attribute a class below rebinds", () => {
  test("self.attr() is unresolved when a class below binds attr in its body or by self.attr in a method, whether attr holds a function or a class", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/rebind.py": lines(
        "def g():",
        "    return 0",
        "",
        "",
        "def h():",
        "    return 1",
        "",
        "",
        "def mg(self):",
        "    return 0",
        "",
        "",
        "def mh(self):",
        "    return 1",
        "",
        "",
        "class C:",
        "    pass",
        "",
        "",
        "class D(C):",
        "    pass",
        "",
        "",
        "class Base:",
        "    method_attr = mg",
        "    factory = C",
        "",
        "    def __init__(self):",
        "        self.handler = g",
        "",
        "    def by_body(self):",
        "        return self.method_attr()",
        "",
        "    def by_method(self):",
        "        return self.handler()",
        "",
        "    def class_by_method(self):",
        "        return self.factory()",
        "",
        "",
        "class Sub(Base):",
        "    method_attr = mh",
        "",
        "    def __init__(self):",
        "        self.handler = h",
        "        self.factory = D",
        "",
        "",
        "class Kept:",
        "    method_attr = mg",
        "",
        "    def __init__(self):",
        "        self.handler = g",
        "",
        "    def by_body(self):",
        "        return self.method_attr()",
        "",
        "    def by_method(self):",
        "        return self.handler()",
        "",
        "",
        "class KeptSub(Kept):",
        "    def other(self):",
        "        return 0",
      ),
    });
    expect(call(rows, "pkg/rebind.py:Base.by_body", "method_attr")).toMatchObject(unresolved);
    expect(call(rows, "pkg/rebind.py:Base.by_method", "handler")).toMatchObject(unresolved);
    expect(call(rows, "pkg/rebind.py:Base.class_by_method", "factory")).toMatchObject(unresolved);
    expect(call(rows, "pkg/rebind.py:Kept.by_body", "method_attr")).toMatchObject(resolvedTo("pkg/rebind.py:mg"));
    expect(call(rows, "pkg/rebind.py:Kept.by_method", "handler")).toMatchObject(resolvedTo("pkg/rebind.py:g"));
    db.close();
  });
});

describe("a library object built from a callable of the repo", () => {
  test("an instance a library call builds from a repo function, at any call of a chain, is unresolved; one built from no repo callable stays external", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/wrapped.py": lines(
        "import functools",
        "",
        "",
        "def compute(x: int) -> int:",
        "    return x",
        "",
        "",
        "class Worker:",
        "    def __init__(self):",
        "        self.cached = functools.lru_cache(maxsize=None)(compute)",
        "        self.sized = functools.lru_cache(maxsize=None)(len)",
        "",
        "    def run(self):",
        "        return self.cached(3)",
        "",
        "    def size(self):",
        "        return self.sized([1])",
        "",
        "",
        "def local():",
        "    alias = compute",
        "    cached = functools.lru_cache(maxsize=None)(alias)",
        "    return cached(3)",
      ),
    });
    expect(call(rows, "pkg/wrapped.py:Worker.run", "cached")).toMatchObject(unresolved);
    expect(call(rows, "pkg/wrapped.py:local", "cached")).toMatchObject(unresolved);
    expect(call(rows, "pkg/wrapped.py:Worker.size", "sized")).toMatchObject(external);
    db.close();
  });
});

describe("calls that resolve today", () => {
  test("a directly named function, method and class keep their answers, and a call that resolves to a node is not asked the value rule", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/plain.py": lines(
        "def wrap(fn):",
        "    def wrapper():",
        "        return fn()",
        "    return wrapper",
        "",
        "",
        "@wrap",
        "def decorated():",
        "    return 2",
        "",
        "",
        "class Box:",
        "    def open(self):",
        "        return 0",
        "",
        "",
        "def helper():",
        "    return 1",
        "",
        "",
        "def run():",
        "    helper()",
        "    decorated()",
        "    box = Box()",
        "    return box.open()",
      ),
    });
    expect(call(rows, "pkg/plain.py:run", "helper")).toMatchObject(resolvedTo("pkg/plain.py:helper"));
    expect(call(rows, "pkg/plain.py:run", "Box")).toMatchObject(resolvedTo("pkg/plain.py:Box"));
    // pyright types `decorated` as the nested `wrapper`, which the value rule leaves unresolved; the
    // definition answer, the decorated def's node, stands because the rule is never asked.
    expect(call(rows, "pkg/plain.py:run", "decorated")).toMatchObject(resolvedTo("pkg/plain.py:decorated"));
    expect(call(rows, "pkg/plain.py:run", "open")).toMatchObject(resolvedTo("pkg/plain.py:Box.open"));
    db.close();
  });
});

describe("versions", () => {
  test("the extractor version is one higher", () => {
    expect(EXTRACTOR_VERSION).toBe(55);
  });
});
