// No test writes the newest schema version as a number: a test that means "the newest version"
// reads SCHEMA_VERSION, so a new schema step fails only the tests about that step. A step's own
// older number stays. The one place the number is written outside src/ is TRAJECTORY.md, which
// record-schema.test.ts holds to the code.
//
// It reads each line for the forms below. It cannot see a number given a name first
// (`const newest = …`), one split from its form over two lines, or one in any other form.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SCHEMA_VERSION } from "../../src/engine/record/schema.ts";
import { REPO_ROOT } from "../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** Where a line writes `version` as a record's schema version. */
function formsOf(version: number): RegExp[] {
  const n = `${version}(?![\\w.])`;
  return [
    // PRAGMA user_version = n, { user_version: n }, SCHEMA_VERSION === n, a writer's { shape: n }
    `(?<![A-Z_])(user_version|SCHEMA_VERSION|shape)["']?\\s*([:=]|[=!]==?)\\s*${n}`,
    // expect(SCHEMA_VERSION).toBe(n), expect(row.user_version).toEqual(n)
    `(?<![A-Z_])(user_version|SCHEMA_VERSION)\\)*\\.(not\\.)?(toBe|toEqual)\\(${n}`,
    // every step there is
    `SCHEMA_STEPS\\.slice\\(0,\\s*${n}`,
    // a refusal's words
    `(schema|up to) version ${n}`,
  ].map((source) => new RegExp(source));
}

/** `line: text` for each line of `source` that writes `version` as the schema version. */
function written(source: string, version: number): string[] {
  const forms = formsOf(version);
  return source.split("\n").flatMap((line, i) => (forms.some((form) => form.test(line)) ? [`${i + 1}: ${line.trim()}`] : []));
}

describe("the newest schema version in the tests", () => {
  test("no test writes it as a number", () => {
    const files = [...new Bun.Glob("tests/**/*.{ts,tsx}").scanSync({ cwd: REPO_ROOT })].filter((file) => !file.includes("node_modules")).sort();
    expect(files.length).toBeGreaterThan(0);
    // In a failure: read SCHEMA_VERSION from the engine in place of the number.
    expect(files.flatMap((file) => written(readFileSync(path.join(REPO_ROOT, file), "utf8"), SCHEMA_VERSION).map((found) => `${file}:${found}`))).toEqual([]);
  });

  const n = SCHEMA_VERSION;

  test("each way of writing the current number is found, with its line", () => {
    const lines = [
      `expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: ${n} });`,
      `db.run("PRAGMA user_version = ${n}");`,
      `expect(SCHEMA_VERSION).toBe(${n});`,
      `expect(row.user_version).toEqual(${n});`,
      `for (const step of SCHEMA_STEPS.slice(0, ${n})) runStep(db, step);`,
      `expect(error.message).toContain("reads up to version ${n}");`,
    ];
    for (const line of lines) expect(written(`\n${line}`, n), line).toEqual([`2: ${line}`]);
  });

  test("a step's older number, a longer number and the code graph's own version are not", () => {
    const source = [
      `db.run("PRAGMA user_version = ${n - 1}");`,
      `for (const step of SCHEMA_STEPS.slice(0, ${n - 1})) runStep(db, step);`,
      `db.run("PRAGMA user_version = ${n}9");`,
      `expect(GRAPH_SCHEMA_VERSION).toBe(${n});`,
      `expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });`,
    ].join("\n");
    expect(written(source, n)).toEqual([]);
  });
});
