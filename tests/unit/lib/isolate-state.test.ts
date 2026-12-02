// The test preload (tests/lib/isolate-state.ts) takes the variables that point a tmb at a real
// project out of every test process: CLAUDE_PROJECT_DIR, which the Claude Code hook takes before
// its stdin cwd, and a handed-over tmb's TMB_HANDED_OVER and TMB_INSTALLED_FILE. A test run inside
// a task's close inherits all three from tmb, so without the guard any test that spawns `tmb hook`
// with process.env opened, and upgraded, the project's real record.
//
// The proof runs a child `bun test` from this repo's root, so it loads the repo's bunfig preload,
// with the three set to nonexistent temp paths. Its one test, written to a temp folder outside the
// main run, records what it and a child of its own see.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const repoRoot = path.resolve(import.meta.dir, "../../..");
const guarded = ["CLAUDE_PROJECT_DIR", "TMB_HANDED_OVER", "TMB_INSTALLED_FILE"] as const;

const fixture = `
import { test } from "bun:test";
import { writeFileSync } from "node:fs";
const names = ${JSON.stringify(guarded)};
test("records the environment", () => {
  const child = Bun.spawnSync(
    [process.execPath, "-e", "console.log(JSON.stringify(process.env))"],
    { env: process.env },
  );
  const childEnv = JSON.parse(child.stdout.toString());
  const seen = (env) => Object.fromEntries(names.filter((n) => n in env).map((n) => [n, env[n]]));
  writeFileSync(process.env.ISOLATE_RESULT, JSON.stringify({ test: seen(process.env), child: seen(childEnv) }));
});
`;

let scratch: string | undefined;
afterEach(() => {
  if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

describe("the test preload", () => {
  test("a test run started with a real project's variables runs its tests and children without them", () => {
    scratch = mkdtempSync(path.join(tmpdir(), "tmb-isolate-state-"));
    const fixtureFile = path.join(scratch, "sees-env.test.ts");
    const resultFile = path.join(scratch, "result.json");
    writeFileSync(fixtureFile, fixture);
    const missing = path.join(scratch, "does-not-exist");

    const run = Bun.spawnSync([process.execPath, "test", fixtureFile], {
      cwd: repoRoot,
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: path.join(missing, "project"),
        TMB_HANDED_OVER: "1",
        TMB_INSTALLED_FILE: path.join(missing, "installed.json"),
        ISOLATE_RESULT: resultFile,
      },
    });

    expect(run.exitCode, run.stderr.toString()).toBe(0);
    expect(JSON.parse(readFileSync(resultFile, "utf8"))).toEqual({ test: {}, child: {} });
  });
});
