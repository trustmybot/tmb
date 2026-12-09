// Three kinds of call whose callee is no name, which type-based resolution answers from the
// compiler's own facts (README.md beside the TypeScript rules, "Where a call goes"):
// - `super(...)` is answered as a construction of the class's base: the symbol of the `extends`
//   expression, as `new Base(...)` is. It resolves to the node `new Base(...)` gets, is external
//   when the base is declared only outside the repo, and is unresolved when the base is no name the
//   compiler gives a symbol for, such as a mixin call;
// - a dynamic `import(...)` calls the language's module loader, no code of the repo: external. An
//   `import("m")` written in a type runs nothing and is no call;
// - any other callee that is no name, as `f()()` or `a[k]()`, is external when the call's resolved
//   signature is declared outside the repo, and unresolved when it is declared in the repo or has
//   no declaration.
// Each expectation is read off those rules, on a small made-up repo with a made-up installed package.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildLayer } from "../../../../../src/engine/graph/build.ts";
import { openGraphDb } from "../../../../../src/engine/graph/database/db.ts";
import { checkLayer, commitTexts, compilerProgram } from "../../../../benchmark/typescript_edges.ts";
import { installPinnedTools } from "../../../../lib/pinned-tools.ts";
import { git } from "../../../../lib/git.ts";
import { commitFiles, RECORD_IGNORE, writeFiles } from "../../../../lib/project.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const lines = (...l: string[]) => [...l, ""].join("\n");

// An installed package, which git does not hold: its declarations are outside the repo.
const INSTALLED = {
  "node_modules/shapes-kit/package.json": JSON.stringify({ name: "shapes-kit", version: "1.0.0", types: "index.d.ts" }),
  "node_modules/shapes-kit/index.d.ts": lines("export declare class Shape {", "  constructor(name: string);", "}", "export declare function scaler(by: number): (n: number) => number;"),
};

const FILES = {
  "src/base.ts": lines(
    "export class Base {",
    "  constructor(public id: number) {}",
    "}",
    "export namespace kinds {",
    "  export class Plain {}",
    "}",
    "export function mix<T extends new (...a: any[]) => object>(c: T): T {",
    "  return c;",
    "}",
  ),
  "src/classes.ts": lines(
    'import { Base, kinds, mix } from "./base";',
    'import { Shape } from "shapes-kit";',
    "export function make(): Base {",
    "  return new Base(1);",
    "}",
    "export class Child extends Base {",
    "  constructor() {",
    "    super(2);",
    "  }",
    "}",
    "export class Qualified extends kinds.Plain {",
    "  constructor() {",
    "    super();",
    "  }",
    "}",
    "export class Failure extends Error {",
    "  constructor(message: string) {",
    "    super(message);",
    "  }",
    "}",
    "export class Square extends Shape {",
    "  constructor() {",
    '    super("square");',
    "  }",
    "}",
    "export class Mixed extends mix(Base) {",
    "  constructor() {",
    "    super(3);",
    "  }",
    "}",
  ),
  "src/other.ts": lines("export const answer = 42;"),
  "src/loads.ts": lines(
    "export async function loads() {",
    '  return await import("./other");',
    "}",
    'export function typed(a: import("./other").Missing): import("./other").Missing {',
    "  return a;",
    "}",
  ),
  "src/unnamed.ts": lines(
    'import { scaler } from "shapes-kit";',
    "export function pick(): typeof Math.max {",
    "  return Math.max;",
    "}",
    "export function own(): (n: number) => number {",
    "  return (n) => n;",
    "}",
    "export function fromLibrary() {",
    "  return pick()(1, 2);",
    "}",
    "export function byIndex() {",
    '  return Math["max"](1, 2);',
    "}",
    "export function fromPackage() {",
    "  return scaler(2)(3);",
    "}",
    "export function fromRepo() {",
    "  return own()(4);",
    "}",
    "export function untyped(x: any) {",
    "  return x.y()();",
    "}",
  ),
};

type Row = { src: string; name: string; pos: number; dst: string | null; state: string | null };

function rows(db: Database, layer: string): Row[] {
  return db
    .query(
      `SELECT s.path || ':' || s.qualified_name AS src, e.dst_name AS name, e.pos, d.path || ':' || d.qualified_name AS dst, e.call_state AS state
         FROM edges e JOIN symbols s ON s.id = e.src_id LEFT JOIN symbols d ON d.id = e.dst_id
        WHERE e.layer = ? AND e.kind IN ('calls', 'instantiates')`,
    )
    .all(layer) as Row[];
}

