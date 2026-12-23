// What the close reads as a changed expectation in an existing test file, from its text alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  changedExpectations,
  EXPECTATION_CHARS_SHOWN,
  EXPECTATION_FILES_NAMED,
  EXPECTATION_FILES_QUOTED,
  FILE_BYTES_READ,
  LINE_CHARS_READ,
  EXPECTATIONS_SHOWN,
  expectationNotes,
  expectationsIn,
  isSnapshotFile,
} from "../../../../../src/engine/tools/handlers/test-expectations.ts";
import { TOOL_ANSWER_CAP } from "../../../../../src/engine/tools/index.ts";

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
      { before: 'if got != 90 {\nt.Errorf("got %d", got)\n}', after: 'if got != 95 {\nt.Errorf("got %d", got)\n}' },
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
    expect(notes).toHaveLength(2 + EXPECTATIONS_SHOWN + 1);
    expect(notes.splice(1, 1)).toEqual([`a.test.ts: 1 expect another answer, ${EXPECTATIONS_SHOWN + 2} gone, 0 changed otherwise.`]);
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

/** The counts line of one expectation changed into another. */
const counted = (file: string, before: string, after: string) => expectationNotes(of(file, `${before}\n`, `${after}\n`))[1]!.slice(file.length + 2);

describe("a check that stays and expects another answer", () => {
  const ANSWER = "1 expect another answer, 0 gone, 0 changed otherwise.";
  const OTHER = "0 expect another answer, 0 gone, 1 changed otherwise.";

  test.each([
    ["a.test.ts", "expect(f(1)).toBe(2);", "expect(f(1)).toBe(3);"],
    ["a.test.ts", 'expect(cart().total()).resolves.toEqual({ a: "x" });', 'expect(cart().total()).resolves.toEqual({ a: "y" });'],
    ["a.test.ts", "assert(f(1) === 2);", "assert(f(1) === 3);"],
    ["a.test.ts", "assert.equal(f(1), 2);", "assert.equal(f(1), 3);"],
    ["test_a.py", "assert f(1) == 2  # two", "assert f(1) == 3  # two"],
    ["test_a.py", "self.assertEqual(f(1), 2)", "self.assertEqual(f(1), 3)"],
    ["a_test.rs", "assert_eq!(f(1), 2);", "assert_eq!(f(1), 3);"],
    ["a_spec.rb", "expect(f(1)).to eq(2)", "expect(f(1)).to eq(3)"],
    ["a.bats", '[[ "$out" = "a" ]]', '[[ "$out" = "b" ]]'],
  ])("%s: %s", (file, before, after) => {
    expect(counted(file, before, after)).toBe(ANSWER);
  });

  test.each([
    ["a.test.ts", "expect(f(1)).toBe(2);", "expect(f(5)).toBe(2);"],
    ["a.test.ts", "expect(f(1)).toBe(2);", "expect(f(1)).toEqual(2);"],
    ["test_a.py", 'assert f(1) == 2, "old"', 'assert f(1) == 2, "new"'],
    ["test_a.py", "assert f(1) == 2  # old", "assert f(1) == 2  # new"],
    ["ATest.java", "assertEquals(2, f(1));", "assertEquals(2, f(5));"],
    ["a.test.ts", "expect(isValid(order));", "expect(isValid(other));"],
    ["out.golden", "total: 90", "total: 95"],
  ])("is not read into %s: %s", (file, before, after) => {
    expect(counted(file, before, after)).toBe(OTHER);
  });

  const many = Array.from({ length: EXPECTATIONS_SHOWN }, (_, n) => `expect(gone${n}).toBe(0);`);
  const base = lines("expect(input(1)).toBe(true);", ...many, "expect(price(1)).toBe(90);");
  const head = lines("expect(input(2)).toBe(true);", "expect(price(1)).toBe(95);");

  test("is quoted before the gone and the otherwise changed, past the cap too, its file first", () => {
    const reports = changedExpectations([
      { file: "b.test.ts", base: lines("expect(b).toBe(1);"), head: "", lostLines: true },
      { file: "a.test.ts", base, head, lostLines: true },
    ]);
    expect(reports.map((report) => report.file)).toEqual(["a.test.ts", "b.test.ts"]);
    const notes = expectationNotes(reports);
    expect(notes[1]).toBe(`a.test.ts: 1 expect another answer, ${EXPECTATIONS_SHOWN} gone, 1 changed otherwise.`);
    expect(notes[2]).toContain('is now "expect(price(1)).toBe(95);"');
    expect(notes[3]).toContain("is gone");
    expect(reports[0]!.changed!.at(-1)!.after).toBe("expect(input(2)).toBe(true);");
  });

  test("is paired with its own answer, not the most similar text", () => {
    const [report] = of("a.test.ts", lines("assert f(1) == 1"), lines("assert f(9) == 1", 'assert f(1) == "a much longer answer than before"'));
    expect(report!.changed![0]!.after).toBe('assert f(1) == "a much longer answer than before"');
  });
});

