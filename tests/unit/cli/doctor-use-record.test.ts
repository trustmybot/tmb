// trustmybot/tmb#257: doctor says whether tmb is being used and its record is whole: work that went around it and runs and sessions with a measure missing. Each is broken once here and found.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { runChecks, sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import { costCheck } from "../../../src/cli/commands/doctor/whole-record-checks.ts";
import type { RunEnd } from "../../../src/engine/record/index.ts";
import { COMMAND, commit, env, git, HUMAN, LATER, newRecord, PLANNER, repo, setUpEachTest, withStore } from "./doctor-use-fixtures.ts";
import { testHost } from "./doctor-host.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("work that went around tmb", () => {
  let project: string;
  beforeEach(() => {
    project = newRecord({ base_branch: "main" }).dir;
    repo(project, "main", "https://github.com/acme/app.git");
    withStore(project, (store) => {
      const issue = store.createIssue(HUMAN, { title: "An issue" });
      const task = store.appendTask(PLANNER, { issueId: issue, title: "A task" });
      store.updateTask(PLANNER, task, { prUrl: "https://github.com/acme/app/pull/5" });
    });
  });

  const workAround = (overrides: Parameters<typeof env>[1] = {}) => runChecks(env(project, overrides)).find((finding) => finding.check === "work around tmb")!;

  test("nothing on the base branch since the record was made: fine", () => {
    const finding = workAround();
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
    const finding = workAround({ mergedPulls: merged });
    const today = new Date().toISOString().slice(0, 10);
    expect(finding.status).toBe("warn");
    expect(finding.summary).toBe(`2 of 5 commits on base branches (40%) and 2 pull requests merged since the record was made (${today}) went around the record, with no task; the newest commit is from ${LATER.slice(0, 10)}`);
    expect(finding.details).toEqual([`${path.basename(project)}: 2 of 5 commits on main, 2 pull requests merged`]);
    expect(finding.fix!.say).toContain("a push typed by hand is still allowed");
    expect(asked).toHaveLength(1);
  });

  test("with no GitHub to ask, git alone counts, and says so", () => {
    commit(project, "by hand", LATER);
    const finding = workAround({ mergedPulls: () => ({ why: "GitHub could not be asked: no network" }) });
    expect(finding.status).toBe("warn");
    expect(finding.summary).toStartWith("1 of 1 commit on base branches (100%) since the record was made");
    expect(finding.summary).toEndWith("(git alone: GitHub could not be asked: no network)");
  });

  test("a local branch named origin/<base> does not stand in for the remote-tracking branch", () => {
    git(project, ["branch", "origin/main"]);
    commit(project, "by hand", LATER);
    git(project, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    const finding = workAround();
    expect(finding.status).toBe("warn");
    expect(finding.details).toEqual([`${path.basename(project)}: 1 of 1 commit on main`]);
  });

  test("the planner's session start carries one line, and does not ask GitHub", () => {
    commit(project, "by hand", LATER);
    testHost().setup(project, COMMAND);
    let asked = 0;
    const line = sessionStartLine(env(project, { mergedPulls: () => (asked++, { numbers: [] }) }));
    expect(line).toMatch(/^\d+ things? needs? a look: `tmb doctor`$/);
    expect(asked).toBe(0);
  });
});

describe("runs and sessions with a measure missing", () => {
  const NOW = new Date();
  const ago = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60_000).toISOString();
  const COST = [{ model: "m", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }];
  const USAGE = { usageSource: "transcript" } as const;
  let project: string;
  beforeEach(() => {
    project = newRecord().dir;
    repo(project);
  });

  const check = () => withStore(project, (store) => costCheck(store, NOW));
  /** A run that ended `days` days ago, an hour after its start unless `startedAt` says else. */
  function endedRun(days: number, end: RunEnd = {}, startedAt = ago(days + 1 / 24)): void {
    withStore(project, (store) => store.endRun(PLANNER, store.appendRun(PLANNER, { role: "worker", startedAt }), { endedAt: ago(days), ...end }));
  }

  test("quiet when nothing ended, and when every run is whole or its agent never started", () => {
    expect(check()).toMatchObject({ status: "ok", summary: "no run ended in the last 30 days" });
    endedRun(1, { cost: COST, usage: USAGE });
    endedRun(1, { outcome: "stopped", stopCause: "not_started" });
    withStore(project, (store) => store.appendRun(PLANNER, { role: "worker" }));
    const finding = check();
    expect(finding).toMatchObject({ status: "ok", summary: "every one of 1 run that ended in the last 30 days carries its cost and duration" });
    expect(finding.details).toBeUndefined();
  });

  test("the last 30 days are counted by reason, each run once in the summary", () => {
    endedRun(1, { cost: COST, usage: USAGE });
    endedRun(1);
    endedRun(1, { usage: { usageSource: "not_measured" } });
    endedRun(2, { usage: { usageSource: "not_measured" } }, ago(1));
    endedRun(2, { cost: COST, usage: USAGE }, ago(1));
    withStore(project, (store) => {
      for (const id of ["measured", "unmeasured", "open"]) store.openSession({ host: "claude-code", hostSessionId: id, role: "planner" });
      store.endSession("claude-code", "measured", COST);
      store.endSession("claude-code", "unmeasured");
    });
    const finding = check();
    expect(finding.status).toBe("warn");
    expect(finding.summary).toBe("4 of 5 runs and 1 main session that ended in the last 30 days lack a measure");
    expect(finding.details).toEqual([
      "1 run with no cost: no stop of the agent reached tmb",
      "2 runs with no cost: the agent's stop carried no usage",
      "2 runs with no duration: the end is before the start",
      "1 main session with no cost",
    ]);
  });

  test("older gaps never warn: they are one figure in the details", () => {
    endedRun(31);
    endedRun(90);
    expect(check()).toMatchObject({ status: "ok", details: ["before the last 30 days: 2 runs and 0 sessions with a measure missing"] });
    withStore(project, (store) => store.recordImport(HUMAN, { source: "plugin", detail: {} }));
    endedRun(29);
    const finding = check();
    expect(finding.status).toBe("warn");
    expect(finding.summary).toStartWith("1 of 1 run and 0 main sessions");
    expect(finding.details!.at(-1)).toBe("before the last 30 days: 2 runs and 0 sessions with a measure missing, runs migrated from the plugin included");
  });
});
