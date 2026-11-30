// Features and tasks name their repo by repo_id (trustmybot/tmb#466).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Store, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { HUMAN, PLANNER, WORKER, dbPath, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

function open(): Store {
  store = openTestStore();
  return store;
}

describe("features and tasks name their repo by repo_id (trustmybot/tmb#466)", () => {
  const at = (n: number) => `2026-11-01T00:00:0${n}.000Z`;

  /**
   * Leaves a version-17 database as tmb at version 17 wrote it: a repos row for `web` already
   * made, feature branches in `web` and the project folder, and tasks in `web`, `api` and the
   * project folder, one of which moved to `api` by a later update that set only its repo.
   */
  function version17Database() {
    const old = new Database(dbPath, { create: true });
    for (const step of SCHEMA_STEPS.slice(0, 17)) runStep(old, step);
    old.run("PRAGMA user_version = 17");
    const planner = JSON.stringify(PLANNER);
    const event = (kind: string, id: string, type: string, data: Record<string, unknown>, when: string) =>
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, ?, ?, 'agent', 'planner', 'host-a', ?)")
        .run(newId(), kind, id, type, JSON.stringify(data), when);
    const [web, issue, featureWeb, featureHere, taskWeb, taskMoved, taskHere] = [newId(), newId(), newId(), newId(), newId(), newId(), newId()];
    event("repo", web, "created", { path: "web" }, at(0));
    old.query("INSERT INTO repos (id, path, created_by, created_at) VALUES (?, 'web', ?, ?)").run(web, planner, at(0));
    event("issue", issue, "created", { title: "goal", body: "" }, at(0));
    old.query("INSERT INTO issues (id, title, body, created_by, created_at, updated_at) VALUES (?, 'goal', '', ?, ?, ?)").run(issue, planner, at(0), at(0));
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, 'goal', '')").run(issue, issue);
    for (const [id, name, repo] of [[featureWeb, "feat/web", "web"], [featureHere, "feat/here", null]] as const) {
      event("feature", id, "created", { name, base_branch: "main", base_commit: "b0", repo }, at(1));
      old
        .query("INSERT INTO features (id, name, base_branch, base_commit, state, repo, created_by, created_at, updated_at) VALUES (?, ?, 'main', 'b0', 'open', ?, ?, ?, ?)")
        .run(id, name, repo, planner, at(1), at(1));
    }
    for (const [id, repo] of [[taskWeb, "web"], [taskMoved, null], [taskHere, null]] as const) {
      event("task", id, "created", { issue_id: issue, title: "t", spec: "", state: "open", repo }, at(2));
      old
        .query("INSERT INTO tasks (id, issue_id, title, spec, state, repo, created_by, created_at, updated_at) VALUES (?, ?, 't', '', 'open', ?, ?, ?, ?)")
        .run(id, issue, repo, planner, at(2), at(2));
    }
    event("task", taskMoved, "updated", { repo: "api" }, at(3));
    old.query("UPDATE tasks SET repo = 'api', updated_at = ? WHERE id = ?").run(at(3), taskMoved);
    old.close();
    return { web, featureWeb, featureHere, taskWeb, taskMoved, taskHere };
  }

  test("an upgraded record points each feature and task at its old repo's row, NULL at the project folder's, and a rebuild agrees", () => {
    const ids = version17Database();
    const updatedBefore = peek((db) => db.query("SELECT id, updated_at FROM tasks UNION ALL SELECT id, updated_at FROM features ORDER BY id").all());
    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    store = result.store;

    const repoOf = peek((db) => {
      for (const table of ["features", "tasks"]) {
        const columns = (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name);
        expect(columns).toContain("repo_id");
        expect(columns).not.toContain("repo");
        expect(db.query(`PRAGMA foreign_key_list(${table})`).all()).toContainEqual(expect.objectContaining({ table: "repos", from: "repo_id", to: "id" }));
      }
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      // `web` keeps the row it had; `api` and the project folder get one each.
      expect(db.query("SELECT path FROM repos ORDER BY path").all()).toEqual([{ path: "." }, { path: "api" }, { path: "web" }]);
      const rows = db.query("SELECT t.id, r.path FROM (SELECT id, repo_id FROM tasks UNION ALL SELECT id, repo_id FROM features) t JOIN repos r ON r.id = t.repo_id").all() as { id: string; path: string }[];
      return new Map(rows.map((row) => [row.id, row.path]));
    });
    expect(Object.fromEntries(repoOf)).toEqual({
      [ids.featureWeb]: "web",
      [ids.featureHere]: ".",
      [ids.taskWeb]: "web",
      [ids.taskMoved]: "api",
      [ids.taskHere]: ".",
    });
    expect(peek((db) => db.query("SELECT id FROM repos WHERE path = 'web'").get())).toEqual({ id: ids.web });
    // The upgrade changes no row's last-changed time.
    expect(peek((db) => db.query("SELECT id, updated_at FROM tasks UNION ALL SELECT id, updated_at FROM features ORDER BY id").all())).toEqual(updatedBefore);

    // The tools' view names the repo as before: its workspace name, null for the project folder.
    const s = store;
    expect(s.getFeature(ids.featureWeb)?.repo).toBe("web");
    expect(s.getFeature(ids.featureHere)?.repo).toBeNull();
    expect(s.listTasks().map((task) => [task.id, task.repo])).toEqual([
      [ids.taskWeb, "web"],
      [ids.taskMoved, "api"],
      [ids.taskHere, null],
    ]);

    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("a new feature and task name their repo by its row, made on first use, and an update can move a task", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "goal" });
    const here = s.createFeature(PLANNER, { name: "feat/here", baseBranch: "main", baseCommit: "b0" });
    const web = s.createFeature(PLANNER, { name: "feat/web", baseBranch: "main", baseCommit: "b0", repo: "web" });
    const task = s.appendTask(PLANNER, { issueId, title: "t", repo: "web" });
    expect(s.getFeature(here)?.repo).toBeNull();
    expect(s.getFeature(web)?.repo).toBe("web");
    expect(s.getTask(task)?.repo).toBe("web");
    s.updateTask(WORKER, task, { repo: null });
    expect(s.getTask(task)?.repo).toBeNull();
    expect(peek((db) => db.query("SELECT path FROM repos ORDER BY path").all())).toEqual([{ path: "." }, { path: "web" }]);

    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });
});
