// The audit trail's upgrade: each entry moves to its own table (trustmybot/tmb#408).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import path from "node:path";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Actor, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { tiedProgram } from "../../../../src/engine/record/program-tie.ts";
import { branchingStrategyChosenVia } from "../../../../src/engine/workspace/branching-strategy-choice.ts";
import { HUMAN, PLANNER, dbPath, dir, openTestStore, peek, snapshot, useStoreFixture, EVENTS_SQL, NOT_STATUS_UPGRADE } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

describe("the audit trail goes; each entry moves to its own table (trustmybot/tmb#408)", () => {
  const at = (n: number) => `2026-11-0${1 + Math.floor(n / 10)}T00:00:${String(n % 60).padStart(2, "0")}.000Z`;

  /**
   * Leaves a version-12 database as tmb at version 12 wrote it: a task, a feature branch, a review
   * of each, and one audit entry of every kind tmb wrote, each as its event and its row.
   */
  function version12Database() {
    const old = new Database(dbPath, { create: true });
    for (const step of SCHEMA_STEPS.slice(0, 12)) runStep(old, step);
    old.run("PRAGMA user_version = 12");
    const human = JSON.stringify(HUMAN);
    const planner = JSON.stringify(PLANNER);
    const event = (kind: string, id: string, actor: Actor, data: Record<string, unknown>, when: string) => {
      const agent = actor.kind === "agent" ? actor : null;
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, 'created', ?, ?, ?, ?, ?)")
        .run(newId(), kind, id, JSON.stringify(data), actor.kind, agent?.role ?? null, agent?.host ?? null, when);
    };
    const [issue, feature, task, taskReview, featureReview] = [newId(), newId(), newId(), newId(), newId()];
    event("issue", issue, HUMAN, { title: "goal", body: "", milestone: null }, at(0));
    old.query("INSERT INTO issues (id, title, body, created_by, created_at, updated_at) VALUES (?, 'goal', '', ?, ?, ?)").run(issue, human, at(0), at(0));
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, 'goal', '')").run(issue, issue);
    event("feature", feature, PLANNER, { name: "feat/x", base_branch: "main", base_commit: "b0", repo: null }, at(0));
    old.query("INSERT INTO features (id, name, base_branch, base_commit, state, created_by, created_at, updated_at) VALUES (?, 'feat/x', 'main', 'b0', 'open', ?, ?, ?)").run(feature, planner, at(0), at(0));
    event("task", task, PLANNER, { issue_id: issue, title: "t", spec: "", state: "closed", commit_sha: "c1" }, at(0));
    old.query("INSERT INTO tasks (id, issue_id, title, spec, state, commit_sha, created_by, created_at, updated_at) VALUES (?, ?, 't', '', 'closed', 'c1', ?, ?, ?)").run(task, issue, planner, at(0), at(0));
    const review = (id: string, kind: string, target: string, commit: string, featureId: string | null) => {
      event("review", id, PLANNER, { target_kind: kind, target, verdict: "pass", findings: [{ id: "F1" }], feature_id: featureId, commit_sha: commit, run_id: null }, at(0));
      old
        .query("INSERT INTO reviews (id, target_kind, target, verdict, findings, feature_id, commit_sha, created_by, created_at) VALUES (?, ?, ?, 'pass', '[{\"id\":\"F1\"}]', ?, ?, ?, ?)")
        .run(id, kind, target, featureId, commit, planner, at(0));
    };
    review(taskReview, "commit", task, "c1", null);
    review(featureReview, "branch", "feat/x", "f1", feature);

    const entries: { id: string; what: string; detail: unknown; by: Actor }[] = [];
    const audit = (what: string, detail: unknown, by: Actor = HUMAN): string => {
      const id = newId();
      const text = typeof detail === "string" ? detail : JSON.stringify(detail);
      const when = at(entries.length + 1);
      event("audit", id, by, { what, detail: text }, when);
      old.query("INSERT INTO audit (id, what, detail, created_by, created_at) VALUES (?, ?, ?, ?, ?)").run(id, what, text, JSON.stringify(by), when);
      entries.push({ id, what, detail, by });
      return id;
    };
    const tie = { program: "tmb", version: "1.0.0", command: ["/bin/tmb"] };
    audit("setting:base_branch", '"main"');
    audit("setting:review_mode", '"agile"');
    audit("review_mode_chosen", "onboard");
    audit("review_mode_chosen", "planner", PLANNER);
    audit("setting:repos", { web: { base_branch: "main" } });
    audit("repo_review_mode_chosen", { repo: "web", review_mode: "truest", via: "planner" }, PLANNER);
    audit("program", tie);
    audit("tmb-moved", { program: "tmb", from: "/old/tmb", to: "/new/tmb" });
    audit("host-refresh", { program: "tmb", from: "1.0.0", to: "1.1.0", hosts: ["claude-code"], changed: [".claude/agents/worker.md"] });
    audit("task_waiver", { task_id: task, commit: "c2", reason: "a typo" });
    audit("waiver", { feature_id: feature, feature: "feat/x", commit: "f2", reason: "docs only" });
    audit("review_carry", { task_id: task, from: "c1", to: "c3", onto: "main" }, PLANNER);
    audit("review_carry", { task_id: task, from: "c2", to: "c4", onto: "main" }, PLANNER);
    const uncovered = audit("review_carry", { task_id: task, from: "c9", to: "c5", onto: "main" }, PLANNER);
    const mark = audit("review_mark", { commit: "c1", state: "success", description: "Passed: reviewed", sent: false }, PLANNER);
    audit("review_mark_sent", { mark_id: mark }, PLANNER);
    audit("review_mark", { commit: "f2", state: "success", description: "Passed: review waived", sent: true });
    const unmatched = audit("review_mark", { commit: "nowhere", state: "failure", description: "Failed: changes needed", sent: true }, PLANNER);
    audit("feature_update", { feature_id: feature, feature: "feat/x", base: "b1", from: "f1", to: "f3", how: "merged" }, PLANNER);
    audit("feedback", { route: "issue", url: "https://github.com/trustmybot/tmb/issues/9", title: "a bug" }, PLANNER);
    audit("feedback", { route: "form", opened: true, title: "an idea" }, PLANNER);
    audit("migration.plugin", { repo: "web", into: null, ids: { tasks: {} }, schemaVersion: 3 });
    const unknown = audit("setup", "host claude-code installed");
    old.close();
    return { issue, feature, task, taskReview, featureReview, entries, tie, leftBehind: [uncovered, unmatched, unknown] };
  }

  function shape(file: string): unknown[] {
    const db = new Database(file, { readonly: true });
    try {
      return db.query("SELECT type, name, sql FROM sqlite_master ORDER BY name").all();
    } finally {
      db.close();
    }
  }

  test("an upgraded database has a new one's shape, no audit table, and every old event as it was", () => {
    version12Database();
    const oldEvents = peek((db) => db.query(EVENTS_SQL).all());
    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    store = result.store;
    const fresh = openStore(path.join(dir, "fresh.db"), { create: true });
    if (!fresh.ok) throw fresh.error;
    fresh.store.close();
    expect(shape(dbPath)).toEqual(shape(path.join(dir, "fresh.db")));
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 44 });
      expect(db.query("SELECT name FROM sqlite_master WHERE name = 'audit'").all()).toEqual([]);
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      const all = db.query(EVENTS_SQL).all();
      // Version 16 gives every event a remote account and version 23 a session, empty on the ones before each.
      expect(all.slice(0, oldEvents.length)).toEqual(oldEvents.map((event) => ({ ...(event as object), actor_remote: null, actor_session: null })));
    });
  });

  test("no fact is lost: each entry is a new event by tmb's upgrade naming it, but the three that match nothing", () => {
    const seeded = version12Database();
    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    store = result.store;
    const moved = peek(
      (db) =>
        db.query(`SELECT record_kind, data, actor_kind, actor_source, at FROM events WHERE actor_source = 'upgrade' AND ${NOT_STATUS_UPGRADE} ORDER BY id`).all() as {
          record_kind: string;
          data: string;
          actor_kind: string;
          at: string;
        }[],
    );
    expect(moved.every((event) => event.actor_kind === "tmb")).toBe(true);
    const named = new Set(moved.flatMap((event) => {
      const data = JSON.parse(event.data) as { audit_id?: string; chosen_audit_id?: string };
      return [data.audit_id, data.chosen_audit_id].filter((id): id is string => id !== undefined);
    }));
    expect(seeded.entries.map((entry) => entry.id).filter((id) => !named.has(id))).toEqual(seeded.leftBehind);
    // Each new event keeps the time of the entry it moves.
    const times = new Map(seeded.entries.map((entry, n) => [entry.id, at(n + 1)]));
    for (const event of moved) {
      const data = JSON.parse(event.data) as { audit_id?: string; repo_id?: string; task_id?: string };
      // Version 18 and 19 events set repo_id, and version 24's a review's task, and move no entry.
      if (event.record_kind === "repo" || data.repo_id !== undefined || (event.record_kind === "review" && data.audit_id === undefined)) continue;
      if (event.record_kind !== "feature") expect(event.at).toBe(times.get(data.audit_id!)!);
    }
  });

  test("the rows say what the entries said, and the gates read them", () => {
    const seeded = version12Database();
    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    store = result.store;
    const s = store;
    const TMB: Actor = { kind: "tmb", source: "upgrade" };

    // Settings: the value in force is the newest that set one; the mode's change names how it was chosen.
    expect(s.newestSettingChange("base_branch", null, true)).toMatchObject({ oldValue: null, newValue: '"main"', createdBy: TMB });
    expect(s.listSettingChanges("review_mode").map((c) => [c.repo, c.oldValue, c.newValue, c.how])).toEqual([
      [null, null, '"agile"', "onboard"],
      [null, null, null, "planner"],
      ["web", null, '"truest"', "planner"],
    ]);
    expect(s.newestSettingChange("review_mode", null, true)!.newValue).toBe('"agile"');
    expect(branchingStrategyChosenVia(s)).toBe("planner");

    // The program tie: wired, moved with the tie unchanged, then refreshed to the new version.
    const program = s.listSettingChanges("program");
    expect(program.map((c) => c.newValue && JSON.parse(c.newValue))).toEqual([seeded.tie, seeded.tie, { ...seeded.tie, version: "1.1.0" }]);
    expect(tiedProgram(s)).toEqual({ ...seeded.tie, version: "1.1.0" });
    expect(s.history(program[2]!.id)[0]!.data).toMatchObject({ refresh: { from: "1.0.0", to: "1.1.0", hosts: ["claude-code"] } });

    // Waivers and carries: a carried review copies its verdict; a carry only a waiver covered is a carried waiver.
    const waivers = s.listWaivers();
    expect(waivers.map((w) => [w.taskId, w.featureId, w.commitSha, w.reason, w.carriedFrom])).toEqual([
      [seeded.task, null, "c2", "a typo", null],
      [null, seeded.feature, "f2", "docs only", null],
      [seeded.task, null, "c4", "a typo", waivers[0]!.id],
    ]);
    expect(waivers[2]!.createdBy).toEqual(TMB);
    const carried = peek((db) => db.query("SELECT task_id, feature_id, verdict, findings, commit_sha, carried_from FROM reviews WHERE carried_from IS NOT NULL").all());
    expect(carried).toEqual([{ task_id: seeded.task, feature_id: null, verdict: "pass", findings: '[{"id":"F1"}]', commit_sha: "c3", carried_from: seeded.taskReview }]);

    // Marks: each names its task or feature branch; the one sent later is sent.
    expect(s.listReviewMarks().map((m) => [m.taskId, m.featureId, m.commitSha, m.kind, m.state, m.sentAt !== null])).toEqual([
      [seeded.task, null, "c1", "pass", "success", true],
      [null, seeded.feature, "f2", "waiver", "success", true],
    ]);

    // The feature branch knows the base it merged; reports and imports keep their rows.
    expect(s.findFeature("feat/x")).toMatchObject({ baseMergedCommit: "b1" });
    expect(s.listFeedbackReports().map((r) => [r.route, r.url])).toEqual([
      ["issue", "https://github.com/trustmybot/tmb/issues/9"],
      ["form", null],
    ]);
    expect(s.listImports("plugin")).toMatchObject([{ repo: "web", detail: { repo: "web", schemaVersion: 3 } }]);

    // A rebuild from the events alone gives the same rows.
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });
});