describe("a prose file among the tests", () => {
  const prose = lines("# Fixtures", "Run `expect(1)` here.", "assert the total");

  test("is not named", () => {
    for (const file of ["tests/README.md", "tests/notes.rst"]) expect(of(file, prose, "# Fixtures\n")).toEqual([]);
  });

  test("is named when it is plain text, which often holds expected output", () => {
    expect(of("tests/expected.txt", lines("assert the total", "total: 90"), lines("assert the total", "total: 95"))).toEqual([{ file: "tests/expected.txt", changed: null }]);
  });

  test("is still read when it is a snapshot", () => {
    expect(of("tests/__snapshots__/page.md", prose, "# Fixtures\n")).toHaveLength(1);
  });
});

describe("the common forms of an expectation", () => {
  const go = (...body: string[]) => lines("func TestPrice(t *testing.T) {", ...body, "}");
  test.each([
    ["a_spec.rb", "it { should eq 90 }"],
    ["a_spec.rb", "it { should_not eq(90) }"],
    ["a_spec.rb", "it { is_expected.to eq(90) }"],
    ["a_spec.rb", "it { is_expected.to eq 90 }"],
    ["ASpec.scala", "price should be (90)"],
    ["a_test.go", "s.Equal(90, got)"],
    ["a_test.go", "s.Require().Equal(90, got)"],
    ["a_test.go", 'if got != 90 {\nlog(got)\nt.Errorf("got %d", got)\n}'],
  ])("%s: %s", (file, text) => {
    // Another expectation of the file, so a form that is not read is missed rather than reported as unreadable.
    const other = file.endsWith("_test.go") ? "t.Fatal(1)\n" : "expect(a).to eq(1)\n";
    expect(of(file, `${other}${text}\n`, `${other}${text.replace("90", "95")}\n`)[0]!.changed).toHaveLength(1);
  });

  test("Go's setup before a condition is no expectation", () => {
    const base = go("\tif err := setup(1); err != nil {", "\t\tt.Fatal(err)", "\t}");
    expect(of("a_test.go", base, base.replace("setup(1)", "setup(2)"))).toEqual([]);
    expect(of("a_test.go", base, base.replace("err != nil", "err == nil"))[0]!.changed).toHaveLength(1);
  });

  test("an if is not read for the failure of a block inside it", () => {
    const base = go("\tif runtime.GOOS == host(1) {", "\t\tif got != 90 {", "\t\t\tt.Fatal(got)", "\t\t}", "\t}");
    expect(of("a_test.go", base, base.replace("host(1)", "host(2)"))).toEqual([]);
  });

  test.each([
    ["ATest.java", "assertEquals(90, price(1));"],
    ["a_test.cc", "EXPECT_EQ(90, Price(1));"],
    ["a_test.go", "assert.Equal(t, 90, Price(1))"],
    ["a_test.go", "s.Equal(90, got)"],
  ])("%s: an expected value written first is quoted first: %s", (file, check) => {
    const gone = Array.from({ length: EXPECTATIONS_SHOWN }, (_, n) => `assertTrue(gone${n});`);
    const notes = expectationNotes(of(file, lines(...gone, check), lines(check.replace("90", "95"))));
    expect(notes[1]).toContain("1 expect another answer");
    expect(notes[2]).toContain("95");
  });

  test("a literal first argument of another call is no expected value", () => {
    expect(counted("a_test.go", 't.Errorf("a %d", got)', 't.Errorf("b %d", got)')).toBe("0 expect another answer, 0 gone, 1 changed otherwise.");
  });
});

