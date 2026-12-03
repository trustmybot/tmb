// A decorator factory that also works as a plain decorator, in type-based resolution (CODE_GRAPH.md,
// "A decorator's calls"). Its returns differ, so the factory rule, which needs every return to be the
// one nested def, adds nothing. A decorator line `@f(...)` still reaches the nested def as a must edge
// when the source proves the path this call takes returns it: every return F can take, read with each
// `is None`-tested parameter the call leaves at its default None, is that def. Any other case keeps
// the rows it has today. The fixtures are small programs of their own; each expectation is read off
// the rule, not off the graph's output.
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
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-dual-use-")));
  bin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-dual-use-bin-")));
  gitOnly = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-python-dual-use-git-")));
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

/** Shape (a): a keyword-or-positional parameter, default None, tested by `is None`; the bare form calls the nested def itself. */
const DUAL = (decorators: readonly string[]) =>
  lines(
    "def task(maybe=None, **kw):", // 1
    "    def wrap(c):",
    "        return c",
    "    if maybe is None:",
    "        return wrap", // 5
    "    return wrap(maybe)",
    "",
    "",
    "some = 1",
    "a = []", // 10
    "k = {}",
    "",
    ...decorators.flatMap((d) => [d, "def job():", "    return 1", ""]), // 13, 17, 21, ...
  );

