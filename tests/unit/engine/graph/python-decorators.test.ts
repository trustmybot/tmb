// What a decorator does to a Python call, in type-based resolution (CODE_GRAPH.md, "A decorator's
// calls"). A decorator line `@f(...)` above a def that resolves to one def F by its declaration also
// reaches the def F returns as a wrapper; a call that resolves to one decorated def D by its own def
// also reaches the wrapper D's name holds once every decorator is proven. The rule only appends to an
// answer: an unproven case adds nothing. The fixtures are small programs of their own; each
// expectation is read off the rule, not off the graph's output.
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
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-decorators-")));
  bin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-decorators-bin-")));
  gitOnly = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-decorators-git-")));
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

type CallRow = { file: string; dst_name: string; line: number; dst: string | null; call_state: string | null; strategy: string };

async function typeBased(files: Record<string, string>): Promise<{ db: Database; rows: CallRow[] }> {
  const sha = commit(files);
  const db = openGraphDb(project, null);
  const stats = await buildLayer(db, project, sha, "b", { force: true, strategy: "type-based" });
  expect(stats.strategyNote).toBeNull();
  const rows = db
    .query(
      `SELECT s.path AS file, e.dst_name, e.line, d.path || ':' || d.qualified_name AS dst, e.call_state, e.strategy
       FROM edges e JOIN symbols s ON s.id = e.src_id LEFT JOIN symbols d ON d.id = e.dst_id
       WHERE e.layer = 'b' AND e.kind = 'calls' ORDER BY s.path, e.line, e.dst_name`,
    )
    .all() as CallRow[];
  return { db, rows };
}

/**
 * Every node the call of `name` written on `line` of `file` has an edge to, sorted. The call is one
 * call resolved by type-based resolution: its state is on its first row alone, and each further edge
 * is a row of its own at the call's place.
 */
function targets(rows: CallRow[], file: string, name: string, line: number): string[] {
  const found = rows.filter((r) => r.file === file && r.dst_name === name && r.line === line);
  if (found.length === 0) throw new Error(`no call of ${name} on ${file}:${line}: ${JSON.stringify(rows.filter((r) => r.file === file))}`);
  expect(found.map((r) => r.call_state).filter((s) => s !== null)).toEqual(["resolved"]);
  for (const r of found) expect(r.strategy).toBe("type-based");
  return found.map((r) => r.dst!).sort();
}

describe("a decorator factory's line reaches the def it returns", () => {
  test("`@route(\"/\")` above a def resolves to `route` and its nested `decorator`; a plain call of `route` keeps `route` alone", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/app.py": lines(
        "def route(rule):", // 1
        "    def decorator(f):",
        "        return f",
        "    return decorator",
        "", // 5
        "",
        '@route("/")',
        "def index():",
        "    return 1",
        "", // 10
        "",
        "def plain():",
        '    return route("/")',
      ),
    });
    expect(targets(rows, "pkg/app.py", "route", 7)).toEqual(["pkg/app.py:decorator", "pkg/app.py:route"]);
    expect(targets(rows, "pkg/app.py", "route", 13)).toEqual(["pkg/app.py:route"]);
    db.close();
  });

  test("a second return of another value, or the nested name bound twice in the factory, adds nothing", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/other.py": lines(
        "def route(rule):", // 1
        "    def decorator(f):",
        "        return f",
        "    if rule:",
        "        return decorator", // 5
        "    return None",
        "",
        "",
        '@route("/")',
        "def index():", // 10
        "    return 1",
      ),
      "pkg/twice.py": lines(
        "def route(rule):", // 1
        "    def decorator(f):",
        "        return f",
        "    if rule:",
        "        def decorator(f):", // 5
        "            return f",
        "    return decorator",
        "",
        "",
        '@route("/")', // 10
        "def index():",
        "    return 1",
      ),
    });
    expect(targets(rows, "pkg/other.py", "route", 9)).toEqual(["pkg/other.py:route"]);
    expect(targets(rows, "pkg/twice.py", "route", 10)).toEqual(["pkg/twice.py:route"]);
    db.close();
  });

  test("a factory line above a class adds nothing", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/cls.py": lines(
        "def register(name):", // 1
        "    def decorator(c):",
        "        return c",
        "    return decorator",
        "", // 5
        "",
        '@register("x")',
        "class Thing:",
        "    pass",
      ),
    });
    expect(targets(rows, "pkg/cls.py", "register", 7)).toEqual(["pkg/cls.py:register"]);
    db.close();
  });
});

