// Schema version 24 (trustmybot/tmb#406): a review names its task or its feature branch and the commit it
// judged; a gate decision names its session and run; a run names the tmb that served it; search reads tasks.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decide, openProjectStore } from "../../../../src/engine/index.ts";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { version } from "../../../../src/engine/platform/index.ts";
import { SCHEMA_VERSION, type Store, ValueError, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { PLANNER, dbPath, openTestStore, peek, snapshot, useStoreFixture, EVENTS_SQL } from "./store-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;
const columnsOf = (db: Database, table: string) => (db.query(`PRAGMA table_info(${table})`).all() as { name: string; notnull: number }[]);

describe("an upgrade from v23 (trustmybot/tmb#406)", () => {
  test("links branch and commit reviews, drops target_kind and target, leaves no broken link, and a rebuild gives the same rows", () => {
    const old = new Database(dbPath, { create: true });
    old.run("PRAGMA foreign_keys = ON");
    for (const step of SCHEMA_STEPS.slice(0, 23)) runStep(old, step);
    old.run("PRAGMA user_version = 23");
    const by = JSON.stringify(PLANNER);
    const event = (kind: string, id: string, type: string, data: Record<string, unknown>, when: string) =>
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, ?, ?, 'agent', 'planner', 'host-a', ?)")
        .run(newId(), kind, id, type, JSON.stringify(data), when);
    const issue = newId();
    event("issue", issue, "created", { title: "Goal", body: "" }, at(1));
    old.query("INSERT INTO issues (id, title, body, state, created_by, created_at, updated_at) VALUES (?, 'Goal', '', 'open', ?, ?, ?)").run(issue, by, at(1), at(1));
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, 'Goal', '')").run(issue, issue);
    const feature = newId();
    event("feature", feature, "created", { name: "feat/goal", base_branch: "main", base_commit: "0".repeat(40), state: "open" }, at(2));
    old
      .query("INSERT INTO features (id, name, base_branch, base_commit, state, created_by, created_at, updated_at) VALUES (?, 'feat/goal', 'main', ?, 'open', ?, ?, ?)")
      .run(feature, "0".repeat(40), by, at(2), at(2));
    const task = (title: string, sha: string, when: number) => {
      const id = newId();
      event("task", id, "created", { issue_id: issue, title, spec: `the ${title} spec`, state: "open", commit_sha: sha }, at(when));
      old
        .query("INSERT INTO tasks (id, issue_id, title, spec, state, commit_sha, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?)")
        .run(id, issue, title, `the ${title} spec`, sha, by, at(when), at(when));
      return id;
    };
    const holds = task("holds", "a".repeat(40), 3);
    const moved = task("moved", "b".repeat(40), 4);
    // The moved task's commit changes later: its older SHA is still found through its events.
    event("task", moved, "updated", { commit_sha: "c".repeat(40) }, at(5));
    old.query("UPDATE tasks SET commit_sha = ?, updated_at = ? WHERE id = ?").run("c".repeat(40), at(5), moved);
    const review = (targetKind: string, target: string, featureId: string | null, sha: string | null, when: number) => {
      const id = newId();
      event("review", id, "created", { target_kind: targetKind, target, feature_id: featureId, commit_sha: sha, verdict: "pass", findings: "[]" }, at(when));
      old
        .query("INSERT INTO reviews (id, target_kind, target, feature_id, commit_sha, verdict, findings, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'pass', '[]', ?, ?)")
        .run(id, targetKind, target, featureId, sha, by, at(when));
      return id;
    };
    const branch = review("branch", "feat/goal", feature, "d".repeat(40), 10);
    const current = review("commit", "a".repeat(40), null, null, 11);
    const earlier = review("commit", "b".repeat(40), null, null, 12);
    const unmatched = review("commit", "e".repeat(40), null, null, 13);
    const oldEvents = old.query(EVENTS_SQL).all() as Record<string, unknown>[];
    old.close();

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      const columns = columnsOf(db, "reviews");
      expect(columns.map((column) => column.name)).not.toContain("target_kind");
      expect(columns.map((column) => column.name)).not.toContain("target");
      expect(columns.find((column) => column.name === "commit_sha")?.notnull).toBe(1);
      expect(columns.find((column) => column.name === "task_id")?.notnull).toBe(0);
      expect(db.query("SELECT id, task_id, feature_id, commit_sha FROM reviews ORDER BY id").all()).toEqual([
        { id: branch, task_id: null, feature_id: feature, commit_sha: "d".repeat(40) },
        { id: current, task_id: holds, feature_id: null, commit_sha: "a".repeat(40) },
        { id: earlier, task_id: moved, feature_id: null, commit_sha: "b".repeat(40) },
        { id: unmatched, task_id: null, feature_id: null, commit_sha: "e".repeat(40) },
      ]);
      const events = db.query(EVENTS_SQL).all() as Record<string, unknown>[];
      const folder = (db.query("SELECT id FROM repos WHERE path = '.'").get() as { id: string }).id;
      expect(events.slice(0, oldEvents.length)).toEqual(oldEvents);
      expect(events.slice(oldEvents.length).map((row) => [row.record_kind, row.record_id, row.type, JSON.parse(row.data as string), row.actor_kind, row.actor_source, row.at])).toEqual([
        ["review", current, "updated", { commit_sha: "a".repeat(40), task_id: holds }, "tmb", "upgrade", at(11)],
        ["review", earlier, "updated", { commit_sha: "b".repeat(40), task_id: moved }, "tmb", "upgrade", at(12)],
        ["review", unmatched, "updated", { commit_sha: "e".repeat(40) }, "tmb", "upgrade", at(13)],
        // Version 39 makes the project folder's row and gives it to each row that names no repo.
        ["repo", folder, "created", { path: "." }, "tmb", "upgrade", at(1)],
        ["issue", issue, "updated", { repo_id: folder }, "tmb", "upgrade", at(1)],
        ["task", holds, "updated", { repo_id: folder }, "tmb", "upgrade", at(3)],
        ["task", moved, "updated", { repo_id: folder }, "tmb", "upgrade", at(5)],
        ["feature", feature, "updated", { repo_id: folder }, "tmb", "upgrade", at(2)],
      ]);
      expect(columnsOf(db, "gate_decisions").map((column) => column.name)).toEqual(expect.arrayContaining(["session_id", "run_id"]));
      expect(columnsOf(db, "runs").map((column) => column.name)).toContain("tmb_version");
      expect(db.query("SELECT record_kind, record_id FROM search WHERE record_kind = 'task' ORDER BY record_id").all()).toEqual(
        [holds, moved].sort().map((id) => ({ record_kind: "task", record_id: id })),
      );
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    });
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });
});

