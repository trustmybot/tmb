// The decorator module of Python's way B (src/engine/graph/languages/python/README.md, "The decorator
// module"): a call a decorator makes run, which no call site names, is added to pyright's answer for
// a call the graph holds. Each expectation is read off Python's own rules: `@f(...)` calls what f
// returns with the decorated function; a decorated def is replaced by what its decorator returns; an
// attribute is found along the class's method resolution order. A control in each repo, where
// pyright gives no answer, shows the module adds nothing of its own.
import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildLayer } from "../../../../src/engine/graph/build.ts";
import { openGraphDb } from "../../../../src/engine/graph/database/db.ts";
import { DECORATOR_NODE, DecoratorModule } from "../../../../src/engine/graph/languages/python/decorators.ts";
import { childrenOf, FIXTURE_NODE, type ParseNode } from "../../../../src/engine/graph/languages/python/fixtures.ts";
import { FUNCTION_TYPE } from "../../../../src/engine/graph/languages/python/tool.ts";
import { loadPyright } from "../../../../src/engine/graph/languages/python/load.ts";
import { machinePlaces, toolFolder } from "../../../../src/engine/graph/tooling/tool-copy.ts";
import { installPinnedTools } from "../../../lib/pinned-tools.ts";
import { git } from "../../../lib/git.ts";
import { restoreEnv, setEnv } from "../../../lib/env.ts";

setDefaultTimeout(30_000);

// Type-based resolution loads pyright from tmb's tools folder; the setup installs tmb's pinned copy there.
beforeAll(installPinnedTools);

let project: string;
// The test's own PATH: a stand-in `python3` that names no package folder, then git alone.
let bin: string;
let gitOnly: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-decorators-")));
  bin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-decorators-bin-")));
  gitOnly = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-decorators-git-")));
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  symlinkSync(realGit, path.join(gitOnly, "git"));
  setEnv("PATH", `${bin}${path.delimiter}${gitOnly}`);
  writeFileSync(path.join(bin, "python3"), `#!/bin/sh\necho '${JSON.stringify({ path: [], prefix: "/fake/prefix" })}'\n`);
  chmodSync(path.join(bin, "python3"), 0o755);
  git(project, "init", "-q", "-b", "main");
});

afterEach(() => {
  restoreEnv();
  rmSync(project, { recursive: true, force: true });
  rmSync(bin, { recursive: true, force: true });
  rmSync(gitOnly, { recursive: true, force: true });
});

const lines = (...l: string[]) => `${l.join("\n")}\n`;

type CallRow = { src: string; dst_name: string; line: number; dst: string | null; call_state: string | null };

/** The repo's graph built by type-based resolution: every call edge, each further node of a call its own row. */
async function typeBased(files: Record<string, string>): Promise<{ db: Database; rows: CallRow[] }> {
  for (const [file, text] of Object.entries({ ".gitignore": ".tmb/\n", ...files })) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "first");
  const sha = git(project, "rev-parse", "HEAD");
  const db = openGraphDb(project, null);
  const stats = await buildLayer(db, project, sha, "b", { force: true, strategy: "type-based" });
  expect(stats.strategyNote).toBeNull();
  const rows = db
    .query(
      `SELECT s.path || ':' || COALESCE(s.qualified_name, '') AS src, e.dst_name, e.line, d.path || ':' || d.start_line || ':' || d.qualified_name AS dst, e.call_state
       FROM edges e JOIN symbols s ON s.id = e.src_id LEFT JOIN symbols d ON d.id = e.dst_id
       WHERE e.layer = ? AND e.kind IN ('calls', 'instantiates') ORDER BY s.path, e.line, e.dst_name, dst`,
    )
    .all("b") as CallRow[];
  return { db, rows };
}

/** Where the calls of `name` in a file at a line go: each node, or the call's state when it has none. */
function targets(rows: CallRow[], file: string, line: number, name: string): string[] {
  const found = rows.filter((r) => r.src.startsWith(`${file}:`) && r.line === line && r.dst_name === name);
  if (found.length === 0) throw new Error(`no call of ${name} at ${file}:${line}: ${JSON.stringify(rows.filter((r) => r.src.startsWith(`${file}:`)))}`);
  return found.map((r) => r.dst ?? r.call_state!).sort();
}

