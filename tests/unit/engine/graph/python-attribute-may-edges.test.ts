// The attribute rule, a may edge rule, for Python in type-based resolution (CODE_GRAPH.md, "Edges on
// proof"): a call `r.x(...)` that no proof resolves, whose receiver's class K is known, may run each
// def or class a store to `x` in K's class tree (K, its bases, its subclasses in the repo) can hold.
// A stored parameter is followed to its def's callers as the parameter rule follows one. The
// fixtures are small programs of their own; each expectation is read off Python's attribute rule,
// not off the graph's output. Each call is found by the comment on its line.
import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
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
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-attribute-may-")));
  bin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-attribute-may-bin-")));
  gitOnly = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-attribute-may-git-")));
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  symlinkSync(realGit, path.join(gitOnly, "git"));
  // A stand-in Python on the PATH that names no package folder: type-based resolution runs with no packages.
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

type MayRow = { path: string; line: number; src: string; dst: string; candidates: number; rule: string };

async function typeBased(files: Record<string, string>) {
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
      `SELECT s.path, m.line, s.qualified_name AS src, d.qualified_name AS dst, m.candidates, m.rule
       FROM may_edges m JOIN symbols s ON s.id = m.src_id JOIN symbols d ON d.id = m.dst_id
       WHERE m.layer = 'b' ORDER BY s.path, m.line, d.qualified_name`,
    )
    .all() as MayRow[];
  return { db, rows };
}

const lineOf = (files: Record<string, string>, file: string, marker: string): number => {
  const line = files[file]!.split("\n").findIndex((l) => l.endsWith(`# site:${marker}`)) + 1;
  if (line === 0) throw new Error(`no line marked # site:${marker}`);
  return line;
};

/** The may edges of one rule at the call a marker names, as `target (candidates)`. */
function at(rows: MayRow[], files: Record<string, string>, file: string, marker: string, rule = "attribute"): string[] {
  const line = lineOf(files, file, marker);
  return rows.filter((r) => r.path === file && r.line === line && r.rule === rule).map((r) => `${r.dst} (${r.candidates})`);
}

/** The call rows of the edges table at the call a marker names: target and state. */
function callAt(db: Database, files: Record<string, string>, file: string, marker: string): { dst: string | null; call_state: string }[] {
  return db
    .query(
      `SELECT d.qualified_name AS dst, e.call_state FROM edges e JOIN symbols s ON s.id = e.src_id LEFT JOIN symbols d ON d.id = e.dst_id
       WHERE e.layer = 'b' AND s.path = ? AND e.line = ? AND e.call_state IS NOT NULL`,
    )
    .all(file, lineOf(files, file, marker)) as { dst: string | null; call_state: string }[];
}

/** The example of the rule: a stored parameter with a default, constructed with another value; and a receiver typed by its annotation, and one of no known type. */
const CLIENT: Record<string, string> = {
  "client.py": lines(
    "def default_handler(x):",
    "    return x",
    "",
    "",
    "def log_and_send(x):",
    "    return x",
    "",
    "",
    "class Client:",
    "    def __init__(self, handler=default_handler):",
    "        self.handler = handler",
    "",
    "    def send(self, x):",
    "        return self.handler(x)  # site:send",
    "",
    "",
    "def run(c: Client):",
    "    c.handler(1)  # site:typed",
    "",
    "",
    "def blind(c):",
    "    c.handler(1)  # site:unknown",
    "",
    "",
    "Client(handler=log_and_send)",
  ),
};

/** Stores of a def by name, of `a or b`, and of a literal; and a declared method. */
const STORES: Record<string, string> = {
  "stores.py": lines(
    "def first():",
    "    return 1",
    "",
    "",
    "def second():",
    "    return 2",
    "",
    "",
    "def fallback():",
    "    return 3",
    "",
    "",
    "def custom():",
    "    return 4",
    "",
    "",
    "class Switch:",
    "    def __init__(self):",
    "        self.step = first",
    "",
    "    def flip(self):",
    "        self.step = second",
    "",
    "    def go(self):",
    "        self.step()  # site:by_name",
    "",
    "",
    "class Either:",
    "    def __init__(self, cb=None):",
    "        self.cb = cb or fallback",
    "",
    "    def go(self):",
    "        self.cb()  # site:or",
    "",
    "",
    "class Literal:",
    "    def __init__(self):",
    "        self.value = 1",
    "",
    "    def go(self):",
    "        self.value()  # site:literal",
    "",
    "",
    "class Declared:",
    "    def act(self):",
    "        return 5",
    "",
    "    def go(self):",
    "        self.act()  # site:method",
    "",
    "",
    "Either(custom)",
  ),
};

