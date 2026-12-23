// projectRootOf under the test flag (trustmybot/tmb#444): with TMB_TEST=1 a project's record is
// looked for only in the folder given, so a test inside a real project never reaches its record.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore, projectRootOf } from "../../../../src/engine/index.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let project: string;
let sub: string;
let testFlag: string | undefined;

beforeEach(() => {
  testFlag = process.env.TMB_TEST;
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-project-root-")));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  opened.store.close();
  sub = path.join(project, "a", "b");
  mkdirSync(sub, { recursive: true });
});

afterEach(() => {
  if (testFlag === undefined) delete process.env.TMB_TEST;
  else process.env.TMB_TEST = testFlag;
  rmSync(project, { recursive: true, force: true });
});

describe("projectRootOf under the test flag", () => {
  test("the test preload sets TMB_TEST to 1", () => {
    expect(testFlag).toBe("1");
  });

  test("a process the test starts inherits TMB_TEST", () => {
    const child = spawnSync(process.execPath, ["-e", "process.stdout.write(process.env.TMB_TEST ?? 'unset')"], { encoding: "utf8", timeout: 10_000 });
    expect(child.stdout).toBe("1");
  });

  test("with TMB_TEST=1, a subfolder of a project with a record does not find it", () => {
    process.env.TMB_TEST = "1";
    expect(projectRootOf(sub)).toBe(sub);
    expect(projectRootOf(path.join(project, "a"))).toBe(path.join(project, "a"));
  });

  test("with TMB_TEST=1, the answer is the folder itself: a record in it opens, and a folder without one opens none", () => {
    process.env.TMB_TEST = "1";
    const withRecord = projectRootOf(project);
    expect(withRecord).toBe(project);
    const opened = openProjectStore(withRecord, { create: false });
    expect(opened.ok).toBe(true);
    if (opened.ok) opened.store.close();

    const withoutRecord = projectRootOf(sub);
    expect(withoutRecord).toBe(sub);
    const missing = openProjectStore(withoutRecord, { create: false });
    expect(missing.ok ? null : missing.error.failure).toBe("missing");
  });

  test("with TMB_TEST unset, a subfolder climbs to the project that holds the record", () => {
    delete process.env.TMB_TEST;
    expect(projectRootOf(sub)).toBe(project);
  });

  test("only 1 counts: any other value climbs as without the flag", () => {
    process.env.TMB_TEST = "0";
    expect(projectRootOf(sub)).toBe(project);
  });
});