/** A class whose method is a decorator factory, as a web framework's `route` is. */
const APP = lines(
  "class App:",
  "    def route(self, rule):",
  "        def decorator(f):",
  "            return f",
  "        return decorator",
);

describe("factory application: `@f(...)` calls what f returns", () => {
  test("`@app.route('/')` resolves to `route` and its nested `decorator`, and the same through a pytest fixture", async () => {
    const inTest = lines(
      "def test_x(app):",
      "    @app.route('/')",
      "    def index():",
      "        return 1",
    );
    const { db, rows } = await typeBased({
      "shop/__init__.py": "",
      "shop/app.py": APP,
      "shop/views.py": lines("from shop.app import App", "", "app = App()", "", "", "@app.route('/')", "def index():", "    return 1"),
      "tests/conftest.py": lines("import pytest", "from shop.app import App", "", "", "@pytest.fixture", "def app():", "    return App()"),
      "tests/test_x.py": inTest,
      // The same test in a file pytest does not read: pyright knows nothing of `app`, so the module adds nothing.
      "tests/check_x.py": inTest,
    });
    expect(targets(rows, "shop/views.py", 6, "route")).toEqual(["shop/app.py:2:App.route", "shop/app.py:3:decorator"]);
    expect(targets(rows, "tests/test_x.py", 2, "route")).toEqual(["shop/app.py:2:App.route", "shop/app.py:3:decorator"]);
    expect(targets(rows, "tests/check_x.py", 2, "route")).toEqual(["unresolved"]);
    db.close();
  });

  test("`partial(decorator)` gives the nested def, `decorate(rule)` gives decorate's result; `if fn is None` is read by branch", async () => {
    const { db, rows } = await typeBased({
      "deco.py": lines(
        "import functools",
        "",
        "",
        "def wrapped(rule):",
        "    def decorator(f):",
        "        return f",
        "    return functools.partial(decorator)",
        "",
        "",
        "def calls_it(rule):",
        "    def decorate(f):",
        "        return f",
        "    return decorate(rule)",
        "",
        "",
        "def optional(fn=None):",
        "    def decorate(f):",
        "        return f",
        "    if fn is None:",
        "        return decorate",
        "    return decorate(fn)",
        "",
        "",
        "@wrapped('/')",
        "def a():",
        "    return 1",
        "",
        "",
        "@calls_it('/')",
        "def b():",
        "    return 1",
        "",
        "",
        "@optional()",
        "def c():",
        "    return 1",
      ),
    });
    expect(targets(rows, "deco.py", 24, "wrapped")).toEqual(["deco.py:4:wrapped", "deco.py:5:decorator"]);
    expect(targets(rows, "deco.py", 29, "calls_it")).toEqual(["deco.py:10:calls_it"]);
    expect(targets(rows, "deco.py", 34, "optional")).toEqual(["deco.py:16:optional", "deco.py:17:decorate"]);
    db.close();
  });
});

describe("wrapper: a call of a decorated def runs the wrapper its decorator returns", () => {
  test("a call of a def decorated by a wrapping decorator, bare or a factory, also resolves to the wrapper; `return f` or another call's result adds nothing", async () => {
    const { db, rows } = await typeBased({
      "deco.py": lines(
        "import functools",
        "",
        "",
        "def logged(f):",
        "    @functools.wraps(f)",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    return wrapper",
        "",
        "",
        "def tagged(tag):",
        "    def decorate(f):",
        "        def inner(*args):",
        "            return f(*args)",
        "        return inner",
        "    return decorate",
        "",
        "",
        "def same(f):",
        "    return f",
        "",
        "",
        "def other(f):",
        "    def make(g):",
        "        return g",
        "    return make(f)",
        "",
        "",
        "class Registry:",
        "    def register(self, f):",
        "        def entry(*args):",
        "            return f(*args)",
        "        return entry",
        "",
        "",
        "registry = Registry()",
      ),
      "use.py": lines(
        "from deco import logged, other, registry, same, tagged",
        "",
        "",
        "@logged",
        "def a():",
        "    return 1",
        "",
        "",
        "@tagged('t')",
        "def b():",
        "    return 1",
        "",
        "",
        "@same",
        "def c():",
        "    return 1",
        "",
        "",
        "@other",
        "def d():",
        "    return 1",
        "",
        "",
        "@registry.register",
        "def e():",
        "    return 1",
        "",
        "",
        "def main():",
        "    a()",
        "    b()",
        "    c()",
        "    d()",
        "    e()",
      ),
    });
    expect(targets(rows, "use.py", 30, "a")).toEqual(["deco.py:5:wrapper", "use.py:4:a"]);
    expect(targets(rows, "use.py", 31, "b")).toEqual(["deco.py:13:inner", "use.py:9:b"]);
    expect(targets(rows, "use.py", 32, "c")).toEqual(["use.py:14:c"]);
    expect(targets(rows, "use.py", 33, "d")).toEqual(["use.py:19:d"]);
    // A method's `self` is skipped: `f` is the decorated function.
    expect(targets(rows, "use.py", 34, "e")).toEqual(["deco.py:31:entry", "use.py:24:e"]);
    db.close();
  });
});

