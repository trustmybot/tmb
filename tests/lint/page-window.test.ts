// A test file that registers happy-dom's window itself can leave React unable to draw in the test
// files after it, so it opens the window through tests/lib/page-window.ts, which says why.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../lib/paths.ts";

setDefaultTimeout(30_000);

const REGISTERS = /\bGlobalRegistrator\s*\.\s*register\s*\(/;
/** What bunfig.toml keeps from bun's own search for test files. */
const IGNORED = /(^|\/)node_modules\/|^tests\/(agent-run\/fixtures|chain\/demo-app)\//;

describe("happy-dom's window", () => {
  test("the rule finds a call that registers it", () => {
    const registrator = "GlobalRegistrator";
    expect(`${registrator}.register({ url: "http://127.0.0.1/" });`).toMatch(REGISTERS);
    expect(`await ${registrator}.unregister();`).not.toMatch(REGISTERS);
  });

  test("no test file registers it itself", () => {
    const files = [...new Bun.Glob("**/*.test.{ts,tsx}").scanSync({ cwd: REPO_ROOT })].filter((file) => !IGNORED.test(file)).sort();
    expect(files.length).toBeGreaterThan(0);
    const faults = files
      .filter((file) => REGISTERS.test(readFileSync(path.join(REPO_ROOT, file), "utf8")))
      .map((file) => `${file} registers happy-dom's window itself: use openPageWindow and closePageWindow of tests/lib/page-window.ts`);
    expect(faults).toEqual([]);
  });
});
