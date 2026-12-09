// Python's library-import rule in type-based resolution (src/engine/graph/languages/python/README.md,
// "Calls"): a call of a name, or of an attribute chain rooted at one, whose one binding is an
// absolute import of a module that a dependency declaration of the repo names, that no path of the
// repo names and that pyright leaves unresolved, is external (CODE_GRAPH.md, "The three states of a
// call site": `import pkg` then `pkg.f()`), so the graph does not depend on what is installed. The
// packages the fixtures import exist nowhere; each expectation is read off the rule, not off the
// graph's output.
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

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-library-imports-")));
  bin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-library-imports-bin-")));
  gitOnly = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-library-imports-git-")));
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  symlinkSync(realGit, path.join(gitOnly, "git"));
  // A stand-in Python on the PATH that names no package folder: no package is installed where pyright looks.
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

type CallRow = { src: string; dst_name: string; dst: string | null; call_state: string };

/** A `pyproject.toml` declaring the made-up library the fixtures import. */
const DECLARES_VOIDLIB = lines("[project]", 'name = "demo"', 'dependencies = ["zqvoidlib>=1.0"]');

/** Builds the commit's type-based layer; the repo declares `zqvoidlib` unless `declared` is false or the files give their own `pyproject.toml`. */
async function typeBased(files: Record<string, string>, declared = true): Promise<CallRow[]> {
  const defaults: Record<string, string> = { ".gitignore": ".tmb/\n", ...(declared ? { "pyproject.toml": DECLARES_VOIDLIB } : {}) };
  for (const [file, text] of Object.entries({ ...defaults, ...files })) {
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
      `SELECT s.path || ':' || s.qualified_name AS src, e.dst_name, d.path || ':' || d.qualified_name AS dst, e.call_state
       FROM edges e JOIN symbols s ON s.id = e.src_id LEFT JOIN symbols d ON d.id = e.dst_id
       WHERE e.layer = 'b' AND e.call_state IS NOT NULL ORDER BY s.path, e.line, e.dst_name`,
    )
    .all() as CallRow[];
  db.close();
  return rows;
}

/** The state of the one call of `name` in the symbol `src`, `path:qualified`, and its target when resolved. */
function stateOf(rows: CallRow[], src: string, name: string): string {
  const found = rows.filter((r) => r.src === src && r.dst_name === name);
  if (found.length !== 1) throw new Error(`${found.length} calls of ${name} in ${src}: ${JSON.stringify(rows.filter((r) => r.src === src))}`);
  return found[0]!.call_state === "resolved" ? `resolved ${found[0]!.dst}` : found[0]!.call_state;
}

describe("a call rooted at an import of a package that is not installed", () => {
  test("a name or an attribute chain whose root is the import, or a module-level name bound once to such a chain, is external", async () => {
    const rows = await typeBased({
      "app/__init__.py": "",
      "app/use.py": lines(
        "import zqvoidlib",
        "import zqvoidlib.parts as parts",
        "from zqvoidlib import kit",
        "from zqvoidlib.kit import make as mk",
        "",
        "handle = kit.conf.handle",
        "",
        "",
        "def direct():",
        '    return zqvoidlib.open("x")',
        "",
        "",
        "def via_from():",
        "    return kit.Index.create()",
        "",
        "",
        "def via_alias():",
        "    return parts.run()",
        "",
        "",
        "def bare():",
        "    return mk()",
        "",
        "",
        "def via_module_name():",
        "    return handle.go()",
        "",
        "",
        "def returned():",
        '    script = zqvoidlib.Script("x")',
        "    return script.goto()",
      ),
    });
    expect(stateOf(rows, "app/use.py:direct", "open")).toBe("external");
    expect(stateOf(rows, "app/use.py:via_from", "create")).toBe("external");
    expect(stateOf(rows, "app/use.py:via_alias", "run")).toBe("external");
    expect(stateOf(rows, "app/use.py:bare", "make")).toBe("external");
    expect(stateOf(rows, "app/use.py:via_module_name", "go")).toBe("external");
    expect(stateOf(rows, "app/use.py:returned", "Script")).toBe("external");
    // A value the library returned may run code of the repo passed to it: its method stays unresolved.
    expect(stateOf(rows, "app/use.py:returned", "goto")).toBe("unresolved");
  });

  test("a value the library returned, bound at module level or in a def, and a call of a call's result stay unresolved", async () => {
    const rows = await typeBased({
      "app/__init__.py": "",
      "app/use.py": lines(
        "from zqvoidlib import kit",
        "",
        "loaded = kit.load()",
        "",
        "",
        "def module_value():",
        "    return loaded.go()",
        "",
        "",
        "def local_chain():",
        "    h = kit.conf.handle",
        "    return h.go()",
        "",
        "",
        "def chained():",
        "    return kit.load().go()",
      ),
    });
    expect(stateOf(rows, "app/use.py:module_value", "go")).toBe("unresolved");
    expect(stateOf(rows, "app/use.py:local_chain", "go")).toBe("unresolved");
    expect(stateOf(rows, "app/use.py:chained", "go")).toBe("unresolved");
    expect(stateOf(rows, "app/use.py:chained", "load")).toBe("external");
  });
});