describe("which nested def a def returns: pyright's answer or functools' documented result, never a syntax guess", () => {
  test("rule 1: the def pyright's type of the returned expression names; a call whose result pyright does not type as the nested def adds nothing", async () => {
    const { db, rows } = await typeBased({
      "deco.py": lines(
        "class Reg:",
        "    def add(self, f) -> None:",
        "        pass",
        "",
        "    def keep(self, f):",
        "        self.items = [f]",
        "",
        "",
        "REG = Reg()",
        "",
        "",
        "def same(f):",
        "    return f",
        "",
        "",
        "def annotated(rule):",
        "    def later(f):",
        "        return f",
        "    return REG.add(later)",
        "",
        "",
        "def inferred(rule):",
        "    def later(f):",
        "        return f",
        "    return REG.keep(later)",
        "",
        "",
        "def outside(rule):",
        "    def later(f):",
        "        return f",
        "    return id(later)",
        "",
        "",
        "def through(rule):",
        "    def inner(f):",
        "        return f",
        "    return same(inner)",
        "",
        "",
        "@annotated('/')",
        "def a():",
        "    return 1",
        "",
        "",
        "@inferred('/')",
        "def b():",
        "    return 1",
        "",
        "",
        "@outside('/')",
        "def c():",
        "    return 1",
        "",
        "",
        "@through('/')",
        "def d():",
        "    return 1",
      ),
    });
    expect(targets(rows, "deco.py", 40, "annotated")).toEqual(["deco.py:16:annotated"]);
    expect(targets(rows, "deco.py", 45, "inferred")).toEqual(["deco.py:22:inferred"]);
    expect(targets(rows, "deco.py", 50, "outside")).toEqual(["deco.py:28:outside"]);
    // pyright infers `same` returns its argument, so `same(inner)` is `inner`.
    expect(targets(rows, "deco.py", 55, "through")).toEqual(["deco.py:34:through", "deco.py:35:inner"]);
    db.close();
  });

  test("rule 2: `update_wrapper`, `wraps(f)(wrapper)` and `partial` give their documented argument, by pyright's declaration in functools whatever the name written", async () => {
    const { db, rows } = await typeBased({
      "deco.py": lines(
        "import functools",
        "from functools import partial as bind, update_wrapper",
        "",
        "",
        "def partial(func, *args):",
        "    return None",
        "",
        "",
        "def updating(f):",
        "    def wrapper_func(*args):",
        "        return f(*args)",
        "    return update_wrapper(wrapper_func, f)",
        "",
        "",
        "def by_keyword(f):",
        "    def wrapper_func(*args):",
        "        return f(*args)",
        "    return functools.update_wrapper(wrapped=f, wrapper=wrapper_func)",
        "",
        "",
        "def wrapping(f):",
        "    def wrapper_func(*args):",
        "        return f(*args)",
        "    return functools.wraps(f)(wrapper_func)",
        "",
        "",
        "def replacing(x):",
        "    def do_replace(f, y):",
        "        return f",
        "    return bind(do_replace, x)",
        "",
        "",
        "def local_partial(x):",
        "    def do_replace(f, y):",
        "        return f",
        "    return partial(do_replace, x)",
        "",
        "",
        "@updating",
        "def a():",
        "    return 1",
        "",
        "",
        "@by_keyword",
        "def b():",
        "    return 1",
        "",
        "",
        "@wrapping",
        "def c():",
        "    return 1",
        "",
        "",
        "@replacing('x')",
        "def d():",
        "    return 1",
        "",
        "",
        "@local_partial('x')",
        "def e():",
        "    return 1",
        "",
        "",
        "def main():",
        "    a()",
        "    b()",
        "    c()",
      ),
    });
    expect(targets(rows, "deco.py", 65, "a")).toEqual(["deco.py:10:wrapper_func", "deco.py:39:a"]);
    expect(targets(rows, "deco.py", 66, "b")).toEqual(["deco.py:16:wrapper_func", "deco.py:44:b"]);
    expect(targets(rows, "deco.py", 67, "c")).toEqual(["deco.py:22:wrapper_func", "deco.py:49:c"]);
    expect(targets(rows, "deco.py", 54, "replacing")).toEqual(["deco.py:27:replacing", "deco.py:28:do_replace"]);
    // A function of the repo named `partial` is not functools': its result is pyright's, None.
    expect(targets(rows, "deco.py", 59, "local_partial")).toEqual(["deco.py:33:local_partial"]);
    db.close();
  });

  test("a returned name counts only when the def's scope binds it once, by the nested def: a second def, `del`, an assignment or a parameter gives nothing", async () => {
    const { db, rows } = await typeBased({
      "deco.py": lines(
        "import functools",
        "import inspect",
        "",
        "DEBUG = False",
        "",
        "",
        "def dual(f):",
        "    if inspect.iscoroutinefunction(f):",
        "        @functools.wraps(f)",
        "        async def wrapper(*args):",
        "            return await f(*args)",
        "        return wrapper",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    return wrapper",
        "",
        "",
        "def redefined(f):",
        "    def inner(*args):",
        "        return f(*args)",
        "    del inner",
        "    def inner(*args):",
        "        return f(*args)",
        "    return inner",
        "",
        "",
        "def other(g):",
        "    return g",
        "",
        "",
        "def rebound(f):",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    wrapper = other(wrapper)",
        "    return wrapper",
        "",
        "",
        "def debug(f):",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    if DEBUG:",
        "        wrapper = f",
        "    return wrapper",
        "",
        "",
        "def shadow(f, wrapper=None):",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    return wrapper",
        "",
        "",
        "def single(f):",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    return wrapper",
        "",
        "",
        "def wrapped(f):",
        "    @functools.wraps(f)",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    return wrapper",
      ),
      "use.py": lines(
        "from deco import debug, dual, rebound, redefined, shadow, single, wrapped",
        "",
        "",
        "@dual",
        "def a():",
        "    return 1",
        "",
        "",
        "@dual",
        "async def b():",
        "    return 1",
        "",
        "",
        "@redefined",
        "def c():",
        "    return 1",
        "",
        "",
        "@rebound",
        "def d():",
        "    return 1",
        "",
        "",
        "@debug",
        "def e():",
        "    return 1",
        "",
        "",
        "@shadow",
        "def g():",
        "    return 1",
        "",
        "",
        "@single",
        "def h():",
        "    return 1",
        "",
        "",
        "@wrapped",
        "def k():",
        "    return 1",
        "",
        "",
        "async def main():",
        "    a()",
        "    b()",
        "    c()",
        "    d()",
        "    e()",
        "    g()",
        "    h()",
        "    k()",
      ),
    });
    // Two `def wrapper`s, one under `if iscoroutinefunction(f)`: which one a call runs is flow pyright owns, so neither is added.
    expect(targets(rows, "use.py", 45, "a")).toEqual(["use.py:4:a"]);
    expect(targets(rows, "use.py", 46, "b")).toEqual(["use.py:9:b"]);
    expect(targets(rows, "use.py", 47, "c")).toEqual(["use.py:14:c"]);
    expect(targets(rows, "use.py", 48, "d")).toEqual(["use.py:19:d"]);
    expect(targets(rows, "use.py", 49, "e")).toEqual(["use.py:24:e"]);
    expect(targets(rows, "use.py", 50, "g")).toEqual(["use.py:29:g"]);
    // One `def wrapper`, the scope's only binding of the name, with or without `@functools.wraps`, is still added.
    expect(targets(rows, "use.py", 51, "h")).toEqual(["deco.py:53:wrapper", "use.py:34:h"]);
    expect(targets(rows, "use.py", 52, "k")).toEqual(["deco.py:59:wrapper", "use.py:39:k"]);
    db.close();
  });

  test("a binding the scope walk once missed gives nothing: a walrus in a comprehension, a match capture or as-pattern, a `type` alias, `nonlocal` in a nested def, `global`", async () => {
    const { db, rows } = await typeBased({
      "deco.py": lines(
        "GS = [1]",
        "",
        "",
        "def walrus(f):",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    [wrapper := g for g in GS]",
        "    return wrapper",
        "",
        "",
        "def capture(f):",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    match f:",
        "        case wrapper:",
        "            pass",
        "    return wrapper",
        "",
        "",
        "def aspattern(f):",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    match f:",
        "        case object() as wrapper:",
        "            pass",
        "    return wrapper",
        "",
        "",
        "def alias(f):",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    type wrapper = int",
        "    return wrapper",
        "",
        "",
        "def rebinds(f):",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    def reset():",
        "        def deeper():",
        "            nonlocal wrapper",
        "            wrapper = f",
        "        deeper()",
        "    reset()",
        "    return wrapper",
        "",
        "",
        "def declared(f):",
        "    global wrapper",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    return wrapper",
        "",
        "",
        "def single(f):",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    [other := g for g in GS]",
        "    return wrapper",
      ),
      "use.py": lines(
        "from deco import alias, aspattern, capture, declared, rebinds, single, walrus",
        "",
        "",
        "@walrus",
        "def a():",
        "    return 1",
        "",
        "",
        "@capture",
        "def b():",
        "    return 1",
        "",
        "",
        "@aspattern",
        "def c():",
        "    return 1",
        "",
        "",
        "@alias",
        "def d():",
        "    return 1",
        "",
        "",
        "@rebinds",
        "def e():",
        "    return 1",
        "",
        "",
        "@declared",
        "def g():",
        "    return 1",
        "",
        "",
        "@single",
        "def h():",
        "    return 1",
        "",
        "",
        "def main():",
        "    a()",
        "    b()",
        "    c()",
        "    d()",
        "    e()",
        "    g()",
        "    h()",
      ),
    });
    // PEP 572: a walrus in a comprehension binds in the def's scope, so `wrapper` is bound twice.
    expect(targets(rows, "use.py", 40, "a")).toEqual(["use.py:4:a"]);
    // A capture pattern and an as-pattern bind their name in the def's scope.
    expect(targets(rows, "use.py", 41, "b")).toEqual(["use.py:9:b"]);
    expect(targets(rows, "use.py", 42, "c")).toEqual(["use.py:14:c"]);
    // A `type` statement binds its name.
    expect(targets(rows, "use.py", 43, "d")).toEqual(["use.py:19:d"]);
    // `nonlocal wrapper` in a def nested at any depth can rebind the def's `wrapper` from inside.
    expect(targets(rows, "use.py", 44, "e")).toEqual(["use.py:24:e"]);
    // `global wrapper` makes the name the module's, which another call may rebind.
    expect(targets(rows, "use.py", 45, "g")).toEqual(["use.py:29:g"]);
    // The control: one `def wrapper`, and a walrus in a comprehension that binds another name, still gets the edge.
    expect(targets(rows, "use.py", 46, "h")).toEqual(["deco.py:56:wrapper", "use.py:34:h"]);
    db.close();
  });

  test("`staticmethod` is known by pyright's declaration in builtins: no `self` is skipped, and `if fn is None` is read by branch", async () => {
    const { db, rows } = await typeBased({
      "deco.py": lines(
        "import builtins",
        "",
        "",
        "class Tools:",
        "    @builtins.staticmethod",
        "    def optional(fn=None):",
        "        def decorate(f):",
        "            return f",
        "        if fn is None:",
        "            return decorate",
        "        return decorate(fn)",
        "",
        "",
        "@Tools.optional",
        "def a():",
        "    return 1",
        "",
        "",
        "def main():",
        "    a()",
      ),
    });
    // A bare `@Tools.optional` gives `fn`: the `fn is None` branch is skipped, and `decorate(fn)` returns `decorate`'s result.
    expect(targets(rows, "deco.py", 20, "a")).toEqual(["deco.py:14:a"]);
    db.close();
  });
});

