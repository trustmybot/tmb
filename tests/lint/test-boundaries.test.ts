// The unit tests of a module import that module's source only (.dependency-cruiser.json, the
// unit-tests-of-<module> rules), as a pull request runs the unit tests of the modules it changes
// alone. The files that broke a rule when it came are listed in it as exceptions; this test fails
// on a listed file that no longer needs its exception, so each list only shrinks.
// dependency-cruiser sees imports only, so this test also reads each unit test for a path built
// into another module's source, to read, import or start it (unit-paths.ts, which says what it
// cannot see). Type-only imports stay allowed (tests/README.md).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { REPO_ROOT } from "../lib/paths.ts";
import { pathReaches } from "./unit-paths.ts";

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

describe("the unit tests' paths into src/", () => {
  const modules = rules.map((rule) => rule.name.slice(PREFIX.length));

  test("no unit test of a module builds a path into another module's source", () => {
    const files = [...new Bun.Glob(`tests/unit/{${modules.join(",")}}/**/*.{ts,tsx}`).scanSync({ cwd: REPO_ROOT })].map((file) => file.split(path.sep).join("/")).sort();
    for (const module of modules) expect(files.some((file) => file.startsWith(`tests/unit/${module}/`)), module).toBe(true);
    // In a failure: use what the module's own entry exports or a stand-in from tests/lib, or move
    // the case to tests/integration (tests/README.md).
    const found = files.flatMap((file) =>
      pathReaches(file, readFileSync(path.join(REPO_ROOT, file), "utf8"), file.split("/")[2]!).map((reach) => `${file}:${reach.line}: ${reach.path}`),
    );
    expect(found).toEqual([]);
  });

  const reaches = (source: string) => pathReaches("tests/unit/dashboard/sample.test.ts", source, "dashboard").map((reach) => `${reach.line} ${reach.path}`);

  test("a path that reads, imports or starts another module's source is found, with its line", () => {
    const up = `path.join(import.meta.dir, "..", "..", "..", "src"`;
    expect(reaches(`readFileSync(${up}, "engine", "session", "a.ts"), "utf8");`)).toEqual(["1 src/engine/session/a.ts"]);
    expect(reaches(`const WEB = ${up}, "dashboard", "web");\nawait import(path.join(WEB, "..", "..", "engine", "values.ts"));`)).toEqual(["2 src/engine/values.ts"]);
    expect(reaches(`const self = [process.execPath, path.join(REPO_ROOT, "src", "cli", "index.ts")];`)).toEqual(["1 src/cli/index.ts"]);
    expect(reaches(`spawnSync(process.execPath, [CLI_ENTRY, "hook"]);`)).toEqual(["1 src/cli/index.ts"]);
    expect(reaches(`readdirSync(path.join(SRC, "syncer", name));`)).toEqual(["1 src/syncer"]);
    expect(reaches(`new URL("../../../src/adapters/index.ts", import.meta.url);`)).toEqual(["1 src/adapters/index.ts"]);
    expect(reaches(`Bun.file(\`\${REPO_ROOT}/src/engine/index.ts\`);`)).toEqual(["1 src/engine/index.ts"]);
    expect(reaches(`spawnSync("bun", ["src/cli/index.ts"]);`)).toEqual(["1 src/cli/index.ts"]);
  });

  test("its own module's paths, type imports and paths in a test's data are not", () => {
    expect(reaches(`const WEB = path.join(REPO_ROOT, "src", "dashboard", "web");\nawait import(path.join(WEB, file));`)).toEqual([]);
    expect(reaches(`import type { Actor } from "../../../src/engine/index.ts";\nlet a: import("../../../src/engine/index.ts").Actor;`)).toEqual([]);
    expect(reaches(`const FOCUS = "src/engine/index.ts";\nexpect(command).toEqual(["/src/tmb/src/cli/index.ts"]);\nwrite(path.join(project, "src", "cli", "a.ts"));`)).toEqual([]);
  });
});