/** A store in a base read from a subclass's call, a store in a subclass read from a base's call, and two unrelated classes with the same attribute. */
const TREE: Record<string, string> = {
  "tree.py": lines(
    "def save():",
    "    return 1",
    "",
    "",
    "def load():",
    "    return 2",
    "",
    "",
    "def on_hook():",
    "    return 3",
    "",
    "",
    "class Base:",
    "    def __init__(self, cb):",
    "        self.cb = cb",
    "",
    "",
    "class Child(Base):",
    "    def fire(self):",
    "        self.cb()  # site:from_child",
    "",
    "",
    "class Plugin:",
    "    def run(self):",
    "        return self.hook()  # site:from_base",
    "",
    "",
    "class Custom(Plugin):",
    "    def __init__(self):",
    "        self.hook = on_hook",
    "",
    "",
    "class Left:",
    "    def __init__(self, fn):",
    "        self.fn = fn",
    "",
    "    def go(self):",
    "        self.fn()  # site:left",
    "",
    "",
    "class Right:",
    "    def __init__(self, fn):",
    "        self.fn = fn",
    "",
    "    def go(self):",
    "        self.fn()  # site:right",
    "",
    "",
    "Child(save)",
    "Left(save)",
    "Right(load)",
  ),
};

/** A class body store of a function, called through `self`. */
const BODY: Record<string, string> = {
  "body.py": lines(
    "def some_function(self):",
    "    return 1",
    "",
    "",
    "class Holder:",
    "    x = some_function",
    "",
    "    def go(self):",
    "        self.x()  # site:body",
  ),
};

/** The stored callable calls its own parameter: it gets what the attribute call passes, followed to that call's own def's callers. */
const CHAIN: Record<string, string> = {
  "chain.py": lines(
    "def save():",
    "    return 1",
    "",
    "",
    "def each(fn):",
    "    fn()  # site:each_fn",
    "",
    "",
    "class Loop:",
    "    def __init__(self, step):",
    "        self.step = step",
    "",
    "    def go(self, fn):",
    "        self.step(fn)  # site:go_step",
    "",
    "",
    "Loop(each).go(save)",
  ),
};

describe("may edges of a call of an attribute that holds a callable, Python, type-based resolution", () => {
  test("a stored parameter is followed to its def's callers, its default included", async () => {
    const { db, rows } = await typeBased(CLIENT);
    expect(at(rows, CLIENT, "client.py", "send")).toEqual(["default_handler (2)", "log_and_send (2)"]);
    expect(callAt(db, CLIENT, "client.py", "send")).toEqual([{ dst: null, call_state: "unresolved" }]);
    db.close();
  });

  test("a receiver typed by its annotation reads its class's stores; a receiver of no known type gives nothing", async () => {
    const { db, rows } = await typeBased(CLIENT);
    expect(at(rows, CLIENT, "client.py", "typed")).toEqual(["default_handler (2)", "log_and_send (2)"]);
    expect(at(rows, CLIENT, "client.py", "unknown")).toEqual([]);
    db.close();
  });

  test("a store of a def by name gives it, `a or b` gives both branches, a literal gives nothing", async () => {
    const { db, rows } = await typeBased(STORES);
    expect(at(rows, STORES, "stores.py", "by_name")).toEqual(["first (2)", "second (2)"]);
    expect(at(rows, STORES, "stores.py", "or")).toEqual(["custom (2)", "fallback (2)"]);
    expect(at(rows, STORES, "stores.py", "literal")).toEqual([]);
    db.close();
  });

  test("an attribute that is a declared method keeps its must edge and gets no may edge", async () => {
    const { db, rows } = await typeBased(STORES);
    expect(callAt(db, STORES, "stores.py", "method")).toEqual([{ dst: "Declared.act", call_state: "resolved" }]);
    expect(rows.filter((r) => r.line === lineOf(STORES, "stores.py", "method"))).toEqual([]);
    db.close();
  });

  test("a store in a base is read from a subclass's call, a store in a subclass from a base's call; unrelated classes are not mixed", async () => {
    const { db, rows } = await typeBased(TREE);
    expect(at(rows, TREE, "tree.py", "from_child")).toEqual(["save (1)"]);
    expect(at(rows, TREE, "tree.py", "from_base")).toEqual(["on_hook (1)"]);
    expect(at(rows, TREE, "tree.py", "left")).toEqual(["save (1)"]);
    expect(at(rows, TREE, "tree.py", "right")).toEqual(["load (1)"]);
    db.close();
  });

  test("a class body store of a function called through `self` gets a may edge only when no proof resolves the call", async () => {
    const { db, rows } = await typeBased(BODY);
    const call = callAt(db, BODY, "body.py", "body");
    const may = at(rows, BODY, "body.py", "body");
    if (call.some((c) => c.call_state === "resolved")) expect(may).toEqual([]);
    else expect(may).toEqual(["some_function (1)"]);
    db.close();
  });

  test("the stored callable's own call of its parameter gets what the attribute call passes, through callers by may edges", async () => {
    const { db, rows } = await typeBased(CHAIN);
    expect(at(rows, CHAIN, "chain.py", "go_step")).toEqual(["each (1)"]);
    expect(at(rows, CHAIN, "chain.py", "each_fn", "parameter")).toEqual(["save (1)"]);
    db.close();
  });
});
