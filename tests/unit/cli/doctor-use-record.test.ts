// trustmybot/tmb#257: doctor says whether tmb is being used and its record is whole: work that went around it and runs with no cost. Each is broken once here and found.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import { workAroundCheck } from "../../../src/cli/commands/doctor/use.ts";
import { costCheck } from "../../../src/cli/commands/doctor/whole-record-checks.ts";
import { PLUGIN_IMPORT, readSettings, writeSetting } from "../../../src/engine/index.ts";
import { COMMAND, commit, env, git, HUMAN, LATER, PLANNER, repo, root, setUpEachTest, withStore } from "./doctor-use-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("work that went around tmb", () => {
  let project: string;
  beforeEach(() => {
    project = path.join(root, "app");
    repo(project, "main", "https://github.com/acme/app.git");
    withStore(project, (store) => {
      writeSetting(store, HUMAN, "base_branch", "main");
      const issue = store.createIssue(HUMAN, { title: "An issue" });
      const task = store.appendTask(PLANNER, { issueId: issue, title: "A task" });
      store.updateTask(PLANNER, task, { prUrl: "https://github.com/acme/app/pull/5" });
    });
  });

  test("nothing on the base branch since the record was made: fine", () => {
    const finding = withStore(project, (store) => workAroundCheck(env(project), project, store, readSettings(store)));
    expect(finding.status).toBe("ok");
    expect(finding.summary).toContain("git alone: gh is not signed in");
  });

  test("over the record's whole life: count, share and newest date; a task's commit, a feature branch merged locally and a recorded pull request are the record's own", () => {
    commit(project, "by hand", LATER);
    commit(project, "the task's own (#5)", LATER);
    commit(project, "another by hand (#9)", LATER);
    commit(project, "a task's commit, no pull request", LATER);
    const taskCommit = git(project, ["rev-parse", "HEAD"]);
    const base = taskCommit;
    // A feature branch merged with no remote (trustmybot/tmb#183): only the record's feature proves it.
    git(project, ["checkout", "-q", "-b", "feat-x"]);
    commit(project, "on the feature branch", LATER);
    git(project, ["checkout", "-q", "main"]);
    git(project, ["merge", "-q", "--no-ff", "-m", "merge feat-x", "feat-x"], { GIT_AUTHOR_DATE: LATER, GIT_COMMITTER_DATE: LATER });
    withStore(project, (store) => {
      const issue = store.createIssue(HUMAN, { title: "More" });
      const task = store.appendTask(PLANNER, { issueId: issue, title: "Done" });
      store.updateTask(PLANNER, task, { commitSha: taskCommit });
      store.createFeature(PLANNER, { name: "feat-x", baseBranch: "main", baseCommit: base });
      // A task made after all of it does not hide what went around the record.
      store.appendTask(PLANNER, { issueId: issue, title: "Newest" });
    });
    const asked: string[] = [];
    const merged = (dir: string, since: string) => (asked.push(`${dir} ${since}`), { numbers: [5, 9, 11] });
    const finding = withStore(project, (store) => workAroundCheck(env(project, { mergedPulls: merged }), project, store, readSettings(store)));
    const today = new Date().toISOString().slice(0, 10);
    expect(finding.status).toBe("warn");
    expect(finding.summary).toBe(`2 of 5 commits on base branches (40%) and 2 pull requests merged since the record was made (${today}) went around the record, with no task; the newest commit is from ${LATER.slice(0, 10)}`);
    expect(finding.details).toEqual(["app: 2 of 5 commits on main, 2 pull requests merged"]);
    expect(finding.fix!.say).toContain("a push typed by hand is still allowed");
    expect(asked).toHaveLength(1);
  });

  test("with no GitHub to ask, git alone counts, and says so", () => {
    commit(project, "by hand", LATER);
    const finding = withStore(project, (store) =>
      workAroundCheck(env(project, { mergedPulls: () => ({ why: "GitHub could not be asked: no network" }) }), project, store, readSettings(store)),
    );
    expect(finding.status).toBe("warn");
    expect(finding.summary).toStartWith("1 of 1 commit on base branches (100%) since the record was made");
    expect(finding.summary).toEndWith("(git alone: GitHub could not be asked: no network)");
  });

  test("the planner's session start carries one line, and does not ask GitHub", () => {
    commit(project, "by hand", LATER);
    claudeCode.setup(project, COMMAND);
    let asked = 0;
    const line = sessionStartLine(env(project, { mergedPulls: () => (asked++, { numbers: [] }) }));
    expect(line).toMatch(/^\d+ things? needs? a look: `tmb doctor`$/);
    expect(asked).toBe(0);
  });
});

describe("runs with no cost", () => {
  test("counted with their share of the ended runs", () => {
    const project = path.join(root, "app");
    repo(project);
    const finding = withStore(project, (store) => {
      expect(costCheck(store).status).toBe("ok");
      const priced = store.appendRun(PLANNER, { role: "worker" });
      store.endRun(PLANNER, priced, { cost: [{ model: "m", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }] });
      for (let i = 0; i < 3; i++) store.endRun(PLANNER, store.appendRun(PLANNER, { role: "worker" }));
      store.appendRun(PLANNER, { role: "worker" });
      return costCheck(store);
    });
    expect(finding.status).toBe("warn");
    expect(finding.summary).toBe("3 of 4 ended runs (75%) carry no cost");
    withStore(project, (store) => store.recordImport(HUMAN, { source: PLUGIN_IMPORT, detail: {} }));
    expect(withStore(project, costCheck).summary).toBe("3 of 4 ended runs (75%) carry no cost, runs migrated from the plugin included");
  });
});
