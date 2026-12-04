// trustmybot/tmb#69: `tmb doctor` gives the same lines the session start gives of what changed under
// each unfinished task since its newest run, all of them, and changes no task.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { runChecks, SLOW_CHECKS } from "../../../src/cli/commands/doctor/index.ts";
import { taskDrift, taskDriftLines } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { env, HUMAN, of, project, setUpEachTest, withStore } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const FEATURE = "feat/drift";

/** `count` agile tasks on a feature branch cut at its tip, then the branch moves under them. */
function movedTasks(count: number): void {
  git(project, "branch", FEATURE);
  withStore(project, (store) => {
    const issue = store.createIssue(HUMAN, { title: "Drift" });
    const tip = git(project, "rev-parse", FEATURE);
    const feature = store.createFeature(HUMAN, { name: FEATURE, baseBranch: "main", baseCommit: tip });
    for (let index = 0; index < count; index++) {
      const id = store.appendTask(HUMAN, { issueId: issue, title: `Task ${index}`, state: "in_progress", baseCommit: tip, featureId: feature });
      store.updateTask(HUMAN, id, { reviewMode: "agile" });
    }
  });
  git(project, "checkout", "-q", FEATURE);
  git(project, "commit", "--allow-empty", "-q", "-m", "another task folded");
  git(project, "checkout", "-q", "main");
}

describe("the open tasks check (trustmybot/tmb#69)", () => {
  test("is ok and quiet when nothing changed under any task", () => {
    const [check] = of(runChecks(env()), "open tasks");
    expect(check!.status).toBe("ok");
    expect(check!.details).toBeUndefined();
  });

  test("gives every line the session start gives, past its cap, and writes no event", () => {
    movedTasks(7);
    const before = withStore(project, (store) => store.newestEventId());
    const [check] = of(runChecks(env()), "open tasks");
    expect(check!.status).toBe("warn");
    expect(check!.details).toHaveLength(7);
    const lines = withStore(project, (store) => taskDriftLines(taskDrift(store, project), 7));
    expect(check!.details).toEqual(lines.map((line) => line.replace(/^- /, "")));
    expect(check!.details![0]).toContain("(the close rebases it)");
    expect(withStore(project, (store) => store.newestEventId())).toBe(before);
  });

  test("is skipped by the session start's doctor line, which gives these lines itself", () => {
    expect(SLOW_CHECKS.has("open tasks")).toBe(true);
  });
});
