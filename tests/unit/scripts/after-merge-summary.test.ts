import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { summary } from "../../../scripts/after-merge-summary.ts";

setDefaultTimeout(30_000);

let folder: string;
beforeAll(() => {
  folder = mkdtempSync(path.join(tmpdir(), "tmb-after-merge-summary-"));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function reportOf(xml: string): string {
  const file = path.join(folder, "report.xml");
  writeFileSync(file, xml);
  return file;
}

const NO_FAILURE_NAMED = "The run left no report of a failed test";

test("names each merged commit and each failed test, and no test that passed", () => {
  const report = reportOf(
    '<testsuites><testsuite name="tests/workflow/a.test.ts"><testcase name="keeps &lt;b&gt;"><failure/></testcase><testcase name="passes"/></testsuite></testsuites>',
  );
  const text = summary(["abc1234 Fix <the> gate (#12)", "def5678 Add a page (#13)"], report);
  expect(text).toContain("abc1234 Fix &lt;the&gt; gate (#12)\ndef5678 Add a page (#13)");
  expect(text).toContain("Failed tests (1):");
  expect(text).toContain("tests/workflow/a.test.ts &gt; keeps &lt;b&gt;");
  expect(text).not.toContain("passes");
});

test("points to the log when the report is missing, cut short or holds no failure", () => {
  const reports = [path.join(folder, "none.xml"), reportOf("<testsuites><testsuite")];
  for (const report of reports) expect(summary(["abc1234 Title"], report)).toContain(NO_FAILURE_NAMED);
  expect(summary(["abc1234 Title"], reportOf("<testsuites></testsuites>"))).toContain(NO_FAILURE_NAMED);
});