describe("a call of a decorated def reaches the wrapper", () => {
  const LOGGED = (returned: string) =>
    lines(
      "import functools", // 1
      "",
      "",
      "def logged(f):",
      "    def wrapper(*a, **k):", // 5
      "        return f(*a, **k)",
      `    return ${returned}`,
      "",
      "",
      "@logged", // 10
      "def work():",
      "    return 1",
      "",
      "",
      "def main():", // 15
      "    return work()",
    );

  test("with `return functools.update_wrapper(wrapper, f)`, `return wrapper` and `return functools.wraps(f)(wrapper)`, `work()` resolves to `work` and the nested `wrapper`", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/update.py": LOGGED("functools.update_wrapper(wrapper, f)"),
      "pkg/bare.py": LOGGED("wrapper"),
      "pkg/wraps.py": LOGGED("functools.wraps(f)(wrapper)"),
    });
    for (const file of ["pkg/update.py", "pkg/bare.py", "pkg/wraps.py"]) expect(targets(rows, file, "work", 16)).toEqual([`${file}:work`, `${file}:wrapper`]);
    db.close();
  });

  test("a wrapper decorated by `@wraps(f)` imported from functools, under `@staticmethod`, is reached from `C.m()`", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/method.py": lines(
        "from functools import wraps", // 1
        "",
        "",
        "def logged(f):",
        "    @wraps(f)", // 5
        "    def wrapper(*a, **k):",
        "        return f(*a, **k)",
        "    return wrapper",
        "",
        "", // 10
        "class C:",
        "    @staticmethod",
        "    @logged",
        "    def m():",
        "        return 1", // 15
        "",
        "",
        "def main():",
        "    return C.m()",
      ),
    });
    expect(targets(rows, "pkg/method.py", "m", 19)).toEqual(["pkg/method.py:C.m", "pkg/method.py:wrapper"]);
    db.close();
  });

  test("a decorator that returns its argument leaves the wrapper below it as the value", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/keep.py": lines(
        "def keep(f):", // 1
        "    return f",
        "",
        "",
        "def logged(f):", // 5
        "    def wrapper(*a, **k):",
        "        return f(*a, **k)",
        "    return wrapper",
        "",
        "", // 10
        "@keep",
        "@logged",
        "def work():",
        "    return 1",
        "", // 15
        "",
        "@keep",
        "def alone():",
        "    return 2",
        "", // 20
        "",
        "def main():",
        "    work()",
        "    return alone()",
      ),
    });
    expect(targets(rows, "pkg/keep.py", "work", 23)).toEqual(["pkg/keep.py:work", "pkg/keep.py:wrapper"]);
    expect(targets(rows, "pkg/keep.py", "alone", 24)).toEqual(["pkg/keep.py:alone"]);
    db.close();
  });

  test("a second decorator above `@logged` that is a library's, or a name pyright cannot name as one def of the repo, adds nothing", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/library.py": lines(
        "import functools", // 1
        "",
        "",
        "def logged(f):",
        "    def wrapper(*a, **k):", // 5
        "        return f(*a, **k)",
        "    return wrapper",
        "",
        "",
        "@functools.cache", // 10
        "@logged",
        "def work():",
        "    return 1",
        "",
        "", // 15
        "def main():",
        "    return work()",
      ),
      "pkg/unnamed.py": lines(
        "import sys", // 1
        "",
        "",
        "def logged(f):",
        "    def wrapper(*a, **k):", // 5
        "        return f(*a, **k)",
        "    return wrapper",
        "",
        "",
        "if sys.argv:", // 10
        "    def other(f):",
        "        return f",
        "else:",
        "    def other(f):",
        "        return f", // 15
        "",
        "",
        "@other",
        "@logged",
        "def work():", // 20
        "    return 1",
        "",
        "",
        "def main():",
        "    return work()", // 25
      ),
    });
    expect(targets(rows, "pkg/library.py", "work", 17)).toEqual(["pkg/library.py:work"]);
    expect(targets(rows, "pkg/unnamed.py", "work", 25)).toEqual(["pkg/unnamed.py:work"]);
    db.close();
  });
});

describe("a decorated factory", () => {
  test("`@app.route(\"/\")` on a typed `app` resolves to `route`, the forwarding wrapper and `route`'s nested `decorator`; a wrapper that does not forward adds no nested def", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/web.py": lines(
        "def logged(f):", // 1
        "    def wrapper(*a, **k):",
        "        return f(*a, **k)",
        "    return wrapper",
        "", // 5
        "",
        "def quiet(f):",
        "    def silent(*a, **k):",
        "        f(*a, **k)",
        "        return None", // 10
        "    return silent",
        "",
        "",
        "class App:",
        "    @logged", // 15
        "    def route(self, rule):",
        "        def decorator(fn):",
        "            return fn",
        "        return decorator",
        "", // 20
        "    @quiet",
        "    def mount(self, rule):",
        "        def attach(fn):",
        "            return fn",
        "        return attach", // 25
        "",
        "",
        "def setup(app: App):",
        '    @app.route("/")',
        "    def index():", // 30
        "        return 1",
        "",
        '    @app.mount("/")',
        "    def other():",
        "        return 2", // 35
      ),
    });
    expect(targets(rows, "pkg/web.py", "route", 29)).toEqual(["pkg/web.py:App.route", "pkg/web.py:decorator", "pkg/web.py:wrapper"]);
    expect(targets(rows, "pkg/web.py", "mount", 33)).toEqual(["pkg/web.py:App.mount", "pkg/web.py:silent"]);
    db.close();
  });
});

