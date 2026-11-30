// trustmybot/tmb#257: doctor says whether tmb is being used and its record is whole: work that went around it, a plugin record left behind and runs with no cost. Each is broken once here and found.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { PLUGIN_IMPORT } from "../../../src/adapters/claude-code/migrate-plugin/index.ts";
import { sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import { workAroundCheck } from "../../../src/cli/commands/doctor/use.ts";
import { costCheck, pluginHistoryCheck } from "../../../src/cli/commands/doctor/whole-record-checks.ts";
import { readSettings, writeSetting } from "../../../src/engine/index.ts";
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

/** A plugin record of version 76's shape, as far as doctor reads it, with rows in `rows` per repo. */
function pluginRecord(dir: string, rows: Record<string, { issues: number; tasks: number; runs: number }>): void {
  mkdirSync(path.join(dir, ".claude", "tmb"), { recursive: true });
  const db = new Database(path.join(dir, ".claude", "tmb", "trajectory.db"));
  db.run("CREATE TABLE issues (id INTEGER PRIMARY KEY, repo TEXT)");
  db.run("CREATE TABLE tasks (id INTEGER PRIMARY KEY, issue_id INTEGER, repo TEXT)");
  db.run("CREATE TABLE agent_runs (id INTEGER PRIMARY KEY, task_id INTEGER)");
  db.run("INSERT INTO issues (id, repo) VALUES (-1, NULL)");
  for (const [name, counts] of Object.entries(rows)) {
    let issue = 0;
    for (let i = 0; i < counts.issues; i++) issue = (db.query("INSERT INTO issues (repo) VALUES (?) RETURNING id").get(name) as { id: number }).id;
    let task = 0;
    for (let i = 0; i < counts.tasks; i++) task = (db.query("INSERT INTO tasks (issue_id, repo) VALUES (?, NULL) RETURNING id").get(issue) as { id: number }).id;
    for (let i = 0; i < counts.runs; i++) db.query("INSERT INTO agent_runs (task_id) VALUES (?)").run(task);
  }
  db.close();
}

describe("a plugin record beside this one", () => {
  let folder: string;
  beforeEach(() => {
    folder = path.join(root, "work");
    repo(path.join(folder, "tmb"));
    repo(path.join(folder, "plugin"));
    pluginRecord(folder, { tmb: { issues: 2, tasks: 1, runs: 1 }, plugin: { issues: 3, tasks: 2, runs: 4 } });
    withStore(folder, (store) => store.recordImport(HUMAN, { source: PLUGIN_IMPORT, repo: "tmb", detail: { repo: "tmb", into: null, ids: { tasks: {} } } }));
  });

  test("repos not named yet: the counts left behind, and the two steps, init first", () => {
    const finding = withStore(folder, (store) => pluginHistoryCheck(env(folder), folder, store, readSettings(store)));
    expect(finding.status).toBe("warn");
    expect(finding.summary).toContain("holds 1 repo no migration brought here");
    expect(finding.details).toEqual(["plugin repo plugin: 3 issues, 2 tasks, 4 runs"]);
    expect(finding.fix!.say).toBe("two steps: `tmb init` again in the project folder, which names its repos; then `tmb migrate --repo plugin`");
  });

  test("repos named: the migrate step alone, with --into where the workspace has no repo of that name", () => {
    withStore(folder, (store) => writeSetting(store, HUMAN, "repos", { tmb: { base_branch: "main" }, plugin: { base_branch: "main" } }));
    const named = withStore(folder, (store) => pluginHistoryCheck(env(folder), folder, store, readSettings(store)));
    expect(named.fix!.say).toBe("`tmb migrate --repo plugin`");
    withStore(folder, (store) => writeSetting(store, HUMAN, "repos", { tmb: { base_branch: "main" }, "tmb-plugin": { base_branch: "main" } }));
    const renamed = withStore(folder, (store) => pluginHistoryCheck(env(folder), folder, store, readSettings(store)));
    expect(renamed.fix!.say).toBe("`tmb migrate --repo plugin --into <workspace repo>`");
  });

  test("every plugin repo migrated: fine", () => {
    withStore(folder, (store) => store.recordImport(HUMAN, { source: PLUGIN_IMPORT, repo: "plugin", detail: { repo: "plugin", into: "plugin" } }));
    const finding = withStore(folder, (store) => pluginHistoryCheck(env(folder), folder, store, readSettings(store)));
    expect(finding.status).toBe("ok");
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
