// A test helper is written once: no two test files hold a top-level function with the same body
// (duplicate-helpers.ts, which says what it cannot see). A helper more than one file needs lives in
// its folder's *-fixtures.ts, or in tests/lib when several modules need it (tests/README.md).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../lib/paths.ts";
import { againstExceptions, duplicateHelpers, type Exception, MIN_TOKENS } from "./duplicate-helpers.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** Copies that stay, each with its reason. */
const EXCEPTIONS: Exception[] = [];

/** The sample projects the tests copy and run are not tmb's tests (bunfig.toml). */
const SAMPLES = ["tests/agent-run/fixtures/", "tests/chain/demo-app/"];

const testSources = () =>
  [...new Bun.Glob("tests/**/*.{ts,tsx}").scanSync({ cwd: REPO_ROOT })]
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => !SAMPLES.some((sample) => file.startsWith(sample)))
    .sort()
    .map((file) => ({ file, source: readFileSync(path.join(REPO_ROOT, file), "utf8") }));

describe("shared test helpers", () => {
  test("are written once", () => {
    const sources = testSources();
    expect(sources.length).toBeGreaterThan(500);
    // In a failure: move the body to one place both files import, and keep no more in each file than
    // a call shorter than the limit. A listed exception that is reported stale: take it off the list.
    expect(againstExceptions(duplicateHelpers(sources), EXCEPTIONS)).toEqual({ unlisted: [], stale: [] });
  });
});

describe("the lint of copied helpers", () => {
  /** A list of `count` numbers: 2 × count + 1 tokens. */
  const list = (count: number) => `[${Array.from({ length: count }, (_, i) => i).join(", ")}]`;
  const long = list((MIN_TOKENS - 1) / 2);
  const copiesOf = (...files: string[]) => duplicateHelpers(files.map((source, i) => ({ file: `${i}.ts`, source })));

  test("finds a new copy under another name, form, spacing and comments", () => {
    const made = `export function make() { return ${long}; }`;
    const again = `/** Says why. */\nfunction build(): number[] {\n  // here\n  return ${long.replaceAll(", ", ",\n    ")};\n}`;
    expect(copiesOf(made, again)).toEqual([["0.ts#make", "1.ts#build"]]);
    expect(copiesOf(`const a = () => ${long};`, `export const b = function () { return 1; };\nconst c = (x = 1) => /* c */ ${long};`)).toEqual([["0.ts#a", "1.ts#c"]]);
  });

  test("leaves a body under the limit, a near copy, one file's own repeat and a nested function", () => {
    const short = `const a = () => ${list((MIN_TOKENS - 3) / 2)};`;
    expect(copiesOf(short, short)).toEqual([]);
    expect(copiesOf(`const a = () => ${long};`, `const a = () => ${long.replace("0", "100")};`)).toEqual([]);
    expect(copiesOf(`const a = () => ${long};\nconst b = () => ${long};`)).toEqual([]);
    const nested = `describe("d", () => { const a = () => ${long}; });`;
    expect(copiesOf(nested, `const a = () => ${long};`)).toEqual([]);
  });

  test("passes a listed exception and fails one no longer needed, or that misses a copy", () => {
    const found = [["a.ts#f", "b.ts#f"]];
    const listed = { copies: ["b.ts#f", "a.ts#f"], reason: "kept" };
    expect(againstExceptions(found, [listed])).toEqual({ unlisted: [], stale: [] });
    expect(againstExceptions([], [listed])).toEqual({ unlisted: [], stale: [listed] });
    expect(againstExceptions([["a.ts#f", "b.ts#f", "c.ts#f"]], [listed])).toEqual({ unlisted: [["a.ts#f", "b.ts#f", "c.ts#f"]], stale: [listed] });
  });
});