describe("a factory that also works as a plain decorator: the must edge", () => {
  test("shape (a): `@task(x=1)` and `@task()` reach `task` and, as a must edge, its nested `wrap`", async () => {
    const { db, rows } = await typeBased({ "pkg/__init__.py": "", "pkg/a.py": DUAL(["@task(x=1)", "@task()"]) });
    expect(targets(rows, "pkg/a.py", "task", 13)).toEqual(["pkg/a.py:task", "pkg/a.py:wrap"]);
    expect(targets(rows, "pkg/a.py", "task", 17)).toEqual(["pkg/a.py:task", "pkg/a.py:wrap"]);
    db.close();
  });

  test("the guarded parameter passed, positionally, by keyword, through `*a` or `**k`, gives no must edge to `wrap`", async () => {
    const { db, rows } = await typeBased({ "pkg/__init__.py": "", "pkg/a.py": DUAL(["@task(some)", "@task(maybe=some)", "@task(*a)", "@task(**k)"]) });
    for (const line of [13, 17, 21, 25]) expect(targets(rows, "pkg/a.py", "task", line)).toEqual(["pkg/a.py:task"]);
    db.close();
  });

  test("the guarded parameter reassigned, augmented or deleted in the factory gives no must edge", async () => {
    const shaped = (rebind: string) =>
      lines(
        "def task(maybe=None, **kw):", // 1
        "    def wrap(c):",
        "        return c",
        `    ${rebind}`,
        "    if maybe is None:", // 5
        "        return wrap",
        "    return wrap(maybe)",
        "",
        "",
        "@task()", // 10
        "def job():",
        "    return 1",
      );
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/set.py": shaped("maybe = kw.get('m')"),
      "pkg/aug.py": shaped("maybe += 0"),
      "pkg/glob.py": shaped("global maybe"),
    });
    for (const file of ["pkg/set.py", "pkg/aug.py", "pkg/glob.py"]) expect(targets(rows, file, "task", 10)).toEqual([`${file}:task`]);
    db.close();
  });

  test("`if p is not None: return wrap(p)`, an `elif` chain and a keyword-only parameter fold the same way", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/notnone.py": lines(
        "def task(maybe=None):", // 1
        "    def wrap(c):",
        "        return c",
        "    if maybe is not None:",
        "        return wrap(maybe)", // 5
        "    return wrap",
        "",
        "",
        "@task()",
        "def job():", // 10
        "    return 1",
      ),
      "pkg/elif.py": lines(
        "def task(name, maybe=None):", // 1
        "    def wrap(c):",
        "        return c",
        "    if name:",
        "        pass", // 5
        "    elif maybe is None:",
        "        return wrap",
        "    else:",
        "        return wrap(maybe)",
        "    return wrap", // 10
        "",
        "",
        '@task("x")',
        "def job():",
        "    return 1", // 15
      ),
      "pkg/kwonly.py": lines(
        "def task(*args, maybe=None):", // 1
        "    def wrap(c):",
        "        return c",
        "    if maybe is None:",
        "        return wrap", // 5
        "    return wrap(maybe)",
        "",
        "",
        "@task(1, 2)",
        "def job():", // 10
        "    return 1",
      ),
    });
    expect(targets(rows, "pkg/notnone.py", "task", 9)).toEqual(["pkg/notnone.py:task", "pkg/notnone.py:wrap"]);
    expect(targets(rows, "pkg/elif.py", "task", 13)).toEqual(["pkg/elif.py:task", "pkg/elif.py:wrap"]);
    expect(targets(rows, "pkg/kwonly.py", "task", 9)).toEqual(["pkg/kwonly.py:task", "pkg/kwonly.py:wrap"]);
    db.close();
  });

  test("a method: `@reg.task(x=1)` reaches the nested `wrap`; `@reg.task(1)` may reach the guarded parameter and does not", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/m.py": lines(
        "class Registry:", // 1
        "    def task(self, maybe=None, **kw):",
        "        def wrap(c):",
        "            return c",
        "        if maybe is None:", // 5
        "            return wrap",
        "        return wrap(maybe)",
        "",
        "",
        "reg = Registry()", // 10
        "",
        "",
        "@reg.task(x=1)",
        "def job():",
        "    return 1", // 15
        "",
        "",
        "@reg.task(1)",
        "def other():",
        "    return 1", // 20
      ),
    });
    expect(targets(rows, "pkg/m.py", "task", 13)).toEqual(["pkg/m.py:Registry.task", "pkg/m.py:wrap"]);
    expect(targets(rows, "pkg/m.py", "task", 18)).toEqual(["pkg/m.py:Registry.task"]);
    db.close();
  });

  test("a test other than `p is None`, a return in a loop, or a reached return of another def gives no must edge", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/truthy.py": lines(
        "def task(maybe=None):", // 1
        "    def wrap(c):",
        "        return c",
        "    if not maybe:",
        "        return wrap", // 5
        "    return wrap(maybe)",
        "",
        "",
        "@task()",
        "def job():", // 10
        "    return 1",
      ),
      "pkg/loop.py": lines(
        "def task(maybe=None):", // 1
        "    def wrap(c):",
        "        return c",
        "    for _ in range(1):",
        "        if maybe is None:", // 5
        "            return wrap",
        "    return wrap(maybe)",
        "",
        "",
        "@task()", // 10
        "def job():",
        "    return 1",
      ),
      "pkg/two.py": lines(
        "def task(maybe=None, other=0):", // 1
        "    def wrap(c):",
        "        return c",
        "    def other_wrap(c):",
        "        return c", // 5
        "    if maybe is None:",
        "        if other:",
        "            return other_wrap",
        "        return wrap",
        "    return wrap(maybe)", // 10
        "",
        "",
        "@task()",
        "def job():",
        "    return 1", // 15
      ),
    });
    expect(targets(rows, "pkg/truthy.py", "task", 9)).toEqual(["pkg/truthy.py:task"]);
    expect(targets(rows, "pkg/loop.py", "task", 10)).toEqual(["pkg/loop.py:task"]);
    expect(targets(rows, "pkg/two.py", "task", 13)).toEqual(["pkg/two.py:task"]);
    db.close();
  });
});