describe("what is not the rule's", () => {
  test("a repo package of the same shape resolves as before", async () => {
    const rows = await typeBased({
      "localkit/__init__.py": "",
      "localkit/kit.py": lines("class Index:", "    @classmethod", "    def create(cls):", "        return cls()", "", "", "def make():", "    return 1"),
      "app/__init__.py": "",
      "app/use.py": lines("from localkit import kit", "from localkit.kit import make as mk", "", "", "def via_from():", "    return kit.Index.create()", "", "", "def bare():", "    return mk()"),
    });
    expect(stateOf(rows, "app/use.py:via_from", "create")).toBe("resolved localkit/kit.py:Index.create");
    expect(stateOf(rows, "app/use.py:bare", "make")).toBe("resolved localkit/kit.py:make");
  });

  test("an import of a declared module a file of the repo provides, which pyright does not find, stays unresolved", async () => {
    const rows = await typeBased({
      "requirements.txt": "zqhidden\n",
      "vendor/zqhidden/__init__.py": lines("def run():", "    return 1"),
      "app/__init__.py": "",
      "app/use.py": lines("import zqhidden", "", "", "def go():", "    return zqhidden.run()"),
    });
    expect(stateOf(rows, "app/use.py:go", "run")).toBe("unresolved");
  });

  test("a relative import of a module that does not exist stays unresolved", async () => {
    const rows = await typeBased({
      "app/__init__.py": "",
      "app/use.py": lines("from .zqmissing import thing", "from . import zqgone", "", "", "def go():", "    thing()", "    return zqgone.run()"),
    });
    expect(stateOf(rows, "app/use.py:go", "thing")).toBe("unresolved");
    expect(stateOf(rows, "app/use.py:go", "run")).toBe("unresolved");
  });

  test("a root bound more than once or rebound stays unresolved", async () => {
    const rows = await typeBased({
      "app/__init__.py": "",
      "app/use.py": lines(
        "try:",
        "    import zqvoidlib",
        "except ImportError:",
        "    zqvoidlib = None",
        "from zqvoidlib import kit",
        "",
        "handle = kit.conf.handle",
        "twice = kit.one",
        "twice = kit.two",
        "",
        "",
        "def reset():",
        "    global handle",
        "    handle = None",
        "",
        "",
        "def guarded():",
        '    return zqvoidlib.open("x")',
        "",
        "",
        "def via_rebound_name():",
        "    return handle.go()",
        "",
        "",
        "def via_twice():",
        "    return twice.go()",
        "",
        "",
        "def still_once():",
        "    return kit.conf.go()",
      ),
    });
    expect(stateOf(rows, "app/use.py:guarded", "open")).toBe("unresolved");
    expect(stateOf(rows, "app/use.py:via_rebound_name", "go")).toBe("unresolved");
    expect(stateOf(rows, "app/use.py:via_twice", "go")).toBe("unresolved");
    expect(stateOf(rows, "app/use.py:still_once", "go")).toBe("external");
  });

  test("an attribute path a file of the repo stores to stays unresolved, and other paths of the package stay external", async () => {
    const rows = await typeBased({
      "app/__init__.py": "",
      "app/use.py": lines(
        "import zqvoidlib",
        "from zqvoidlib import kit",
        "",
        "",
        "def stored():",
        '    return zqvoidlib.open("x")',
        "",
        "",
        "def below_stored():",
        "    return kit.Index.create()",
        "",
        "",
        "def set_by_setattr():",
        "    return kit.load()",
        "",
        "",
        "def other():",
        "    return zqvoidlib.close()",
      ),
      "tests/__init__.py": "",
      "tests/conftest.py": lines(
        "import zqvoidlib",
        "import zqvoidlib.kit as patched",
        "",
        "",
        "def mine(*args):",
        "    return None",
        "",
        "",
        "zqvoidlib.open = mine",
        "patched.Index = object",
        'setattr(patched, "load", mine)',
      ),
    });
    expect(stateOf(rows, "app/use.py:stored", "open")).toBe("unresolved");
    expect(stateOf(rows, "app/use.py:below_stored", "create")).toBe("unresolved");
    expect(stateOf(rows, "app/use.py:set_by_setattr", "load")).toBe("unresolved");
    expect(stateOf(rows, "app/use.py:other", "close")).toBe("external");
  });
});