describe("the attribute lookup is asked only of a call that can gain nodes", () => {
  /** The module over one file pyright parses, with a stand-in for pyright's answers that counts the attribute-lookup questions. */
  function moduleOver(text: string, names: string[]): { module: DecoratorModule; tree: ParseNode; typeAsked: () => number; nameAt: (name: string, nth?: number) => ParseNode } {
    const { exporting } = loadPyright(toolFolder(machinePlaces().stateDir, "pyright"));
    const { Parser, ParseOptions } = exporting("Parser");
    const { DiagnosticSink } = exporting("DiagnosticSink");
    const tree = new Parser().parseSourceFile(text, new ParseOptions(), new DiagnosticSink()).parserOutput.parseTree as ParseNode;
    const all: ParseNode[] = [];
    const walk = (n: ParseNode): void => {
      all.push(n);
      for (const child of childrenOf(n)) walk(child);
    };
    walk(tree);
    const nameAt = (name: string, nth = 0): ParseNode => all.filter((n) => n.nodeType === FIXTURE_NODE.Name && n.d.value === name)[nth]!;
    const defs = names.map((name) => all.find((n) => n.nodeType === FIXTURE_NODE.Function && n.d.name.d.value === name)!);
    let asked = 0;
    const module = new DecoratorModule({
      nodes: defs.map((d) => ({ path: "m.py", name: d.d.name.d.value, start: 1, end: 1 })),
      tree: () => tree,
      declaredAt: (_file, offset) => defs.flatMap((d, i) => (d.d.name.start === offset ? [i] : [])),
      definedAt: (_file, offset) => {
        const name = all.find((n) => n.nodeType === FIXTURE_NODE.Name && n.start === offset);
        return defs.flatMap((d, i) => (d.d.name.d.value === name?.d.value ? [i] : []));
      },
      typeAt: () => {
        asked += 1;
        return null;
      },
      baseAt: () => null,
      functionsOf: () => [],
      stdlibAt: () => null,
    });
    return { module, tree, typeAsked: () => asked, nameAt };
  }

  test("a resolved `x.m()` of an undecorated def asks nothing; a decorator's call that gains a nested def asks once", () => {
    const text = lines(
      "def plain(a):",
      "    return a",
      "",
      "def route(rule):",
      "    def decorator(f):",
      "        return f",
      "    return decorator",
      "",
      "x.plain(1)",
      "",
      "@x.route('/')",
      "def index():",
      "    return 1",
    );
    const { module, typeAsked, nameAt } = moduleOver(text, ["plain", "route", "decorator", "index"]);
    const plainCallee = nameAt("plain", 1).parent!;
    expect(module.extend("m.py", plainCallee, { nodes: [0] })).toEqual({ nodes: [0] });
    expect(typeAsked()).toBe(0);
    const routeCallee = nameAt("route", 1).parent!;
    expect(module.extend("m.py", routeCallee, { nodes: [1] })).toEqual({ nodes: [1, 2] });
    expect(typeAsked()).toBe(1);
  });
});