/** The one call of `name` that `src` makes: its state, and every node it resolves to, sorted. */
function callOf(all: Row[], src: string, name: string): { state: string | null; links: string[] } {
  const mine = all.filter((r) => r.src === src && r.name === name);
  const positions = new Set(mine.map((r) => r.pos));
  if (positions.size !== 1) throw new Error(`${positions.size} calls of ${name} in ${src}: ${JSON.stringify(all.filter((r) => r.src === src))}`);
  const states = mine.filter((r) => r.state !== null);
  if (states.length !== 1) throw new Error(`the call of ${name} in ${src} has ${states.length} states`);
  return { state: states[0]!.state, links: mine.flatMap((r) => (r.dst === null ? [] : [r.dst])).sort() };
}

let project: string;
let sha: string;
let db: Database;
let all: Row[];

beforeAll(async () => {
  // Type-based resolution loads the TypeScript compiler from tmb's tools folder; the setup installs tmb's pinned copy.
  await installPinnedTools();
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-settled-calls-")));
  git(project, "init", "-q", "-b", "main");
  writeFiles(project, INSTALLED);
  sha = commitFiles(project, { ".gitignore": `${RECORD_IGNORE}node_modules/\n`, ...FILES });
  db = openGraphDb(project, null);
  await buildLayer(db, project, sha, "g", { force: true, strategy: "type-based" });
  all = rows(db, "g");
});

afterAll(() => {
  db.close();
  rmSync(project, { recursive: true, force: true });
});

const constructorOf = (cls: string) => `src/classes.ts:${cls}.constructor`;

describe("type-based resolution: super(...) is a construction of the class's base", () => {
  test("a base class of the repo: super resolves to the node a new of the base gets", () => {
    const made = callOf(all, "src/classes.ts:make", "Base");
    expect(made).toEqual({ state: "resolved", links: ["src/base.ts:Base"] });
    expect(callOf(all, constructorOf("Child"), "super")).toEqual(made);
  });

  test("a base written as a member of a namespace resolves to that class", () => {
    expect(callOf(all, constructorOf("Qualified"), "super")).toEqual({ state: "resolved", links: ["src/base.ts:Plain"] });
  });

  test("a base declared only outside the repo, by the compiler's library or an installed package, is external", () => {
    expect(callOf(all, constructorOf("Failure"), "super")).toEqual({ state: "external", links: [] });
    expect(callOf(all, constructorOf("Square"), "super")).toEqual({ state: "external", links: [] });
  });

  test("a base that is a mixin call, no name, leaves super unresolved", () => {
    expect(callOf(all, constructorOf("Mixed"), "super")).toEqual({ state: "unresolved", links: [] });
  });
});

describe("type-based resolution: a dynamic import calls the module loader", () => {
  test("import(...) in an expression is a call in state external, even of a file of the repo", () => {
    expect(callOf(all, "src/loads.ts:loads", "import")).toEqual({ state: "external", links: [] });
  });

  test('import("m") in a type is no call', () => {
    expect(all.filter((r) => r.src === "src/loads.ts:typed")).toEqual([]);
  });
});

describe("type-based resolution: a callee that is no name is answered by the call's resolved signature", () => {
  test("a signature declared in the compiler's library is external, for f()() and a[k]() alike", () => {
    expect(callOf(all, "src/unnamed.ts:fromLibrary", "pick()")).toEqual({ state: "external", links: [] });
    expect(callOf(all, "src/unnamed.ts:byIndex", 'Math["max"]')).toEqual({ state: "external", links: [] });
  });

  test("a signature declared in an installed package is external", () => {
    expect(callOf(all, "src/unnamed.ts:fromPackage", "scaler(2)")).toEqual({ state: "external", links: [] });
  });

  test("a signature declared in the repo, or none, leaves the call unresolved", () => {
    expect(callOf(all, "src/unnamed.ts:fromRepo", "own()")).toEqual({ state: "unresolved", links: [] });
    expect(callOf(all, "src/unnamed.ts:untyped", "x.y()")).toEqual({ state: "unresolved", links: [] });
  });

  test("the named calls the callee is built from keep their own answers", () => {
    expect(callOf(all, "src/unnamed.ts:fromLibrary", "pick")).toEqual({ state: "resolved", links: ["src/unnamed.ts:pick"] });
    expect(callOf(all, "src/unnamed.ts:fromPackage", "scaler")).toEqual({ state: "external", links: [] });
  });
});

describe("type-based resolution: the three answers agree with the compiler", () => {
  test("the judge finds no edge wrong, and every call is counted once", () => {
    const texts = commitTexts(project, sha);
    const { edges, calls } = checkLayer(db, compilerProgram(project, sha, texts), texts, "g");
    expect(edges.wrong).toEqual([]);
    // The judge looks a call up by the name written at its position; `super` is a keyword, no
    // name, so the two edges of super calls into the repo have no ground truth there.
    expect(edges.notJudged.noGroundTruth).toBe(2);
    expect(edges.right + edges.notJudged.noGroundTruth).toBe(edges.edges);
    expect(calls.differ).toEqual([]);
    expect(calls.externalWrong).toEqual([]);
    expect(calls.classified).toBe(calls.compiler);
  });
});