describe("a wrapper bound as a class attribute", () => {
  test("`class B(A): route = lazy(A.route)` then `@b.route(\"/\")` gets no node through `A.route`", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/lazy.py": lines(
        "def lazy(f):", // 1
        "    def wrapper(*a, **k):",
        "        return f(*a, **k)",
        "    return wrapper",
        "", // 5
        "",
        "class A:",
        "    def route(self, rule):",
        "        def decorator(fn):",
        "            return fn", // 10
        "        return decorator",
        "",
        "",
        "class B(A):",
        "    route = lazy(A.route)", // 15
        "",
        "",
        "def setup(b: B):",
        '    @b.route("/")',
        "    def index():", // 20
        "        return 1",
      ),
    });
    const found = rows.filter((r) => r.file === "pkg/lazy.py" && r.dst_name === "route" && r.line === 19);
    expect(found.length).toBeGreaterThan(0);
    expect(found.map((r) => r.dst)).not.toContain("pkg/lazy.py:decorator");
    expect(found.map((r) => r.dst)).not.toContain("pkg/lazy.py:wrapper");
    db.close();
  });
});

describe("a return wrapped in typing.cast", () => {
  // `typing.cast(T, X)` returns X unchanged by its documented definition: the rule reads its second argument.
  const CAST = (imports: string[], returned: string) =>
    lines(
      ...imports, // 1, 2
      "",
      "",
      "def deco(f):", // 5
      "    def w(*a):",
      "        return f(*a)",
      `    return ${returned}`,
      "",
      "", // 10
      "@deco",
      "def g():",
      "    return 1",
      "",
      "", // 15
      "def main():",
      "    return g()",
    );

  test("`return t.cast(t.Any, update_wrapper(w, f))` with `import typing as t`, and with `from typing import cast`, reaches `g` and `w`", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/alias.py": CAST(["import typing as t", "from functools import update_wrapper"], "t.cast(t.Any, update_wrapper(w, f))"),
      "pkg/named.py": CAST(["from typing import Any, cast", "from functools import update_wrapper"], "cast(Any, update_wrapper(w, f))"),
      "pkg/inner.py": CAST(["from typing import Any, cast", "import functools"], "functools.update_wrapper(cast(Any, w), f)"),
      "pkg/twice.py": CAST(["import typing", "import typing_extensions"], "typing_extensions.cast(typing.Any, typing.cast(typing.Any, w))"),
    });
    for (const file of ["pkg/alias.py", "pkg/named.py", "pkg/inner.py", "pkg/twice.py"]) expect(targets(rows, file, "g", 17)).toEqual([`${file}:g`, `${file}:w`]);
    db.close();
  });

  test("a `cast` the repo defines, or rebinds, proves nothing: `g()` resolves to `g` alone", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/own.py": CAST(["from functools import update_wrapper", "def cast(typ, val): return update_wrapper"], "cast(object, update_wrapper(w, f))"),
      "pkg/rebound.py": CAST(["from typing import cast", "from functools import update_wrapper; cast = lambda typ, val: None"], "cast(object, update_wrapper(w, f))"),
    });
    expect(targets(rows, "pkg/own.py", "g", 17)).toEqual(["pkg/own.py:g"]);
    expect(targets(rows, "pkg/rebound.py", "g", 17)).toEqual(["pkg/rebound.py:g"]);
    db.close();
  });

  test("a cast return of the argument, and a forwarding wrapper whose return is cast, are read through the cast", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/keep.py": lines(
        "from typing import Any, cast", // 1
        "",
        "",
        "def keep(f):",
        "    return cast(Any, f)", // 5
        "",
        "",
        "def logged(f):",
        "    def wrapper(*a):",
        "        return cast(Any, f(*a))", // 10
        "    return cast(Any, wrapper)",
        "",
        "",
        "@keep",
        "@logged", // 15
        "def work():",
        "    return 1",
        "",
        "",
        "def main():", // 20
        "    return work()",
      ),
    });
    expect(targets(rows, "pkg/keep.py", "work", 21)).toEqual(["pkg/keep.py:work", "pkg/keep.py:wrapper"]);
    db.close();
  });

  test("a method decorated by a cast-returning decorator, used as a factory `@app.route(\"/\")` on a typed `app`, resolves to the method, the wrapper and the method's nested def", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/web.py": lines(
        "import typing as t", // 1
        "from functools import update_wrapper",
        "",
        "",
        "def setupmethod(f):", // 5
        "    def wrapper_func(self, *a):",
        "        return f(self, *a)",
        "    return t.cast(t.Any, update_wrapper(wrapper_func, f))",
        "",
        "", // 10
        "class App:",
        "    @setupmethod",
        "    def route(self, rule):",
        "        def decorator(fn):",
        "            return fn", // 15
        "        return decorator",
        "",
        "",
        "def setup(app: App):",
        '    @app.route("/")', // 20
        "    def index():",
        "        return 1",
      ),
    });
    expect(targets(rows, "pkg/web.py", "route", 20)).toEqual(["pkg/web.py:App.route", "pkg/web.py:decorator", "pkg/web.py:wrapper_func"]);
    db.close();
  });
});
