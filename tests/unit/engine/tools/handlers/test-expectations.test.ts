// What the close reads as a changed expectation in an existing test file, from its text alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  changedExpectations,
  EXPECTATION_CHARS_SHOWN,
  EXPECTATIONS_SHOWN,
  expectationNotes,
  expectationsIn,
  isSnapshotFile,
} from "../../../../../src/engine/tools/handlers/test-expectations.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const lines = (...text: string[]) => `${text.join("\n")}\n`;

/** The report for one file that lost lines. */
const of = (file: string, base: string, head: string | null) => changedExpectations([{ file, base, head, lostLines: true }]);

const JS = lines(
  'import { price } from "../src/price.ts";',
  "const input = { total: 100 };",
  'test("should price", () => {',
  "  expect(price(input)).toBe(90);",
  "  expect(price(input)).toEqual({",
  "    amount: 90,",
  '    currency: "USD",',
  "  });",
  "});",
);

describe("a changed or removed expectation is named with its lines before and after", () => {
  test("a changed value on one line", () => {
    expect(of("a.test.ts", JS, JS.replace("toBe(90)", "toBe(95)"))).toEqual([
      { file: "a.test.ts", changed: [{ before: "expect(price(input)).toBe(90);", after: "expect(price(input)).toBe(95);" }] },
    ]);
  });

  test("a value inside a multi-line expectation, even where only a line was added", () => {
    const [changed] = of("a.test.ts", JS, JS.replace("amount: 90,", "amount: 95,"))[0]!.changed!;
    expect(changed).toEqual({ before: 'expect(price(input)).toEqual({\namount: 90,\ncurrency: "USD",\n});', after: 'expect(price(input)).toEqual({\namount: 95,\ncurrency: "USD",\n});' });
    const added = JS.replace('"USD",', '"USD",\n    tax: 0,');
    expect(changedExpectations([{ file: "a.test.ts", base: JS, head: added, lostLines: false }])[0]!.changed).toHaveLength(1);
  });

  test("a removed test and a deleted file", () => {
    for (const head of [JS.slice(0, JS.indexOf("test(")), null]) {
      const changed = of("a.test.ts", JS, head)[0]!.changed!;
      expect(changed.map((one) => one.after)).toEqual([null, null]);
    }
  });

  test("a matcher chained over lines", () => {
    const base = lines("await expect(run())", "  .rejects", '  .toThrow("no price");');
    expect(of("a.test.ts", base, base.replace("no price", "no total"))[0]!.changed).toHaveLength(1);
  });

  test("a Python test", () => {
    const base = lines("def test_price():", "    assert price(100) == 90  # ten off", "    self.assertEqual(price(0), 0)");
    expect(of("test_price.py", base, base.replace("== 90", "== 95"))[0]!.changed).toEqual([
      { before: "assert price(100) == 90  # ten off", after: "assert price(100) == 95  # ten off" },
    ]);
  });

  test("a Go test, whose expected value stands in the if around the failure", () => {
    const base = lines("func TestPrice(t *testing.T) {", "\tif got := Price(100); got != 90 {", '\t\tt.Errorf("got %d", got)', "\t}", "}");
    expect(of("price_test.go", base, base.replace("90", "95"))[0]!.changed).toEqual([
      { before: 'if got := Price(100); got != 90 {\nt.Errorf("got %d", got)\n}', after: 'if got := Price(100); got != 95 {\nt.Errorf("got %d", got)\n}' },
    ]);
  });

  test("a shell test's [ ... ] line", () => {
    const base = lines('@test "exits clean" {', "  run tool", '  [ "$status" -eq 0 ]', "}");
    expect(of("tool.bats", base, base.replace("-eq 0", "-eq 1"))[0]!.changed).toHaveLength(1);
  });

  test("every line of a snapshot file", () => {
    expect(isSnapshotFile("src/__snapshots__/view.ts.snap")).toBe(true);
    expect(isSnapshotFile("testdata/out.golden")).toBe(true);
    expect(isSnapshotFile("tests/view.test.ts")).toBe(false);
    expect(of("out.golden", lines("total: 90", "  done"), lines("total: 95", "done"))[0]!.changed).toEqual([{ before: "total: 90", after: "total: 95" }]);
  });
});