describe("the freeze in force (trustmybot/tmb#64)", () => {
  test("activeFreeze is null until a freeze is recorded, names who, when and why while it is in force, and is null again once it is lifted", () => {
    store = openTestStore();
    const s = store;
    expect(s.activeFreeze()).toBeNull();

    const id = s.recordFreeze(HUMAN, { reason: "the release is out" });
    const active = s.activeFreeze();
    expect(active).toEqual({ id, reason: "the release is out", createdBy: HUMAN, createdAt: expect.any(String) });
    expect(Number.isNaN(Date.parse(active!.createdAt))).toBe(false);

    s.liftFreeze(HUMAN, id, "2026-12-01T10:00:00.000Z");
    expect(s.activeFreeze()).toBeNull();
    expect(peek((db) => db.query("SELECT lifted_by, lifted_at FROM freezes WHERE id = ?").get(id))).toEqual({ lifted_by: JSON.stringify(HUMAN), lifted_at: "2026-12-01T10:00:00.000Z" });

    // A later freeze is the one in force; the lifted one stays in the record.
    const next = s.recordFreeze(HUMAN, { reason: "again" });
    expect(s.activeFreeze()?.id).toBe(next);
    expect(peek((db) => db.query("SELECT COUNT(*) AS n FROM freezes").get())).toEqual({ n: 2 });
  });
});
