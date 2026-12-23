// trustmybot/tmb#257: the tasks made before a folder was a workspace get the repo their migration,
// branch or pull request shows.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { readSettings } from "../../../../src/engine/index.ts";
import { giveTasksTheirRepos, PLUGIN_IMPORT, tasksWithNoRepo } from "../../../../src/engine/workspace/task-repos.ts";
import { git } from "../../../lib/git.ts";
import { gitRepo } from "../../../lib/project.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const REPOS = { api: { base_branch: "main" }, web: { base_branch: "main" } };

describe("tasks that name no repo once the project is a workspace", () => {
  let record: TestRecord;
  let folder: string;
  beforeEach(() => {
    record = openRecord();
    folder = record.dir;
    for (const [name, origin] of [["api", "git@github.com:acme/api.git"], ["web", "https://github.com/acme/web.git"]] as const) {
      gitRepo(path.join(folder, name), { "a.txt": "a" });
      git(path.join(folder, name), "remote", "add", "origin", origin);
    }
    git(path.join(folder, "api"), "branch", "tmb/task-b");
  });
  afterEach(() => record.close());

  const withStore = <T>(use: (store: Store) => T): T => use(record.store);

  test("each gets the repo its migration, branch or pull request shows; one that nothing shows is left", () => {
    const ids = withStore((store) => {
      const issue = store.createIssue(HUMAN, { title: "Old work" });
      const migrated = store.appendTask(PLANNER, { issueId: issue, title: "From the plugin" });
      const branched = store.appendTask(PLANNER, { issueId: issue, title: "On a branch", branch: "tmb/task-b" });
      const pulled = store.appendTask(PLANNER, { issueId: issue, title: "With a pull request" });
      store.updateTask(PLANNER, pulled, { prUrl: "https://github.com/acme/web/pull/3" });
      const unknown = store.appendTask(PLANNER, { issueId: issue, title: "Nothing shows" });
      store.recordImport(HUMAN, { source: PLUGIN_IMPORT, repo: "web", detail: { repo: "web", into: null, ids: { tasks: { "7": migrated } } } });
      record.set("repos", REPOS);
      return { migrated, branched, pulled, unknown };
    });
    expect(tasksWithNoRepo(record.store, readSettings(record.store).repos)).toHaveLength(4);

    const result = giveTasksTheirRepos(record.store, HUMAN, folder, readSettings(record.store).repos!);
    expect(result.given).toEqual([
      { task: ids.migrated, repo: "web", from: "it was migrated from the plugin's repo web" },
      { task: ids.branched, repo: "api", from: "its branch tmb/task-b is there" },
      { task: ids.pulled, repo: "web", from: "its pull request is in acme/web" },
    ]);
    expect(result.left.map((task) => task.id)).toEqual([ids.unknown]);
    expect(record.store.getTask(ids.branched)!.repo).toBe("api");
    expect(tasksWithNoRepo(record.store, readSettings(record.store).repos).map((task) => task.id)).toEqual([ids.unknown]);
  });

  test("two proofs that name different repos give none: the task stays for doctor to list", () => {
    const id = withStore((store) => {
      const task = store.appendTask(PLANNER, { issueId: store.createIssue(HUMAN, { title: "x" }), title: "Torn", branch: "tmb/task-b" });
      store.updateTask(PLANNER, task, { prUrl: "https://github.com/acme/web/pull/3" });
      record.set("repos", REPOS);
      return task;
    });
    const result = withStore((store) => giveTasksTheirRepos(store, HUMAN, folder, REPOS));
    expect(result.given).toEqual([]);
    expect(result.left.map((task) => task.id)).toEqual([id]);
  });
});
