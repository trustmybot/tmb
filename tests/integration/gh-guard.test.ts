// No test run may start the developer's real gh, which holds their login. The preload
// (tests/lib/isolate-state.ts) puts a refusing gh first on PATH and fails the run that called it.
//
// The proof runs a child `bun test` from this repo's root, so it loads the repo's bunfig preload.
// Its one test, written to a temp folder, calls gh and passes whatever gh answers. Should the child
// lack the preload, its call still finds this run's refusing gh, never the real one.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { REPO_ROOT } from "../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const fixture = (folder: string, standIn: boolean) => `
import { test } from "bun:test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fakeGh } from ${JSON.stringify(path.join(REPO_ROOT, "tests", "lib", "fake-gh.ts"))};

const folder = ${JSON.stringify(folder)};
test("calls gh and passes whatever it answers", () => {
  if (${standIn}) process.env.PATH = fakeGh(folder).bin + path.delimiter + process.env.PATH;
  spawnSync("gh", ["pr", "list", "--state", "open"], { cwd: folder, env: process.env });
});
`;

let scratch: string | undefined;
afterEach(() => {
  if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

function childRun(standIn: boolean) {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-gh-guard-")));
  const temp = path.join(scratch, "temp");
  mkdirSync(temp);
  const file = path.join(scratch, "calls-gh.test.ts");
  writeFileSync(file, fixture(scratch, standIn));
  const run = Bun.spawnSync([process.execPath, "test", file], { cwd: REPO_ROOT, env: { ...process.env, TMPDIR: temp } });
  const leftover = readdirSync(temp).filter((name) => name.startsWith("tmb-test-gh-"));
  return { folder: scratch, exitCode: run.exitCode, output: run.stderr.toString(), leftover };
}

// A spawned gh skips a .cmd stand-in on Windows, so no stand-in works there.
describe.skipIf(process.platform === "win32")("the gh guard", () => {
  test("a run whose test calls gh with no stand-in fails and names the call", () => {
    const run = childRun(false);
    expect(run.output).toContain("1 pass");
    expect(run.exitCode, run.output).not.toBe(0);
    expect(run.output).toContain("a test ran gh without a stand-in (see tests/README.md)");
    expect(run.output).toContain(`gh pr list --state open (in ${run.folder})`);
    expect(run.leftover).toEqual([]);
  });

  test("a run whose test has its own stand-in first on PATH passes", () => {
    const run = childRun(true);
    expect(run.exitCode, run.output).toBe(0);
    expect(readFileSync(path.join(run.folder, "gh.log"), "utf8")).toBe("pr list --state open\n");
    expect(run.leftover).toEqual([]);
  });
});