describe("a file tmb cannot read", () => {
  test.each([
    ["a multi-line expectation with no end", "expect(run({", "multi-line expectation"],
    ["a line over the size", `const a = "${"x".repeat(LINE_CHARS_READ)}";`, "more than tmb reads"],
    ["a file over the size", "const a = 1;\n".repeat(FILE_BYTES_READ / 10), "more than tmb reads"],
  ])("is named and said so: %s", (_, extra, why) => {
    const base = lines("expect(1).toBe(1);", extra);
    for (const [before, after] of [[base, "expect(1).toBe(1);\n"], ["expect(1).toBe(1);\n", base]] as const) {
      const reports = of("a.test.ts", before, after);
      expect(reports).toEqual([{ file: "a.test.ts", changed: null, why: expect.stringContaining(why) }]);
      expect(expectationNotes(reports)[1]).toContain(why);
    }
  });

  test("so is one the close did not read for its size", () => {
    const reports = changedExpectations([{ file: "a.test.ts", base: "", head: "", lostLines: true, oversize: true }]);
    expect(reports[0]!.why).toContain("more than tmb reads");
  });
});

// Far above the time the work takes, so a busy machine passes: the unbounded work took about 20 s for each.
const SLOW_MS = 5_000;

describe("the close's report is bounded", () => {
  const took = (work: () => unknown) => {
    const start = performance.now();
    work();
    return performance.now() - start;
  };

  test("in time for a snapshot with thousands of changed lines", () => {
    const snapshot = (mark: string) => Array.from({ length: 8_000 }, (_, n) => `line ${n} ${mark}`).join("\n");
    expect(took(() => expectationNotes(of("a.snap", snapshot("old"), snapshot("new"))))).toBeLessThan(SLOW_MS);
  });

  test("in time for a very long line", () => {
    const line = (value: number) => `expect(a).toBe(${value});${"a=/b/;".repeat(53_000)}`;
    expect(took(() => of("a.test.js", line(1), line(2)))).toBeLessThan(SLOW_MS);
  });

  test("in time for slashes on the longest line it reads, and for thousands of changes", () => {
    const code = (mark: string) => Array.from({ length: 3_000 }, (_, n) => `expect(a${n}${mark}).toBe(/b/);`).join("\n");
    expect(took(() => expectationNotes(of("a.test.js", code("x"), code("y"))))).toBeLessThan(SLOW_MS);
    const slashes = `expect(1).toBe(1); ${"x = /y/; ".repeat(1_000)}`;
    expect(took(() => of("a.test.js", slashes, ""))).toBeLessThan(SLOW_MS);
  });

  test("in the files it quotes and names", () => {
    const count = EXPECTATION_FILES_NAMED + 20;
    const files = Array.from({ length: count }, (_, i) => ({
      file: `tests/f${i}.test.ts`,
      base: Array.from({ length: 8 }, (_, n) => `expect(computeTheTotalPrice(order${i}, ${n})).toBe(${n});`).join("\n"),
      head: Array.from({ length: 8 }, (_, n) => `expect(computeTheTotalPrice(order${i}, ${n})).toBe(${n + 100});`).join("\n"),
      lostLines: true,
    }));
    const notes = expectationNotes(changedExpectations(files));
    expect(notes[0]).toContain(`tests/f${EXPECTATION_FILES_NAMED - 1}.test.ts and 20 more.`);
    expect(notes).toHaveLength(1 + EXPECTATION_FILES_QUOTED * (EXPECTATIONS_SHOWN + 2) + 1);
    expect(notes.at(-1)).toBe(`${count - EXPECTATION_FILES_QUOTED} more test files are not quoted; testsChanged lists them all.`);
    // The close's other notes and testsChanged keep their room in the answer.
    expect(JSON.stringify(notes).length).toBeLessThan(TOOL_ANSWER_CAP / 2);
  });
});