describe("the reviewer's probes: a module the repo may build or generate, which it does not declare", () => {
  test("a module CMake or Meson builds from joined names, an aliased Extension, a build script not named setup.py and a module generated from a .proto stay unresolved", async () => {
    const rows = await typeBased({
      "CMakeLists.txt": lines("cmake_minimum_required(VERSION 3.20)", "project(zqjoin C)", "add_library(${PROJECT_NAME}_core MODULE csrc/a.c)"),
      "sub/meson.build": lines("name = 'zqmes'", "py = import('python').find_installation()", "py.extension_module(name + '_speedups', 'b.c')"),
      "setup.py": lines("from setuptools import Extension as Ext, setup", "", 'setup(name="demo", install_requires=["zqvoidlib"], ext_modules=[Ext("zqalias", ["csrc/c.c"])])'),
      "pyproject.toml": lines("[tool.zqpoetish.build]", 'script = "build_ext.py"'),
      "build_ext.py": lines("from setuptools import Extension", "", 'EXTENSIONS = [Extension("zqpoet", ["csrc/d.c"])]'),
      "protos/zqmsg.proto": lines('syntax = "proto3";', "message Ping {}"),
      "app/__init__.py": "",
      "app/use.py": lines(
        "import zqjoin_core",
        "import zqmes_speedups",
        "import zqalias",
        "import zqpoet",
        "import zqmsg_pb2",
        "import zqvoidlib",
        "",
        "",
        "def go():",
        "    zqjoin_core.a()",
        "    zqmes_speedups.b()",
        "    zqalias.c()",
        "    zqpoet.d()",
        "    zqmsg_pb2.Ping()",
        '    return zqvoidlib.open("x")',
      ),
    });
    for (const name of ["a", "b", "c", "d", "Ping"]) expect(stateOf(rows, "app/use.py:go", name)).toBe("unresolved");
    // The setup script's plain list declares the library: the rule is on in this repo.
    expect(stateOf(rows, "app/use.py:go", "open")).toBe("external");
  });

  test("a declared module the repo also holds as a .pyx, a compiled extension or a folder stays unresolved", async () => {
    const rows = await typeBased({
      "requirements.txt": lines("zqcy", "zqso", "zqpyd", "zqvendored", "zqvoidlib"),
      "zqcy.pyx": lines("def run():", "    return 1"),
      "native/zqso.cpython-311-darwin.so": "\x7fELF\x02\x01\x01\0compiled",
      "win/zqpyd.pyd": "MZ\0compiled",
      "third_party/zqvendored/README": "a vendored copy\n",
      "app/__init__.py": "",
      "app/use.py": lines(
        "import zqcy",
        "import zqso",
        "import zqpyd",
        "import zqvendored",
        "import zqvoidlib",
        "",
        "",
        "def go():",
        "    zqcy.run()",
        "    zqso.run()",
        "    zqpyd.run()",
        "    zqvendored.run()",
        '    return zqvoidlib.open("x")',
      ),
    }, false);
    expect(rows.filter((r) => r.src === "app/use.py:go" && r.dst_name === "run").map((r) => r.call_state)).toEqual(["unresolved", "unresolved", "unresolved", "unresolved"]);
    expect(stateOf(rows, "app/use.py:go", "open")).toBe("external");
  });
});