describe("a new review names its task or its feature branch (trustmybot/tmb#406)", () => {
  test("naming neither or both is refused; naming one is written", () => {
    const s = (store = openTestStore());
    const issueId = s.createIssue(PLANNER, { title: "Goal" });
    const taskId = s.appendTask(PLANNER, { issueId, title: "Work" });
    const featureId = s.createFeature(PLANNER, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) });
    expect(() => s.appendReview(PLANNER, { verdict: "pass", commitSha: "abc1234" })).toThrow(ValueError);
    expect(() => s.appendReview(PLANNER, { verdict: "pass", commitSha: "abc1234", taskId, featureId })).toThrow(ValueError);
    const onTask = s.appendReview(PLANNER, { verdict: "pass", commitSha: "abc1234", taskId });
    const onBranch = s.appendReview(PLANNER, { verdict: "fail", commitSha: "def5678", featureId });
    peek((db) => {
      expect(db.query("SELECT id, task_id, feature_id, commit_sha FROM reviews ORDER BY id").all()).toEqual(
        [
          { id: onTask, task_id: taskId, feature_id: null, commit_sha: "abc1234" },
          { id: onBranch, task_id: null, feature_id: featureId, commit_sha: "def5678" },
        ].sort((a, b) => a.id.localeCompare(b.id)),
      );
    });
    expect(s.listTaskReviews(taskId).map((each) => each.id)).toEqual([onTask]);
  });
});

describe("a gate decision names its session and run (trustmybot/tmb#406)", () => {
  test("decide() on a reviewer start in a session writes both", () => {
    const project = mkdtempSync(path.join(tmpdir(), "tmb-review-links-"));
    try {
      const opened = openCopiedProjectStore(project);
      if (!opened.ok) throw opened.error;
      opened.store.createFeature(PLANNER, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) });
      opened.store.close();
      const answer = decide({ type: "before-agent-start", projectDir: project, host: "host-a", role: "reviewer", action: "Review it.\nfeature=feat/goal", hostSessionId: "cc-1" });
      expect(answer.decision).toBe("allow");
      const reopened = openProjectStore(project, { create: false });
      if (!reopened.ok) throw reopened.error;
      try {
        const session = reopened.store.sessionOf("host-a", "cc-1")!.id;
        const [run] = reopened.store.openRuns("reviewer");
        const [guard] = reopened.store.listGateDecisions();
        expect(guard).toMatchObject({ sessionId: session, runId: run!.id });
      } finally {
        reopened.store.close();
      }
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});

describe("a run names the tmb that served it (trustmybot/tmb#406)", () => {
  test("a run opened carries the platform's version", () => {
    const s = (store = openTestStore());
    const issueId = s.createIssue(PLANNER, { title: "Goal" });
    const taskId = s.appendTask(PLANNER, { issueId, title: "Work" });
    const run = s.appendRun(PLANNER, { taskId, role: "worker" });
    peek((db) => expect(db.query("SELECT tmb_version FROM runs WHERE id = ?").get(run)).toEqual({ tmb_version: version }));
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });
});

describe("search reads tasks (trustmybot/tmb#406)", () => {
  test("a word in a task's spec finds the task", () => {
    const s = (store = openTestStore());
    const issueId = s.createIssue(PLANNER, { title: "Goal" });
    const taskId = s.appendTask(PLANNER, { issueId, title: "Work", spec: "rebuild the zeppelin hangar" });
    expect(s.search("zeppelin")).toEqual([expect.objectContaining({ kind: "task", id: taskId })]);
  });
});
