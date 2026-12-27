// The problems tmb init leaves for the planner, and the session start's text on them and on what its host still needs.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { INIT_LOG_SHOWN, leftoversTexts, readInitProblems, writeInitProblems } from "../../../../src/adapters/common/index.ts";

setDefaultTimeout(30_000);

let project: string;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-init-problems-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

const file = () => path.join(project, ".tmb", "init-problems.json");
const problems = (count: number) => Array.from({ length: count }, (_, at) => ({ problem: `problem ${at + 1}.`, fix: `fix ${at + 1}.` }));

describe("the problems of the last init", () => {
  test("are kept until an init with none deletes the file", () => {
    writeInitProblems(project, problems(2));
    expect(readInitProblems(project)).toEqual(problems(2));
    writeInitProblems(project, []);
    expect(existsSync(file())).toBe(false);
    expect(readInitProblems(project)).toEqual([]);
  });

  test("are kept on one line, with no key in them", () => {
    const key = `ghp_${"a1B2".repeat(9)}`;
    writeInitProblems(project, [{ problem: `first\nsecond ${key}`, fix: "fix" }]);
    const [kept] = readInitProblems(project);
    expect(kept!.problem).toStartWith("first second ");
    expect(kept!.problem).not.toContain(key);
  });

  test("one longer than its room is cut within its bytes, also where a character takes several", () => {
    writeInitProblems(project, [{ problem: "长".repeat(300), fix: "x".repeat(500) }]);
    const [kept] = readInitProblems(project);
    expect(Buffer.byteLength(kept!.problem)).toBeLessThanOrEqual(200);
    expect(Buffer.byteLength(kept!.fix)).toBeLessThanOrEqual(130);
    expect(kept!.problem).toMatch(/^长+…$/);
  });

  test("a file that is no such list reads as none", () => {
    mkdirSync(path.dirname(file()));
    for (const text of ["{", "{}", '[1, {"problem": 2}]']) {
      writeFileSync(file(), text);
      expect(readInitProblems(project)).toEqual([]);
    }
  });
});

describe("the planner's text on what is left", () => {
  /** The fullest text. */
  const fullest = (...args: Parameters<typeof leftoversTexts>) => leftoversTexts(...args)[0] ?? "";
  const host = () => [{ problem: "the host asks.", fix: "allow it." }];

  test("is empty with nothing left", () => {
    expect(fullest(project, false)).toBe("");
  });

  test("names each problem with its fix, then what the host needs, and the log when there is one", () => {
    writeInitProblems(project, problems(1));
    const text = fullest(project, false, host);
    expect(text).toContain("never ask them to debug");
    expect(text).toContain("- problem 1. Fix: fix 1.\n- the host asks. Fix: allow it.");
    expect(text).not.toContain(INIT_LOG_SHOWN);
    writeFileSync(path.join(project, INIT_LOG_SHOWN), "log\n");
    expect(fullest(project, false, host)).toEndWith("The last init's log: .tmb/init.log");
  });

  test("names three at most and counts the rest", () => {
    writeInitProblems(project, problems(3));
    expect(fullest(project, false)).not.toContain(" more");
    writeInitProblems(project, problems(5));
    const text = fullest(project, false);
    expect(text).toContain("problem 3.");
    expect(text).not.toContain("problem 4.");
    expect(text).toContain("- and 2 more: read them in .tmb/init-problems.json now and name them to the user.");
    writeFileSync(path.join(project, INIT_LOG_SHOWN), "log\n");
    expect(fullest(project, false)).toEndWith("- and 2 more: read them in .tmb/init.log now and name them to the user.");
  });

  test("comes in versions that name fewer and fewer, down to the first alone", () => {
    writeInitProblems(project, problems(4));
    const texts = leftoversTexts(project, false);
    expect(texts.map((text) => text.split("Fix:").length - 1)).toEqual([3, 2, 1]);
    expect(texts.at(-1)).toContain("- problem 1. Fix: fix 1.\n- and 3 more: ");
  });

  test("leaves out what the host needs in a run with nobody to answer, and never fails over it", () => {
    writeInitProblems(project, problems(1));
    expect(fullest(project, true, host)).not.toContain("the host asks");
    expect(fullest(project, false, () => { throw new Error("unreadable"); })).toContain("problem 1.");
  });
});
