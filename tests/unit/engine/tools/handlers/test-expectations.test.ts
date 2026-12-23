// What the close reads as a changed expectation in an existing test file, from its text alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  changedExpectations,
  COMMIT_BYTES_READ,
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

const textOf = (text: string | null) => (text === null ? null : { bytes: Buffer.byteLength(text), read: () => text });

/** A file the commit changed, from its two texts. */
const change = (file: string, base: string | null, head: string | null, lostLines = true) => ({ file, base: textOf(base), head: textOf(head), lostLines });

/** The report for one file that lost lines. */
const of = (file: string, base: string, head: string | null) => changedExpectations([change(file, base, head)]);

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
    expect(changedExpectations([change("a.test.ts", JS, added, false)])[0]!.changed).toHaveLength(1);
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
        change("a.test.ts", JS, null),
        change("b.test.ts", null, JS, false),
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
    expect(changedExpectations([change("tests/fixtures.ts", helper, `${helper}// more\n`, false)])).toEqual([]);
    expect(changedExpectations([change("tests/new.ts", null, helper, false)])).toEqual([]);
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
      change("b.test.ts", lines("expect(b).toBe(1);"), ""),
      change("a.test.ts", base, head),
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

  test.each([
    'if diff := cmp.Diff("want 90", got); diff != "" {',
    "if want := 90; got != want {",
    "if want, err := 90, run(); got != want {",
  ])("Go's value set before another condition is part of the expectation: %s", (condition) => {
    const base = go(`\t${condition}`, "\t\tt.Fatal(got)", "\t}");
    expect(of("a_test.go", base, base.replace("90", "95"))[0]!.changed).toHaveLength(1);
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

  test("one over the size is never read", () => {
    const huge = {
      bytes: FILE_BYTES_READ + 1,
      read: (): string => {
        throw new Error("read");
      },
    };
    const reports = changedExpectations([{ file: "a.test.ts", base: huge, head: huge, lostLines: true }]);
    expect(reports[0]!.why).toContain(`over ${FILE_BYTES_READ} bytes`);
  });

  test("the files past the commit's budget are, taken in the order of their names", () => {
    const filler = `${"const filler = 1;\n".repeat(FILE_BYTES_READ / 40)}`;
    const size = Buffer.byteLength(filler);
    const count = Math.ceil(COMMIT_BYTES_READ / (2 * size)) + 2;
    const files = Array.from({ length: count }, (_, i) => change(`t${100 + i}.test.ts`, `expect(a).toBe(1);\n${filler}`, `expect(a).toBe(2);\n${filler}`));
    const reports = changedExpectations(files);
    const past = reports.filter((report) => report.why?.includes(`over ${COMMIT_BYTES_READ} bytes`));
    expect(past.length).toBeGreaterThanOrEqual(2);
    expect(past.at(-1)!.file).toBe(`t${99 + count}.test.ts`);
    expect(reports.find((report) => report.file === "t100.test.ts")!.changed).toHaveLength(1);
    expect(changedExpectations([...files].reverse())).toEqual(reports);
  });
});

// Far above the second or so the work takes, so a busy machine passes: unbounded it took over 10 s.
const SLOW_MS = 8_000;

describe("the close's report is bounded", () => {
  const took = (work: () => unknown) => {
    const start = performance.now();
    work();
    return performance.now() - start;
  };
  /** Both texts of a file whose one expectation changes, the report and its notes, in ms. */
  const timed = (file: string, text: (value: number) => string) => took(() => expectationNotes(of(file, text(1), text(2))));
  /** As many of \`line\` as the file limit holds. */
  const filled = (line: (n: number) => string) => {
    const all: string[] = [];
    for (let n = 0, bytes = 0; (bytes += line(n).length + 1) < FILE_BYTES_READ - 100; n++) all.push(line(n));
    return all.join("\n");
  };
  const longest = (unit: string) => unit.repeat(Math.floor((LINE_CHARS_READ - 100) / unit.length));

  test.each([
    ["a Java text block", "ATest.java", '"""'],
    ["a JavaScript template", "a.test.js", "`"],
  ])("in time for %s as the first argument", (_, file, quote) => {
    const block = filled(() => "x".repeat(100)).slice(0, FILE_BYTES_READ - 200);
    expect(timed(file, (value) => `assertEquals(${quote}\n${block}\n${quote}.strip(), render(${value}));`)).toBeLessThan(SLOW_MS);
  });

  test.each(["(/[", "assert.assert.", "is_expected.", ").a", " #", '\\"', "XCTAssert", "same ", "= "])("in time for lines of %s just under the line limit", (unit) => {
    const text = filled(() => longest(unit));
    expect(timed("a.test.js", (value) => `expect(a).toBe(${value});\n${text}`)).toBeLessThan(SLOW_MS);
  });

  test("in time for one long statement of chains and comments", () => {
    for (const unit of ["is_expected.", " #", ")\n.a", "eq "]) {
      const body = filled(() => longest(unit));
      expect(timed("a.test.js", (value) => `expect(a == \`\n${body}\n\`).toBe(${value});`)).toBeLessThan(SLOW_MS);
      expect(timed("a.test.js", (value) => `assert(${value},\n${body}\n)`)).toBeLessThan(SLOW_MS);
    }
  });

  test("in time for a file of ordinary expect lines, all changed, and a commit of many", () => {
    const text = (value: number) => filled((n) => `expect(price(order${n})).toBe(${value});`);
    expect(timed("a.test.ts", text)).toBeLessThan(SLOW_MS);
    const files = Array.from({ length: 20 }, (_, i) => change(`t${i}.test.ts`, text(1), text(2)));
    expect(took(() => expectationNotes(changedExpectations(files)))).toBeLessThan(SLOW_MS);
  });

  test("in time for a snapshot with every line changed", () => {
    const snapshot = (mark: number) => filled((n) => `line ${n} ${mark}`);
    expect(timed("a.snap", snapshot)).toBeLessThan(SLOW_MS);
  });

  test("in the files it quotes and names", () => {
    const count = EXPECTATION_FILES_NAMED + 20;
    const checks = (i: number, plus: number) => Array.from({ length: 8 }, (_, n) => `expect(computeTheTotalPrice(order${i}, ${n})).toBe(${n + plus});`).join("\n");
    // Numbered to one width, so the order of their names is the order of their numbers.
    const files = Array.from({ length: count }, (_, i) => change(`tests/f${100 + i}.test.ts`, checks(i, 0), checks(i, 100)));
    const notes = expectationNotes(changedExpectations(files));
    expect(notes[0]).toContain(`tests/f${99 + EXPECTATION_FILES_NAMED}.test.ts and 20 more.`);
    expect(notes).toHaveLength(1 + EXPECTATION_FILES_QUOTED * (EXPECTATIONS_SHOWN + 2) + 1);
    expect(notes.at(-1)).toBe(`${count - EXPECTATION_FILES_QUOTED} more test files are not quoted; testsChanged lists them all.`);
    // The close's other notes and testsChanged keep their room in the answer.
    expect(JSON.stringify(notes).length).toBeLessThan(TOOL_ANSWER_CAP / 2);
  });
});
