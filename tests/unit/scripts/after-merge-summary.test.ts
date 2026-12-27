import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { summary } from "../../../scripts/after-merge-summary.ts";
import { git } from "../../lib/git.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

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

test("names the test file that was still running when SIGINT ended the run, and none that had finished", () => {
  // As bun 1.4.5 leaves it: the stuck file keeps its finished tests and gains a failing "(worker crashed)" one.
  const report = reportOf(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3" assertions="0" failures="1" skipped="0" time="5.015025">
  <testsuite name="tests/workflow/ok.test.ts" file="tests/workflow/ok.test.ts" tests="1" assertions="0" failures="0" skipped="0" time="0.00098" hostname="runner">
    <testcase name="fine" classname="" time="0.000013" file="tests/workflow/ok.test.ts" line="1" assertions="0" />
  </testsuite>
  <testsuite name="tests/workflow/stuck.test.ts" file="tests/workflow/stuck.test.ts" tests="2" assertions="0" failures="1" skipped="0" time="4.991" hostname="runner">
    <testcase name="first" classname="" time="0.000011" file="tests/workflow/stuck.test.ts" line="1" assertions="0" />
    <testcase name="(worker crashed)" classname="" time="0" file="tests/workflow/stuck.test.ts" assertions="0">
      <failure type="Error" message="worker process crashed before reporting results" />
    </testcase>
  </testsuite>
</testsuites>
`);
  const text = summary(["abc1234 Title"], report);
  expect(text).toContain("Failed tests (1):");
  expect(text).toContain("tests/workflow/stuck.test.ts &gt; (worker crashed)");
  expect(text).not.toContain("ok.test.ts");
});

test("names the pushed commit alone when the commit before the push is not in the clone", () => {
  const repo = mkdtempSync(path.join(folder, "repo-"));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "Older");
  git(repo, "commit", "-q", "--allow-empty", "-m", "Pushed");
  const sha = git(repo, "rev-parse", "HEAD");
  const pushed = git(repo, "log", "-1", "--format=%h %s");
  // A first push gives all zeros; a forced push, a commit that the clone lacks.
  for (const before of ["0".repeat(40), "1234567890".repeat(4)]) {
    const run = spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts", "after-merge-summary.ts"), before, sha, "none.xml"], { cwd: repo, encoding: "utf8" });
    expect(run).toMatchObject({ status: 0, stderr: "" });
    expect(run.stdout).toContain(`<pre>\n${pushed}\n</pre>`);
  }
});
