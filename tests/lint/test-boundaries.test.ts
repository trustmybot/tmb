// The unit tests of a module import that module's source only (.dependency-cruiser.json, the
// unit-tests-of-<module> rules), as a pull request runs the unit tests of the modules it changes
// alone. The files that broke a rule when it came are listed in it as exceptions; this test fails
// on a listed file that no longer needs its exception, so each list only shrinks.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { REPO_ROOT } from "../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PREFIX = "unit-tests-of-";

type Rule = { name: string; from: { path: string; pathNot?: string[] } };
const config = JSON.parse(readFileSync(path.join(REPO_ROOT, ".dependency-cruiser.json"), "utf8")) as { forbidden: Rule[]; options: object };
const rules = config.forbidden.filter((rule) => rule.name.startsWith(PREFIX));

/** The files that break each rule when no file is excepted, sorted, by rule name. */
function breaking(): Record<string, string[]> {
  const folder = mkdtempSync(path.join(tmpdir(), "tmb-boundaries-"));
  try {
    const file = path.join(folder, "config.json");
    const forbidden = rules.map((rule) => ({ ...rule, from: { path: rule.from.path } }));
    writeFileSync(file, JSON.stringify({ forbidden, options: config.options }));
    const run = spawnSync(path.join(REPO_ROOT, "node_modules/.bin/depcruise"), ["tests/unit", "--config", file, "--output-type", "json"], { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (run.stdout === "") throw new Error(`depcruise gave no report: ${run.stderr}`);
    const { violations } = (JSON.parse(run.stdout) as { summary: { violations: { from: string; rule: { name: string } }[] } }).summary;
    return Object.fromEntries(rules.map((rule) => [rule.name, [...new Set(violations.filter((found) => found.rule.name === rule.name).map((found) => found.from))].sort()]));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

describe("the unit tests' module boundaries", () => {
  test("every module of src/ has its rule", () => {
    const modules = readdirSync(path.join(REPO_ROOT, "src"), { withFileTypes: true }).filter((entry) => entry.isDirectory());
    expect(rules.map((rule) => rule.name).sort()).toEqual(modules.map((entry) => PREFIX + entry.name).sort());
  });

  test("each rule's exceptions are exactly the files that need one, sorted", () => {
    const listed = Object.fromEntries(rules.map((rule) => [rule.name, rule.from.pathNot ?? []]));
    // In a failure, a path marked + is listed but no longer needs its exception: take it off the
    // list. A path marked - breaks the rule: move the test, or take its setup from tests/lib.
    expect(listed).toEqual(breaking());
  });
});
