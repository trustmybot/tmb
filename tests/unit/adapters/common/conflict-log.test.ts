// trustmybot/tmb#461: init and the session-start refresh leave .tmb/init-conflicts.log naming each file of
// tmb's the Human edited, with how to settle it; the session start names them while the log holds any.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CONFLICT_LOG_SHOWN, conflictLogFiles, conflictLogLine, conflictLogPath, readConflictLog, writeConflictLog } from "../../../../src/adapters/common/index.ts";

setDefaultTimeout(30_000);

let project: string;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-conflict-log-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

const files = (count: number) => Array.from({ length: count }, (_, index) => ({ file: `.claude/agents/role-${index + 1}.md`, shipped: true }));

describe("the conflict log", () => {
  test("is .tmb/init-conflicts.log", () => {
    expect(conflictLogPath(project)).toBe(path.join(project, ".tmb", "init-conflicts.log"));
    expect(CONFLICT_LOG_SHOWN).toBe(".tmb/init-conflicts.log");
  });

  test("holds one line per conflict: the path, whether this version still ships it, and both ways to settle it", () => {
    writeConflictLog(project, [
      { file: ".claude/agents/worker.md", shipped: true },
      { file: ".claude/skills/old-skill/SKILL.md", shipped: false },
    ]);
    const lines = readFileSync(conflictLogPath(project), "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toStartWith(".claude/agents/worker.md: this version still ships it; ");
    expect(lines[1]).toStartWith(".claude/skills/old-skill/SKILL.md: this version no longer ships it; ");
    for (const line of lines) {
      expect(line).toContain("delete the file and run tmb init --host <host> again to take tmb's version back");
      expect(line).toContain("delete tmb's marker line");
      expect(line).toContain("keep it as yours, and tmb never touches it again");
    }
    expect(conflictLogFiles(project)).toEqual([".claude/agents/worker.md", ".claude/skills/old-skill/SKILL.md"]);
  });

  test("a run with no conflict deletes the log, and one with no log to delete is fine", () => {
    writeConflictLog(project, files(1));
    expect(existsSync(conflictLogPath(project))).toBe(true);
    writeConflictLog(project, []);
    expect(existsSync(conflictLogPath(project))).toBe(false);
    writeConflictLog(project, []);
    expect(existsSync(conflictLogPath(project))).toBe(false);
    expect(conflictLogFiles(project)).toEqual([]);
  });

  test("a rewrite replaces the earlier run's lines", () => {
    writeConflictLog(project, files(3));
    writeConflictLog(project, [{ file: ".claude/agents/reviewer.md", shipped: true }]);
    expect(conflictLogFiles(project)).toEqual([".claude/agents/reviewer.md"]);
  });
});

describe("the session start's line", () => {
  test("is null with no log, or with a log that names no file", () => {
    expect(conflictLogLine(project)).toBeNull();
    mkdirSync(path.join(project, ".tmb"), { recursive: true });
    writeFileSync(conflictLogPath(project), "\n");
    expect(conflictLogLine(project)).toBeNull();
  });

  test("names one file and the log, for the planner to ask the Human", () => {
    writeConflictLog(project, [{ file: ".claude/agents/worker.md", shipped: true }]);
    expect(conflictLogLine(project)).toBe(
      "tmb kept a file of its own the user edited: .claude/agents/worker.md; .tmb/init-conflicts.log says how to settle it: ask the user which way.",
    );
  });

  test("names and counts a file two hosts share once, though the log keeps an entry for each", () => {
    const perHost = (count: number) => files(count).flatMap((conflict) => ["codex", "antigravity"].map((host) => ({ ...conflict, host })));
    writeConflictLog(project, perHost(1));
    expect(readConflictLog(project)).toEqual(perHost(1));
    expect(conflictLogLine(project)).toStartWith("tmb kept a file of its own the user edited: .claude/agents/role-1.md; ");

    writeConflictLog(project, perHost(5));
    expect(conflictLogLine(project)).toStartWith("tmb kept 5 files of its own the user edited; ");
  });

  test("names up to four files, and from five on says how many and points to the log", () => {
    writeConflictLog(project, files(4));
    const four = conflictLogLine(project)!;
    expect(four).toContain(".claude/agents/role-1.md, .claude/agents/role-2.md, .claude/agents/role-3.md and .claude/agents/role-4.md");
    expect(four).toContain(".tmb/init-conflicts.log says how to settle each");

    writeConflictLog(project, files(5));
    const five = conflictLogLine(project)!;
    expect(five).toBe("tmb kept 5 files of its own the user edited; .tmb/init-conflicts.log names them and how to settle each: ask the user which way.");
    expect(five).not.toContain("role-1.md");
  });
});