describe("the attribute-lookup rule", () => {
  // A `functools.wraps` wrapper makes pyright read `Blueprint.route` through to `Base.route`, which is not what runs.
  const LAZY = lines(
    "import functools",
    "",
    "",
    "def lazy(func):",
    "    @functools.wraps(func)",
    "    def deferred(self, *args, **kwargs):",
    "        return None",
    "    return deferred",
    "",
    "",
    "class Base:",
    "    def route(self, rule):",
    "        def decorator(f):",
    "            return f",
    "        return decorator",
    "",
    "",
    "class Blueprint(Base):",
    "    route = lazy(Base.route)",
    "",
    "",
    "class Plain(Base):",
    "    pass",
  );

  test("the nested decorator is not added when the receiver's class binds the attribute to something else; it is through a class that inherits it", async () => {
    const { db, rows } = await typeBased({
      "bp.py": LAZY,
      "views.py": lines(
        "from bp import Blueprint, Plain",
        "",
        "bp = Blueprint()",
        "plain = Plain()",
        "",
        "",
        "@bp.route('/')",
        "def index():",
        "    return 1",
        "",
        "",
        "@plain.route('/')",
        "def other():",
        "    return 1",
      ),
    });
    expect(targets(rows, "views.py", 7, "route")).toEqual(["bp.py:12:Base.route"]);
    expect(targets(rows, "views.py", 12, "route")).toEqual(["bp.py:12:Base.route", "bp.py:13:decorator"]);
    db.close();
  });

  test("with no receiver class, a module, the edge is kept", async () => {
    const { db, rows } = await typeBased({
      "shop/__init__.py": "",
      "shop/routes.py": lines("def route(rule):", "    def decorator(f):", "        return f", "    return decorator"),
      "views.py": lines("import shop.routes", "", "", "@shop.routes.route('/')", "def index():", "    return 1"),
    });
    expect(targets(rows, "views.py", 4, "route")).toEqual(["shop/routes.py:1:route", "shop/routes.py:2:decorator"]);
    db.close();
  });
});