describe("shapes the must edge does not prove keep the rows they have today", () => {
  test("shapes (b) and (c), a `callable(p)` guard or a local, keep `f` alone at `@f()` and `@f('name')`", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/b.py": lines(
        "def command(name=None):", // 1
        "    func = None",
        "    if callable(name):",
        "        func = name",
        "        name = None", // 5
        "    def decorator(g):",
        "        return g",
        "    if func is not None:",
        "        return decorator(func)",
        "    return decorator", // 10
        "",
        "",
        "@command()",
        "def one():",
        "    return 1", // 15
        "",
        "",
        '@command("name")',
        "def two():",
        "    return 1", // 20
      ),
      "pkg/c.py": lines(
        "class Group:", // 1
        "    def add(self, g):",
        "        return g",
        "",
        "    def command(self, name=None):", // 5
        "        if callable(name):",
        "            self.add(name)",
        "            return name",
        "        def decorator(g):",
        "            return g", // 10
        "        return decorator",
        "",
        "",
        "group = Group()",
        "", // 15
        "",
        "@group.command()",
        "def one():",
        "    return 1",
        "", // 20
        "",
        '@group.command("name")',
        "def two():",
        "    return 1",
      ),
    });
    expect(targets(rows, "pkg/b.py", "command", 13)).toEqual(["pkg/b.py:command"]);
    expect(targets(rows, "pkg/b.py", "command", 18)).toEqual(["pkg/b.py:command"]);
    expect(targets(rows, "pkg/c.py", "command", 17)).toEqual(["pkg/c.py:Group.command"]);
    expect(targets(rows, "pkg/c.py", "command", 22)).toEqual(["pkg/c.py:Group.command"]);
    db.close();
  });

  test("a factory with a return that calls something else, an attribute or a lambda gets nothing new", async () => {
    const shaped = (guard: string, other: string) =>
      lines(
        "import types",
        "", // 2
        "",
        "def task(maybe=None):",
        "    def wrap(c):", // 5
        "        return c",
        `    if ${guard}:`,
        `        return ${other}`,
        "    return wrap",
        "", // 10
        "",
        "@task()",
        "def job():",
        "    return 1",
      );
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/call.py": shaped("callable(maybe)", "print(maybe)"),
      "pkg/attr.py": shaped("callable(maybe)", "types.SimpleNamespace"),
      "pkg/lam.py": shaped("callable(maybe)", "lambda c: c"),
      // Under an `is not None` test the fold never takes the other return at this line, so `wrap` is a must edge whatever that return is.
      "pkg/folded.py": shaped("maybe is not None", "print(maybe)"),
    });
    for (const file of ["pkg/call.py", "pkg/attr.py", "pkg/lam.py"]) expect(targets(rows, file, "task", 12)).toEqual([`${file}:task`]);
    expect(targets(rows, "pkg/folded.py", "task", 12)).toEqual(["pkg/folded.py:task", "pkg/folded.py:wrap"]);
    db.close();
  });

  test("a bare `@task`, a written call `task()` and a factory whose every return is the nested def keep their rows", async () => {
    const { db, rows } = await typeBased({
      "pkg/__init__.py": "",
      "pkg/a.py": lines(
        "def task(maybe=None, **kw):", // 1
        "    def wrap(c):",
        "        return c",
        "    if maybe is None:",
        "        return wrap", // 5
        "    return wrap(maybe)",
        "",
        "",
        "@task",
        "def job():", // 10
        "    return 1",
        "",
        "",
        "def main():",
        "    return task()", // 15
      ),
      "pkg/plain.py": lines(
        "def route(rule=None):", // 1
        "    def decorator(f):",
        "        return f",
        "    return decorator",
        "", // 5
        "",
        "@route()",
        "def index():",
        "    return 1",
      ),
    });
    expect(targets(rows, "pkg/a.py", "task", 9)).toEqual(["pkg/a.py:task"]);
    expect(targets(rows, "pkg/a.py", "task", 15)).toEqual(["pkg/a.py:task"]);
    expect(targets(rows, "pkg/plain.py", "route", 7)).toEqual(["pkg/plain.py:decorator", "pkg/plain.py:route"]);
    db.close();
  });
});
