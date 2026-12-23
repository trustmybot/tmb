// Value lists kept in the engine, not the schema, and tmb as an actor (trustmybot/tmb#404).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import path from "node:path";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Actor, ActorError, type Store, ValueError, openStore } from "../../../../src/engine/record/index.ts";
import { assertActor } from "../../../../src/engine/record/actor.ts";
import { PROJECTION_TABLES, SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { HUMAN, PLANNER, atV31, dbPath, dir, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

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

describe("value lists in the engine, and tmb as an actor (trustmybot/tmb#404)", () => {
  const TMB: Actor = { kind: "tmb", source: "upgrade" };
  const at = "2026-11-01T00:00:00.000Z";

  /**
   * Leaves a version-11 database with one record of every kind whose table had a CHECK on a list,
   * each as its event and its row, as tmb at version 11 wrote them.
   */
  function version11Database(): void {
    const old = new Database(dbPath, { create: true });
    for (const step of SCHEMA_STEPS.slice(0, 11)) runStep(old, step);
    old.run("PRAGMA user_version = 11");
    const human = JSON.stringify(HUMAN);
    const planner = JSON.stringify(PLANNER);
    const event = (kind: string, id: string, actor: Actor, data: Record<string, unknown>) => {
      const agent = actor.kind === "agent" ? actor : null;
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, 'created', ?, ?, ?, ?, ?)")
        .run(newId(), kind, id, JSON.stringify(data), actor.kind, agent?.role ?? null, agent?.host ?? null, at);
    };
    const [issue, note, feature, task, run, review, guard, audit] = [newId(), newId(), newId(), newId(), newId(), newId(), newId(), newId()];
    event("issue", issue, HUMAN, { title: "goal", body: "", milestone: "M1" });
    old.query("INSERT INTO issues (id, title, body, milestone, created_by, created_at, updated_at) VALUES (?, 'goal', '', 'M1', ?, ?, ?)").run(issue, human, at, at);
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, 'goal', '')").run(issue, issue);
    event("discussion", note, PLANNER, { issue_id: issue, kind: "note", body: "a note" });
    old.query("INSERT INTO discussions (id, issue_id, kind, body, created_by, created_at) VALUES (?, ?, 'note', 'a note', ?, ?)").run(note, issue, planner, at);
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('discussion', ?, ?, '', 'a note')").run(note, issue);
    event("feature", feature, PLANNER, { name: "feat/old", base_branch: "main", base_commit: "abc1234", repo: null });
    old
      .query("INSERT INTO features (id, name, base_branch, base_commit, state, created_by, created_at, updated_at) VALUES (?, 'feat/old', 'main', 'abc1234', 'open', ?, ?, ?)")
      .run(feature, planner, at, at);
    event("task", task, PLANNER, { issue_id: issue, title: "t", spec: "", state: "open", feature_id: feature });
    old.query("INSERT INTO tasks (id, issue_id, title, spec, state, feature_id, created_by, created_at, updated_at) VALUES (?, ?, 't', '', 'open', ?, ?, ?, ?)").run(task, issue, feature, planner, at, at);
    event("run", run, PLANNER, { task_id: task, role: "reviewer", started_at: at, cost: [{ model: "m" }], feature_id: feature });
    old.query("INSERT INTO runs (id, task_id, role, started_at, cost, feature_id, created_by, created_at) VALUES (?, ?, 'reviewer', ?, ?, ?, ?, ?)").run(run, task, at, '[{"model":"m"}]', feature, planner, at);
    event("review", review, PLANNER, { target_kind: "branch", target: "feat/old", verdict: "pass", findings: [], feature_id: feature, commit_sha: "abc1234", run_id: run });
    old
      .query("INSERT INTO reviews (id, target_kind, target, verdict, findings, feature_id, commit_sha, run_id, created_by, created_at) VALUES (?, 'branch', 'feat/old', 'pass', '[]', ?, 'abc1234', ?, ?, ?)")
      .run(review, feature, run, planner, at);
    event("guard_decision", guard, PLANNER, { event: "{}", decision: "deny", reason: "no" });
    old.query("INSERT INTO guard_decisions (id, event, decision, reason, created_by, created_at) VALUES (?, '{}', 'deny', 'no', ?, ?)").run(guard, planner, at);
    const waived = JSON.stringify({ feature_id: feature, feature: "feat/old", commit: "abc1234", reason: "a typo" });
    event("audit", audit, HUMAN, { what: "waiver", detail: waived });
    old.query("INSERT INTO audit (id, what, detail, created_by, created_at) VALUES (?, 'waiver', ?, ?, ?)").run(audit, waived, human, at);
    old.close();
  }

  const OLD_TABLE_NAMES: Record<string, string> = { comments: "discussions", gate_decisions: "guard_decisions" };

  /** Every row of every projection table the database has, and every event. */
  function everything(db: Database): Record<string, unknown[]> {
    const tables: Record<string, unknown[]> = {};
    for (const table of PROJECTION_TABLES) {
      // Before version 32 the comments table was `discussions` and the gate decisions table `guard_decisions`.
      const name = [table, OLD_TABLE_NAMES[table]].find((each) => each !== undefined && db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(each) !== null);
      if (name === undefined) continue;
      tables[table] = db.query(`SELECT * FROM ${name} ORDER BY id`).all();
    }
    // Version 32 names a discussion's search rows a comment.
    tables.search = (db.query("SELECT * FROM search ORDER BY record_id").all() as { record_kind: string }[]).map((row) => (row.record_kind === "discussion" ? { ...row, record_kind: "comment" } : row));
    return { ...tables, events: db.query("SELECT id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at FROM events ORDER BY id").all() };
  }

  /** What an upgrade from `before` kept: each table it had, in the columns it had, and its events, which come first. */
  function kept(before: Record<string, unknown[]>, after: Record<string, unknown[]>): Record<string, unknown[]> {
    const out: Record<string, unknown[]> = {};
    for (const key of Object.keys(before)) {
      const rows = key === "events" ? after.events!.slice(0, before.events!.length) : after[key]!;
      out[key] = rows.map((row, i) => {
        // Version 31 renames `drop_reason` to `abandon_reason`.
        const columns = Object.keys((before[key]![i] ?? {}) as object).map((column) => (column === "drop_reason" ? "abandon_reason" : column));
        return Object.fromEntries(Object.entries(row as object).filter(([column]) => columns.includes(column)));
      });
    }
    return out;
  }

  test("an upgrade from version 11 keeps every event and every row, links included, and ends with a new database's shape", () => {
    version11Database();
    const before = peek(everything);
    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    store = result.store;
    const upgraded = peek(everything);
    // Version 18 trades each feature's and task's `repo` path for `repo_id`, and version 21 its `pr_url` for a pull_requests row.
    const withoutRepo = (rows: unknown[]) => rows.map((row) => Object.fromEntries(Object.entries(row as object).filter(([column]) => column !== "repo" && column !== "pr_url")));
    // Version 24 drops each review's `target_kind` and `target`, and indexes the task for search, a row the old database had none of.
    const withoutTarget = (rows: unknown[]) => rows.map((row) => Object.fromEntries(Object.entries(row as object).filter(([column]) => column !== "target_kind" && column !== "target")));
    // Version 37 trades each issue's `milestone` title for `milestone_id`, a milestones row.
    const withoutMilestone = (rows: unknown[]) => rows.map((row) => Object.fromEntries(Object.entries(row as object).filter(([column]) => column !== "milestone")));
    expect(kept(before, upgraded)).toEqual({ ...before, issues: withoutMilestone(before.issues!), features: withoutRepo(before.features!).map((row) => atV31("feature", row as Record<string, unknown>)), tasks: withoutRepo(before.tasks!).map((row) => atV31("task", row as Record<string, unknown>)), reviews: withoutTarget(before.reviews!), search: [...before.search!, {}] });
    // The old waiver is a waivers row now, and the NULL repo is the project folder's repos row,
    // each written as a new event by tmb's upgrade.
    const projectFolder = (upgraded.repos as { id: string; path: string }[]).find((row) => row.path === ".")!;
    expect(upgraded.events!.slice(before.events!.length)).toMatchObject([
      { record_kind: "waiver", actor_kind: "tmb" },
      { record_kind: "repo", type: "created", actor_kind: "tmb" },
      { record_kind: "feature", type: "updated", actor_kind: "tmb", data: JSON.stringify({ repo_id: projectFolder.id }) },
      { record_kind: "task", type: "updated", actor_kind: "tmb", data: JSON.stringify({ repo_id: projectFolder.id }) },
      // Version 30 names the issue's repo: the record's only one.
      { record_kind: "issue", type: "updated", actor_kind: "tmb", data: JSON.stringify({ repo_id: projectFolder.id }) },
      // Version 37 moves the issue's milestone M1 into a milestones row of that repo.
      { record_kind: "milestone", type: "created", actor_kind: "tmb", data: JSON.stringify({ title: "M1", state: "open", repo_id: projectFolder.id }) },
      { record_kind: "issue", type: "updated", actor_kind: "tmb", data: JSON.stringify({ milestone_id: (upgraded.milestones as { id: string }[])[0]!.id }) },
      // Version 43 gives the issue its status, a task of its is under way, and version 49 that status's category.
      { record_kind: "issue", type: "updated", actor_kind: "tmb", data: JSON.stringify({ status: "in_progress" }) },
      { record_kind: "issue", type: "updated", actor_kind: "tmb", data: JSON.stringify({ status_category: "started" }) },
    ]);
    expect(upgraded.issues).toMatchObject([{ milestone_id: (upgraded.milestones as { id: string }[])[0]!.id }]);
    expect(upgraded.features).toMatchObject([{ repo_id: projectFolder.id }]);
    expect(upgraded.tasks).toMatchObject([{ repo_id: projectFolder.id }]);
    expect(store.listWaivers()).toMatchObject([{ featureId: before.features![0] && (before.features![0] as { id: string }).id, commitSha: "abc1234", reason: "a typo", createdBy: TMB }]);
    peek((db) => {
      expect(db.query("SELECT DISTINCT actor_source FROM events ORDER BY actor_source").all()).toEqual([{ actor_source: null }, { actor_source: "upgrade" }]);
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    });
    store.rebuildProjections();
    expect(peek(everything)).toEqual(upgraded);

    const fresh = openStore(path.join(dir, "fresh.db"), { create: true });
    if (!fresh.ok) throw fresh.error;
    fresh.store.close();
    const shape = (file: string) => {
      const db = new Database(file, { readonly: true });
      try {
        return db.query("SELECT type, name, sql FROM sqlite_master ORDER BY name").all();
      } finally {
        db.close();
      }
    };
    expect(shape(dbPath)).toEqual(shape(path.join(dir, "fresh.db")));
  });

  test("the links still hold after the upgrade: a row that points at nothing is refused", () => {
    version11Database();
    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    store = result.store;
    expect(() => store!.appendComment(HUMAN, { issueId: newId(), kind: "note", body: "orphan" })).toThrow(/FOREIGN KEY/);
  });

  test("the schema checks shape only: a value off today's lists is a row, not a reshaped table", () => {
    open();
    const db = new Database(dbPath);
    try {
      db.run("PRAGMA foreign_keys = ON");
      const by = JSON.stringify(HUMAN);
      db.query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, 'milestone', ?, 'created', '{}', 'agent', 'architect', 'h', ?)").run(newId(), newId(), at);
      const issue = newId();
      const repo = newId();
      db.query("INSERT INTO repos (id, path, created_by, created_at) VALUES (?, '.', ?, ?)").run(repo, by, at);
      db.query("INSERT INTO issues (id, title, state, repo_id, created_by, created_at, updated_at) VALUES (?, 't', 'triaged', ?, ?, ?, ?)").run(issue, repo, by, at, at);
      db.query("INSERT INTO comments (id, issue_id, kind, body, created_by, created_at) VALUES (?, ?, 'comment', 'b', ?, ?)").run(newId(), issue, by, at);
      db.query("INSERT INTO runs (id, role, started_at, created_by, created_at) VALUES (?, 'architect', ?, ?, ?)").run(newId(), at, by, at);
      db.query("INSERT INTO gate_decisions (id, event, decision, reason, created_by, created_at, updated_at) VALUES (?, '{}', 'ask', 'r', ?, ?, ?)").run(newId(), by, at, at);
      // Shape still holds: which actor columns go together, JSON, and text that is not blank.
      const actorRow = (kind: string, role: string | null, host: string | null, source: string | null) =>
        db.query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, 'issue', ?, 'created', '{}', ?, ?, ?, ?, ?)").run(newId(), newId(), kind, role, host, source, at);
      expect(() => actorRow("tmb", null, null, null)).toThrow(/CHECK/);
      expect(() => actorRow("tmb", null, "h", "syncer")).toThrow(/CHECK/);
      expect(() => actorRow("human", null, null, "syncer")).toThrow(/CHECK/);
      expect(() => actorRow("agent", "worker", "h", "syncer")).toThrow(/CHECK/);
      expect(() => actorRow("agent", "worker", null, null)).toThrow(/CHECK/);
      expect(() => actorRow("robot", null, null, null)).toThrow(/CHECK/);
      expect(() => db.query("INSERT INTO issues (id, title, created_by, created_at, updated_at) VALUES (?, ' ', ?, ?, ?)").run(newId(), by, at, at)).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });

  test("the engine refuses a value that is not on its list, and stores nothing", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "goal" });
    const events = () => peek((db) => db.query("SELECT count(*) AS n FROM events").get());
    const before = events();
    expect(() => s.updateIssue(HUMAN, issueId, { state: "triaged" as never })).toThrow(ValueError);
    expect(() => s.appendComment(HUMAN, { issueId, kind: "comment" as never, body: "b" })).toThrow(ValueError);
    expect(() => s.appendRun(PLANNER, { role: "architect" as never })).toThrow(ValueError);
    expect(() => s.appendReview(PLANNER, { verdict: "pass", commitSha: "abc1234" })).toThrow(ValueError);
    expect(() => s.appendGateDecision(PLANNER, { event: "{}", decision: "ask" as never, reason: "r" })).toThrow(ValueError);
    expect(() => s.createIssue({ kind: "agent", role: "Architect", host: "h" } as unknown as Actor, { title: "t" })).toThrow(ActorError);
    expect(events()).toEqual(before);
  });

  test("tmb writes as itself, named by its source, and its actor survives a rebuild", () => {
    const s = open();
    const issueId = s.createIssue(TMB, { title: "made by an upgrade" });
    s.updateIssue({ kind: "tmb", source: "syncer" }, issueId, { state: "closed" });
    expect(s.history(issueId).map((event) => event.actor)).toEqual([TMB, { kind: "tmb", source: "syncer" }]);
    expect(s.getIssue(issueId)?.createdBy).toEqual(TMB);
    peek((db) => {
      // The project folder's repo row the first issue made, then the issue's own events (trustmybot/tmb#466).
      expect(db.query("SELECT actor_kind, actor_role, actor_host, actor_source FROM events ORDER BY id").all()).toEqual([
        { actor_kind: "tmb", actor_role: null, actor_host: null, actor_source: "upgrade" },
        { actor_kind: "tmb", actor_role: null, actor_host: null, actor_source: "upgrade" },
        { actor_kind: "tmb", actor_role: null, actor_host: null, actor_source: "syncer" },
      ]);
    });
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("a tmb actor with no source, an unknown one, or a role is refused; one from outside the engine always is", () => {
    const s = open();
    expect(() => s.createIssue({ kind: "tmb" } as unknown as Actor, { title: "t" })).toThrow(ActorError);
    expect(() => s.createIssue({ kind: "tmb", source: "cron" } as unknown as Actor, { title: "t" })).toThrow(ActorError);
    expect(() => s.createIssue({ kind: "tmb", source: "syncer", role: "worker" } as unknown as Actor, { title: "t" })).toThrow(ActorError);
    expect(() => s.createIssue({ kind: "human", source: "syncer" } as unknown as Actor, { title: "t" })).toThrow(ActorError);
    expect(() => assertActor({ kind: "tmb", source: "syncer" })).toThrow(/only tmb's own code/);
    expect(peek((db) => db.query("SELECT count(*) AS n FROM events").get())).toEqual({ n: 0 });
  });
});