describe("what the module never does", () => {
  test("a bare `@g` line gets no call and no edge, and a call pyright does not answer gets nothing", async () => {
    const { db, rows } = await typeBased({
      "deco.py": lines(
        "def logged(f):",
        "    def wrapper(*args):",
        "        return f(*args)",
        "    return wrapper",
        "",
        "",
        "@logged",
        "def a():",
        "    return 1",
        "",
        "",
        "def run(thing):",
        "    thing.go()",
      ),
    });
    expect(rows.filter((r) => r.src.startsWith("deco.py:") && r.line === 7)).toEqual([]);
    expect(targets(rows, "deco.py", 13, "go")).toEqual(["unresolved"]);
    db.close();
  });

  test("the kinds of pyright's syntax tree the module reads are the ones it numbers", () => {
    const { exporting } = loadPyright(toolFolder(machinePlaces().stateDir, "pyright"));
    const { Parser, ParseOptions } = exporting("Parser");
    const { DiagnosticSink } = exporting("DiagnosticSink");
    const text = lines("def g(fn=None):", "    if fn is None:", "        return 1", "    if fn is not None:", "        return 2");
    const fn = new Parser().parseSourceFile(text, new ParseOptions(), new DiagnosticSink()).parserOutput.parseTree.d.statements[0];
    const [first, second] = fn.d.suite.d.statements;
    expect(first.nodeType).toBe(DECORATOR_NODE.If);
    expect(first.d.testExpr.nodeType).toBe(DECORATOR_NODE.BinaryOperation);
    expect(first.d.testExpr.d.operator).toBe(DECORATOR_NODE.OperatorIs);
    expect(second.d.testExpr.d.operator).toBe(DECORATOR_NODE.OperatorIsNot);
    expect(first.d.testExpr.d.rightExpr.nodeType).toBe(DECORATOR_NODE.Constant);
    expect(first.d.testExpr.d.rightExpr.d.constType).toBe(DECORATOR_NODE.KeywordNone);
    // The binding kinds the one-binding rule reads beyond the fixture module's first ones.
    const binder = lines(
      "def h(x):",
      "    global a",
      "    def inner():",
      "        nonlocal x",
      "    type t = int",
      "    [w := g for g in x]",
      "    match x:",
      "        case object() as p:",
      "            pass",
      "        case {**rest}:",
      "            pass",
      "        case _:",
      "            pass",
    );
    const found: ParseNode[] = [];
    const walk = (n: ParseNode): void => {
      found.push(n);
      for (const child of childrenOf(n)) walk(child);
    };
    walk(new Parser().parseSourceFile(binder, new ParseOptions(), new DiagnosticSink()).parserOutput.parseTree);
    const of = (kind: keyof typeof FIXTURE_NODE) => found.filter((n) => n.nodeType === FIXTURE_NODE[kind]);
    expect(of("Global").map((n) => n.d.targets.map((t: ParseNode) => t.d.value))).toEqual([["a"]]);
    expect(of("Nonlocal").map((n) => n.d.targets.map((t: ParseNode) => t.d.value))).toEqual([["x"]]);
    expect(of("TypeAlias").map((n) => n.d.name.d.value)).toEqual(["t"]);
    expect(of("Comprehension")).toHaveLength(1);
    expect(of("AssignmentExpression").map((n) => n.d.name.d.value)).toEqual(["w"]);
    expect(of("PatternAs").filter((n) => n.d.target !== undefined).map((n) => n.d.target.d.value)).toEqual(["p"]);
    expect(of("PatternMappingExpandEntry").map((n) => n.d.target.d.value)).toEqual(["rest"]);
    expect(of("PatternCapture").map((n) => n.d.isWildcard)).toEqual([true]);
    // pyright's bundle keeps no `TypeCategory` by name; its `isFunction` reads the category.
    const { isFunction } = exporting("isFunction");
    expect(isFunction({ category: FUNCTION_TYPE })).toBe(true);
    expect(isFunction({ category: FUNCTION_TYPE + 1 })).toBe(false);
  });
});