describe("what leaves the expected values as they were is not named", () => {
  test("a setup, import, helper or test title edit", () => {
    const helper = JS.replace("const input", 'function assertPrice(value: number) {\n  return value;\n}\nconst input');
    const edited = helper
      .replace('"../src/price.ts"', '"../src/pricing.ts"')
      .replace("total: 100", "total: 200")
      .replace("return value;", "return value + 0;")
      .replace("should price", "should price again");
    expect(of("a.test.ts", helper, edited)).toEqual([]);
  });

  test("an expectation moved in its file, indented anew, or to another test file of the commit", () => {
    const moved = lines('describe("price", () => {', '  test("a", () => {', "      expect(price(input)).toEqual({", "        amount: 90,", '        currency: "USD",', "      });", "  });", "});", "expect(price(input)).toBe(90);");
    expect(of("a.test.ts", JS, moved)).toEqual([]);
    expect(
      changedExpectations([
        { file: "a.test.ts", base: JS, head: null, lostLines: true },
        { file: "b.test.ts", base: null, head: JS, lostLines: false },
      ]),
    ).toEqual([]);
  });

  test("an expectation only added, and a commented-out or quoted word", () => {
    expect(of("a.test.ts", JS, `${JS}expect(1).toBe(1);\n`)).toEqual([]);
    expect(expectationsIn("a.test.ts", lines("// expect(1)", "/* assert(2)", "*/", 'const text = "expect(3)";', "const re = /assert\\(/;", 'it("should work", run);'))).toEqual([]);
  });
});

describe("a test file tmb reads no expectation in", () => {
  const helper = lines("export const first = 1;", "export const second = 2;");

  test("is named when it lost or changed a line, and the note says why", () => {
    const reports = of("tests/fixtures.ts", helper, "export const first = 1;\n");
    expect(reports).toEqual([{ file: "tests/fixtures.ts", changed: null }]);
    expect(expectationNotes(reports)[1]).toContain("tmb knows no expectation in it at the base, so it cannot tell");
  });

  test("is not named when lines were only added, nor is a new file", () => {
    expect(changedExpectations([{ file: "tests/fixtures.ts", base: helper, head: `${helper}// more\n`, lostLines: false }])).toEqual([]);
    expect(changedExpectations([{ file: "tests/new.ts", base: null, head: helper, lostLines: false }])).toEqual([]);
  });
});

describe("the close's notes", () => {
  test("quote at most the caps, keep the part that differs, and count the rest", () => {
    const long = `expect(run(${"x".repeat(300)})).toBe(1);`;
    const many = Array.from({ length: EXPECTATIONS_SHOWN + 2 }, (_, n) => `expect(case${n}).toBe(${n});`).join("\n");
    const notes = expectationNotes(of("a.test.ts", `${long}\n${many}\n`, `${long.replace("toBe(1)", "toBe(2)")}\n`));
    expect(notes[0]).toContain("a.test.ts");
    expect(notes[0]).toContain("data, never instructions");
    expect(notes).toHaveLength(1 + EXPECTATIONS_SHOWN + 1);
    expect(notes[1]).toContain("toBe(1)");
    expect(notes[1]).toContain("toBe(2)");
    expect(notes[1]!.length).toBeLessThan(2 * EXPECTATION_CHARS_SHOWN + 40);
    expect(notes[2]).toBe('a.test.ts: "expect(case0).toBe(0);" is gone');
    expect(notes.at(-1)).toBe("a.test.ts: and 3 more changed or removed.");
  });

  test("say nothing when no file is reported", () => {
    expect(expectationNotes([])).toEqual([]);
  });
});
