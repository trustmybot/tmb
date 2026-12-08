// trustmybot/tmb#69: the session start tells the planner what changed under each unfinished task
// since its newest run, one line per task, nothing when nothing changed, and never fails over it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { OPEN_WORK_HEADING, TASK_DRIFT_HEADING, TASK_DRIFT_MAX } from "../../../../src/engine/index.ts";
import { git } from "../../../lib/git.ts";
import { context, HUMAN, onboarded, setUpEachTest, withStore } from "./session-start-fixtures.ts";

setDefaultTimeout(30_000);
let project: string;
setUpEachTest({
  get project() {
    return project;
  },
  set project(value) {
    project = value;
  },
});

const FEATURE = "feat/drift";

/** The lines under the open-task heading. */
function driftLines(told: string): string[] {
  return told.split(TASK_DRIFT_HEADING)[1]!.split("\n\n")[1]!.split("\n").filter((line) => line !== "");
}

/** A git project with `count` agile tasks cut at the feature branch's tip; `move` moves the branch under them. */
function tasks(count: number, move: boolean): void {
  git(project, "init", "-q", "-b", "main");
  git(project, "commit", "--allow-empty", "-q", "-m", "first");
  git(project, "branch", FEATURE);
  withStore((store) => {
    onboarded(store);
    const issue = store.createIssue(HUMAN, { title: "Drift" });
    const tip = git(project, "rev-parse", FEATURE);
    const feature = store.createFeature(HUMAN, { name: FEATURE, baseBranch: "main", baseCommit: tip });
    for (let index = 0; index < count; index++) {
      const id = store.appendTask(HUMAN, { issueId: issue, title: `Task ${index}`, state: "in_progress", baseCommit: tip, featureId: feature });
      store.updateTask(HUMAN, id, { reviewMode: "agile" });
    }
  });
  if (!move) return;
  git(project, "checkout", "-q", FEATURE);
  git(project, "commit", "--allow-empty", "-q", "-m", "another task folded");
}

describe("the session start's open-task check (trustmybot/tmb#69)", () => {
  test("says nothing when nothing changed under any task", () => {
    tasks(2, false);
    expect(context()).not.toContain(TASK_DRIFT_HEADING);
  });

  test("adds one line per task with a change, after the open work", () => {
    tasks(2, true);
    const told = context();
    const lines = driftLines(told);
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toContain("the base moved");
    expect(told.indexOf(OPEN_WORK_HEADING)).toBeLessThan(told.indexOf(TASK_DRIFT_HEADING));
  });

  test(`lists at most ${TASK_DRIFT_MAX} lines, then one for tmb doctor`, () => {
    tasks(TASK_DRIFT_MAX + 3, true);
    const lines = driftLines(context());
    expect(lines).toHaveLength(TASK_DRIFT_MAX + 1);
    expect(lines.at(-1)).toMatch(/^- and 3 more: \S+ doctor$/);
  });

  test("reports a base it cannot read and still starts", () => {
    tasks(0, false);
    withStore((store) => {
      const issue = store.createIssue(HUMAN, { title: "No base" });
      const id = store.appendTask(HUMAN, { issueId: issue, title: "On no feature branch", state: "in_progress", baseCommit: "0".repeat(40) });
      store.updateTask(HUMAN, id, { reviewMode: "agile" });
    });
    const told = context();
    expect(told).toContain(OPEN_WORK_HEADING);
    expect(told).toContain("its base cannot be read: it is on no feature branch the record knows");
  });
});