describe("the declarations the rule reads", () => {
  test("each declaration format names a library imported under its distribution's normalized name: the call is external", async () => {
    const rows = await typeBased({
      "pyproject.toml": lines(
        "[project]",
        'name = "demo"',
        'dependencies = ["Zq-Dash.Lib>=1.0", "zqmark; python_version < \'3.8\'"]',
        "",
        "[project.optional-dependencies]",
        'fast = ["zqoptional[speed]~=2.0"]',
        "",
        "[dependency-groups]",
        'dev = ["zqgroup", { include-group = "fast" }]',
        "",
        "[build-system]",
        'requires = ["zqbuildreq @ https://example.invalid/zqbuildreq.tar.gz"]',
        "",
        "[tool.zqpoetish.dependencies]",
        'python = "^3.10"',
        'zqkeyed = { version = "^1.0", optional = true }',
        "",
        "[tool.zqpoetish.group.test.dependencies]",
        'zqgrouped = "*"',
        "",
        "[tool.zqpdmish.dev-dependencies]",
        'lint = ["zqlisted!=1.1"]',
        "",
        "[tool.zquvish]",
        'dev-dependencies = ["zqdevlist"]',
      ),
      "requirements.txt": lines("# pinned", "zqreq==1.0  # inline comment", "-r requirements/base.txt", "--requirement=requirements/extra.in"),
      "requirements/base.txt": lines("zqincluded[x]>=3"),
      "requirements/extra.in": lines("zqextra"),
      "setup.cfg": lines("[options]", "install_requires =", "    zqcfg>=1", "    # a comment", "tests_require = zqcfgtest", "", "[options.extras_require]", "docs =", "    zqcfgextra"),
      "pkg/setup.py": lines(
        "from setuptools import setup",
        "",
        'setup(name="demo", install_requires=["zqscript>=1"], setup_requires=("zqsetupreq",), extras_require={"all": ["zqscriptextra"]})',
      ),
      "app/__init__.py": "",
      "app/use.py": lines(
        "import zq_dash_lib, zqmark, zqoptional, zqgroup, zqbuildreq, zqkeyed, zqgrouped, zqlisted, zqdevlist",
        "import zqreq, zqincluded, zqextra, zqcfg, zqcfgtest, zqcfgextra, zqscript, zqsetupreq, zqscriptextra",
        "",
        "",
        "def go():",
        "    zq_dash_lib.f1()",
        "    zqmark.f2()",
        "    zqoptional.f3()",
        "    zqgroup.f4()",
        "    zqbuildreq.f5()",
        "    zqkeyed.f6()",
        "    zqgrouped.f7()",
        "    zqlisted.f8()",
        "    zqdevlist.f9()",
        "    zqreq.f10()",
        "    zqincluded.f11()",
        "    zqextra.f12()",
        "    zqcfg.f13()",
        "    zqcfgtest.f14()",
        "    zqcfgextra.f15()",
        "    zqscript.f16()",
        "    zqsetupreq.f17()",
        "    zqscriptextra.f18()",
      ),
    });
    for (let n = 1; n <= 18; n++) expect([`f${n}`, stateOf(rows, "app/use.py:go", `f${n}`)]).toEqual([`f${n}`, "external"]);
  });

  test("an import whose name differs from every declared distribution stays unresolved", async () => {
    const differs = await typeBased({
      "pyproject.toml": lines("[project]", 'name = "demo"', 'dependencies = ["PyZqYaml", "zqvoidlib"]'),
      "app/__init__.py": "",
      "app/use.py": lines("import zqyaml", "import zqvoidlib", "", "", "def go():", "    zqyaml.load()", '    return zqvoidlib.open("x")'),
    });
    expect(stateOf(differs, "app/use.py:go", "load")).toBe("unresolved");
    expect(stateOf(differs, "app/use.py:go", "open")).toBe("external");
  });

  test("a repo with no declaration file leaves every call through a missing module unresolved", async () => {
    const rows = await typeBased({ "app/__init__.py": "", "app/use.py": lines("import zqvoidlib", "", "", "def go():", '    return zqvoidlib.open("x")') }, false);
    expect(stateOf(rows, "app/use.py:go", "open")).toBe("unresolved");
  });

  test("a declaration that cannot be read statically, or that is no declaration, proves nothing", async () => {
    const rows = await typeBased({
      "pyproject.toml": lines("[project", 'dependencies = ["zqbadtoml"]'),
      "requirements.txt": lines("-e ./zqeditable", "https://example.invalid/zqurl.tar.gz", "-c constraints.txt", "-r missing.txt"),
      "constraints.txt": lines("zqconstraint==1"),
      "setup.py": lines("from setuptools import setup", "from buildhelp import read_requirements", "", "REQS = [\"zqbyname\"]", "", 'setup(name="demo", install_requires=REQS, tests_require=read_requirements(), extras_require=dict(all=["zqbycall"]))'),
      "app/__init__.py": "",
      "app/use.py": lines(
        "import zqbadtoml, zqeditable, zqurl, zqconstraint, zqbyname, zqbycall",
        "",
        "",
        "def go():",
        "    zqbadtoml.g1()",
        "    zqeditable.g2()",
        "    zqurl.g3()",
        "    zqconstraint.g4()",
        "    zqbyname.g5()",
        "    zqbycall.g6()",
      ),
    });
    for (let n = 1; n <= 6; n++) expect([`g${n}`, stateOf(rows, "app/use.py:go", `g${n}`)]).toEqual([`g${n}`, "unresolved"]);
  });
});
