// The problems tmb init leaves for the planner, and the session start's text on them and on what its host still needs.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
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

  test("are kept whole however long, and the same when a later init writes them again; only a fix is cut, within its bytes", () => {
    const problem = `${"长".repeat(300)} /a/${"folder/".repeat(60)}config.toml is not valid TOML.`;
    writeInitProblems(project, [{ problem, fix: "长".repeat(500), host: "codex" }]);
    const first = readInitProblems(project);
    expect(first[0]!.problem).toBe(problem);
    expect(Buffer.byteLength(first[0]!.fix)).toBeLessThanOrEqual(130);
    expect(first[0]!.fix).toMatch(/^长+…$/);
    writeInitProblems(project, first);
    expect(readInitProblems(project)).toEqual(first);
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

  const DEEP = `/Users/someone/${"folder-with-a-long-name/".repeat(9)}shop`;
  const LOG = ` (whole line: ${INIT_LOG_SHOWN}) Fix: fix.`;
  test.each([
    ["a config.toml that is not valid TOML", `tmb could not set up Codex: ${DEEP}/.codex/config.toml is not valid TOML (TOML Parse error: Expected a value but found '='); fix it, then run tmb again.`, "…/.codex/config.toml is not valid TOML (TOML Parse error: Expected a value but found '=')."],
    ["an agent file that cannot be written", `the change is recorded, but Codex's agent files were not rewritten: EACCES: permission denied, open '${DEEP}/.codex/agents/worker.toml'. Run \`tmb init\` to write them again.`, "EACCES: permission denied, open '…/agents/worker.toml'."],
  ])("shows %s whole where there is room, and with its file, its reason and init's log in the shortest version", (_, problem, shown) => {
    writeInitProblems(project, [{ problem, fix: "fix." }]);
    writeFileSync(path.join(project, INIT_LOG_SHOWN), "log\n");
    const texts = leftoversTexts(project, false);
    expect(texts[0]).toContain(`- ${problem} Fix: fix.`);
    expect(texts[0]).not.toContain("whole line");
    expect(texts[1]).toContain(`${shown.slice(0, -1)}`);
    expect(texts.at(-1)).toContain(`${shown}${LOG}`);
  });

  test("shortens the folders of a path before anything else, and keeps the end of a long reason and of one with no file", () => {
    const last = (problem: string) => {
      writeInitProblems(project, [{ problem, fix: "fix." }]);
      return leftoversTexts(project, false).at(-1)!.split("\n").find((line) => line.startsWith("- "))!;
    };
    expect(last(`cannot read ${DEEP}/a.toml: it is a folder.`)).toStartWith("- cannot read …/shop/a.toml: it is a folder. (whole line: ");
    for (const lead of ["", `${DEEP}/a.toml: `]) {
      const line = last(`${lead}${"长 words ".repeat(90)}the disk is full.`);
      expect(line).toContain("the disk is full. (whole line: .tmb/init-problems.json)");
      if (lead !== "") expect(line).toContain("…/shop/a.toml");
      expect(Buffer.byteLength(line.slice(2, line.indexOf(" (whole line")))).toBeLessThanOrEqual(110);
    }
  });

  const LONG = 50_000;
  const LONG_PROBLEMS: [string, (length: number) => string][] = [
    ["with a path", (length) => `cannot run ${DEEP}/a.toml: ${"it said no. ".repeat(length / 12)}the disk is full.`],
    ["of one run with no slash or space", (length) => "a".repeat(length)],
    ["of slashes alone", (length) => "/".repeat(length)],
  ];

  test.each(LONG_PROBLEMS)("measures a long problem %s a few times over, not once for each character it drops", (_, problemOf) => {
    writeInitProblems(project, [{ problem: problemOf(LONG), fix: "fix." }]);
    const measure = spyOn(Buffer, "byteLength");
    try {
      leftoversTexts(project, false);
      const measured = measure.mock.calls.reduce((sum, [text]) => sum + (text as string).length, 0);
      expect(measured).toBeGreaterThan(LONG);
      expect(measured).toBeLessThan(50 * LONG);
    } finally {
      measure.mockRestore();
    }
  });

  test.each(LONG_PROBLEMS)("takes time in step with the length of a problem %s, not with its square", (_, problemOf) => {
    const TIMES_LONGER = 16;
    const leastTime = (length: number) => {
      writeInitProblems(project, [{ problem: problemOf(length), fix: "fix." }]);
      return Math.min(...Array.from({ length: 5 }, () => {
        const before = process.cpuUsage();
        leftoversTexts(project, false);
        const { user, system } = process.cpuUsage(before);
        return user + system;
      }));
    };
    leastTime(LONG / TIMES_LONGER);
    expect(leastTime(LONG) / leastTime(LONG / TIMES_LONGER)).toBeLessThan(TIMES_LONGER * 4);
  });

  test("keeps the file, the end of the reason and where the whole line is for a problem of 50 KB", () => {
    writeInitProblems(project, [{ problem: LONG_PROBLEMS[0]![1](LONG), fix: "fix." }]);
    for (const text of leftoversTexts(project, false)) {
      expect(text).toContain("…/shop/a.toml: it said no.");
      expect(text).toContain("the disk is full. (whole line: .tmb/init-problems.json) Fix: fix.");
    }
  });

  test("leaves out what the host needs in a run with nobody to answer, and never fails over it", () => {
    writeInitProblems(project, problems(1));
    expect(fullest(project, true, host)).not.toContain("the host asks");
    expect(fullest(project, false, () => { throw new Error("unreadable"); })).toContain("problem 1.");
  });
});
