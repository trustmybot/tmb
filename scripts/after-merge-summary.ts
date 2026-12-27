// Prints the job summary, in Markdown, of a failed run of .github/workflows/after-merge.yml: the
// commits the push brought to dev, and the tests that failed. When the clone lacks the commit before the
// push, as after a forced or a first push, it names the pushed commit alone.
//
//   bun scripts/after-merge-summary.ts <before> <sha> <JUnit report>
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { JunitParseError, parseJunit } from "../src/engine/gates/pr-tests.ts";

/** The failed tests of the report at `file`; none when it is missing or cut short, as after a run that was stopped. */
function failedTests(file: string): string[] {
  if (!existsSync(file)) return [];
  try {
    const { outcomes } = parseJunit(readFileSync(file, "utf8"));
    return Object.keys(outcomes).filter((name) => outcomes[name] === "failed");
  } catch (error) {
    if (error instanceof JunitParseError) return [];
    throw error;
  }
}

// Titles and test names are free text: in <pre> and escaped, none is read as Markdown or HTML.
const block = (lines: string[]): string => `<pre>\n${Bun.escapeHTML(lines.join("\n"))}\n</pre>`;

/** `commits` are the merged commits, each its short SHA and title. */
export function summary(commits: string[], report: string): string {
  const failed = failedTests(report);
  const tests = failed.length > 0 ? `Failed tests (${failed.length}):\n\n${block(failed)}` : "The run left no report of a failed test: the log of the step that failed says why.";
  return `## Tests after a merge failed\n\nMerged:\n\n${block(commits)}\n\n${tests}\n`;
}

if (import.meta.main) {
  const [before, sha, report] = process.argv.slice(2);
  if (!before || !sha || !report) {
    console.error("after-merge-summary: name the commit before the push, the pushed commit and the JUnit report");
    process.exit(1);
  }
  const known = spawnSync("git", ["cat-file", "-e", `${before}^{commit}`]).status === 0;
  const range = known ? [`${before}..${sha}`] : ["-1", sha];
  const log = spawnSync("git", ["log", "--format=%h %s", ...range], { encoding: "utf8" });
  if (log.status !== 0) {
    console.error(`after-merge-summary: git log ${range.join(" ")} failed: ${log.stderr?.trim() || log.error?.message}`);
    process.exit(1);
  }
  process.stdout.write(summary(log.stdout.trim().split("\n"), report));
}
