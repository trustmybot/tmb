// Schema version 29 (trustmybot/tmb#468): what a project adds to its team is an `extensions` row, one
// per (kind, name, source), and a run whose runner is an installed agent extension names it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decide, openProjectStore } from "../../../../src/engine/index.ts";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { SCHEMA_VERSION, type Store, ValueError, openStore } from "../../../../src/engine/record/index.ts";
import { assertValues } from "../../../../src/engine/record/projections.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { HUMAN, PLANNER, WORKER, dbPath, openTestStore, peek, snapshot, useStoreFixture, EVENTS_SQL } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;

/** Rebuilds the projections from the events and expects every table, and the search index, as it was. */
function expectRebuildEqual(s: Store): void {
  const before = peek(snapshot);
  s.rebuildProjections();
  expect(peek(snapshot)).toEqual(before);
}

const eventCount = (): number => peek((db) => (db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n);

describe("an upgrade from v28 (trustmybot/tmb#468)", () => {
  test("adds an empty extensions table and runs.extension_id NULL on every run, writes no event, leaves no broken link, and a rebuild gives the same rows", () => {
    const old = new Database(dbPath, { create: true });
    old.run("PRAGMA foreign_keys = ON");
    for (const step of SCHEMA_STEPS.slice(0, 28)) runStep(old, step);
    old.run("PRAGMA user_version = 28");
    const by = JSON.stringify(PLANNER);
    const event = (kind: string, id: string, type: string, data: Record<string, unknown>, when: string) =>
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, ?, ?, 'agent', 'planner', 'host-a', ?)")
        .run(newId(), kind, id, type, JSON.stringify(data), when);
    for (const [n, runner] of [[1, "worker"], [2, null]] as const) {
      const id = newId();
      event("run", id, "created", { task_id: null, role: "worker", started_at: at(n), ended_at: null, outcome: null, cost: null, feature_id: null, ...(runner === null ? {} : { runner }) }, at(n));
      old.query("INSERT INTO runs (id, role, started_at, runner, created_by, created_at) VALUES (?, 'worker', ?, ?, ?, ?)").run(id, at(n), runner, by, at(n));
    }
    const oldRuns = old.query("SELECT * FROM runs ORDER BY id").all() as Record<string, unknown>[];
    const oldEvents = old.query(EVENTS_SQL).all();
    old.close();

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      expect(db.query("SELECT * FROM extensions").all()).toEqual([]);
      expect(db.query("SELECT * FROM runs ORDER BY id").all()).toEqual(oldRuns.map((row) => ({ ...row, extension_id: null, requested_model: null, amount: null, effort_source: null })));
      expect(db.query(EVENTS_SQL).all()).toEqual(oldEvents);
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    });
    expect(s.listExtensions()).toEqual([]);
    expectRebuildEqual(s);
  });
});

describe("an install is one row per (kind, name, source) (trustmybot/tmb#468)", () => {
  test("an install records an installed row with its attachments, and a broken one when its wiring failed", () => {
    const s = (store = openTestStore());
    const agent = s.recordExtensionInstall({ kind: "agent", name: "designer", source: null, attachments: [{ role: "worker", wired: ".claude/agents/designer.md" }] }, HUMAN);
    expect(agent).toMatchObject({ kind: "agent", name: "designer", source: null, state: "installed", attachments: [{ role: "worker", wired: ".claude/agents/designer.md" }], createdBy: HUMAN });
    const skill = s.recordExtensionInstall({ kind: "skill", name: "lint-fix", source: "github.com/acme/skills@1.2.0", broken: true }, PLANNER);
    expect(skill).toMatchObject({ state: "broken", attachments: [], source: "github.com/acme/skills@1.2.0" });
    expect(s.getExtension(agent.id)).toEqual(agent);
    expect(s.findExtension("agent", "designer", null)).toEqual(agent);
    expect(s.findExtension("skill", "lint-fix", "github.com/acme/skills@1.2.0")?.id).toBe(skill.id);
    expect(s.findExtension("skill", "lint-fix", null)).toBeNull();
    expect(s.getExtension(newId())).toBeNull();
    expectRebuildEqual(s);
  });

  test("a second install of an installed row returns it and writes no event", () => {
    const s = (store = openTestStore());
    const first = s.recordExtensionInstall({ kind: "agent", name: "designer", source: null, attachments: [{ role: "worker" }] }, HUMAN);
    const events = eventCount();
    const second = s.recordExtensionInstall({ kind: "agent", name: "designer", source: null, attachments: [] }, PLANNER);
    expect(second).toEqual(first);
    expect(eventCount()).toBe(events);
    expect(s.listExtensions()).toHaveLength(1);
  });

  test("an install of a broken or removed row sets its state and attachments again on the same row", () => {
    const s = (store = openTestStore());
    const broken = s.recordExtensionInstall({ kind: "tool_server", name: "db", source: "npm:db-mcp@2", broken: true }, HUMAN);
    const fixed = s.recordExtensionInstall({ kind: "tool_server", name: "db", source: "npm:db-mcp@2", attachments: [{ role: "planner" }] }, HUMAN);
    expect(fixed).toMatchObject({ id: broken.id, state: "installed", attachments: [{ role: "planner" }] });
    s.markExtensionRemoved(fixed.id, HUMAN);
    const again = s.recordExtensionInstall({ kind: "tool_server", name: "db", source: "npm:db-mcp@2", attachments: [{ role: "worker" }], broken: true }, HUMAN);
    expect(again).toMatchObject({ id: broken.id, state: "broken", attachments: [{ role: "worker" }] });
    expect(s.listExtensions()).toHaveLength(1);
    expectRebuildEqual(s);
  });

  test("a NULL source is one value: one row per (kind, name) written in the project, in the store and in the table", () => {
    const s = (store = openTestStore());
    const local = s.recordExtensionInstall({ kind: "host_plugin", name: "theme", source: null }, HUMAN);
    expect(s.recordExtensionInstall({ kind: "host_plugin", name: "theme", source: null }, HUMAN).id).toBe(local.id);
    // The same name from a published source, or of another kind, is another row.
    const published = s.recordExtensionInstall({ kind: "host_plugin", name: "theme", source: "market:theme@1" }, HUMAN);
    const skill = s.recordExtensionInstall({ kind: "skill", name: "theme", source: null }, HUMAN);
    expect(new Set([local.id, published.id, skill.id]).size).toBe(3);
    // The table refuses a second NULL-source row of one (kind, name) written past the store.
    const db = new Database(dbPath);
    try {
      expect(() =>
        db.query("INSERT INTO extensions (id, kind, name, source, state, created_by, created_at, updated_at) VALUES (?, 'host_plugin', 'theme', NULL, 'installed', '{}', ?, ?)").run(newId(), at(1), at(1)),
      ).toThrow(/UNIQUE/);
    } finally {
      db.close();
    }
  });

  test("an uninstall keeps the row as removed, and a second uninstall writes nothing", () => {
    const s = (store = openTestStore());
    const agent = s.recordExtensionInstall({ kind: "agent", name: "designer", source: null }, HUMAN);
    s.markExtensionRemoved(agent.id, HUMAN);
    expect(s.getExtension(agent.id)).toMatchObject({ id: agent.id, state: "removed", name: "designer" });
    const events = eventCount();
    s.markExtensionRemoved(agent.id, HUMAN);
    expect(eventCount()).toBe(events);
    expect(s.listExtensions({ state: "removed" }).map((e) => e.id)).toEqual([agent.id]);
    expect(() => s.markExtensionRemoved(newId(), HUMAN)).toThrow(ValueError);
  });

  test("marking broken keeps its detail in the event only, and a broken row stays as it is", () => {
    const s = (store = openTestStore());
    const agent = s.recordExtensionInstall({ kind: "agent", name: "designer", source: null }, HUMAN);
    s.markExtensionBroken(agent.id, "the agent file is missing", PLANNER);
    expect(s.getExtension(agent.id)!.state).toBe("broken");
    expect(s.history(agent.id).at(-1)!.data).toEqual({ detail: "the agent file is missing", state: "broken" });
    const events = eventCount();
    s.markExtensionBroken(agent.id, undefined, PLANNER);
    expect(eventCount()).toBe(events);
    expect(() => s.markExtensionBroken(newId(), null, PLANNER)).toThrow(ValueError);
    expectRebuildEqual(s);
  });

  test("replaces an extension's attachments; the same ones write nothing, and an unknown id or bad attachments is refused", () => {
    const s = (store = openTestStore());
    const skill = s.recordExtensionInstall({ kind: "skill", name: "tidy-css", source: "project", attachments: [{ roles: ["worker"] }] }, HUMAN);
    s.setExtensionAttachments(skill.id, [{ roles: ["planner", "reviewer"] }], HUMAN);
    expect(s.getExtension(skill.id)).toMatchObject({ state: "installed", attachments: [{ roles: ["planner", "reviewer"] }] });
    expect(s.history(skill.id).at(-1)!.data).toEqual({ attachments: [{ roles: ["planner", "reviewer"] }] });
    const events = eventCount();
    s.setExtensionAttachments(skill.id, [{ roles: ["planner", "reviewer"] }], HUMAN);
    expect(eventCount()).toBe(events);
    expect(() => s.setExtensionAttachments(newId(), [], HUMAN)).toThrow(ValueError);
    expect(() => s.setExtensionAttachments(skill.id, { roles: [] } as unknown as unknown[], HUMAN)).toThrow(ValueError);
    expect(eventCount()).toBe(events);
    expectRebuildEqual(s);
  });

  test("lists by kind, by state or both, oldest first", () => {
    const s = (store = openTestStore());
    const a = s.recordExtensionInstall({ kind: "agent", name: "a", source: null }, HUMAN);
    const b = s.recordExtensionInstall({ kind: "skill", name: "b", source: null, broken: true }, HUMAN);
    const c = s.recordExtensionInstall({ kind: "agent", name: "c", source: null, broken: true }, HUMAN);
    expect(s.listExtensions().map((e) => e.id)).toEqual([a.id, b.id, c.id]);
    expect(s.listExtensions({ kind: "agent" }).map((e) => e.id)).toEqual([a.id, c.id]);
    expect(s.listExtensions({ state: "broken" }).map((e) => e.id)).toEqual([b.id, c.id]);
    expect(s.listExtensions({ kind: "agent", state: "broken" }).map((e) => e.id)).toEqual([c.id]);
  });

  test("a bad kind, state, name, source or attachments is refused and writes nothing", () => {
    const s = (store = openTestStore());
    const bad: unknown[] = [
      { kind: "plugin", name: "x", source: null },
      { kind: "agent", name: " ", source: null },
      { kind: "agent", name: "x", source: "" },
      { kind: "agent", name: "x", source: null, attachments: { role: "worker" } },
      { kind: "agent", name: "x", source: null, attachments: "[]" },
      { kind: "agent", name: "x", source: null, attachments: [() => 1] },
      { kind: "agent", name: "x", source: null, attachments: [Number.NaN] },
    ];
    for (const install of bad) expect(() => s.recordExtensionInstall(install as never, HUMAN)).toThrow(ValueError);
    expect(() => s.listExtensions({ state: "gone" as never })).toThrow(ValueError);
    expect(() => s.listExtensions({ kind: "plugin" as never })).toThrow(ValueError);
    expect(eventCount()).toBe(0);
    // A kind or state off its list is refused where every event is written.
    expect(() => assertValues("extension", { state: "gone" }, HUMAN)).toThrow(ValueError);
    expect(() => assertValues("extension", { kind: "plugin" }, HUMAN)).toThrow(ValueError);
    expect(() => assertValues("extension", { kind: "agent", state: "installed" }, HUMAN)).not.toThrow();
  });
});

describe("a run names the installed agent extension that ran it (trustmybot/tmb#468)", () => {
  test("a run whose runner is an installed agent extension records its id; a shipped role's, a removed one's and another kind's do not; a rebuild keeps it", () => {
    const s = (store = openTestStore());
    const agent = s.recordExtensionInstall({ kind: "agent", name: "designer", source: null }, HUMAN);
    s.recordExtensionInstall({ kind: "skill", name: "lint-fix", source: null }, HUMAN);
    // An agent extension that takes a shipped role's name never claims that role's runs.
    s.recordExtensionInstall({ kind: "agent", name: "worker", source: null }, HUMAN);
    const ran = s.appendRun(WORKER, { role: "worker", runner: "designer" });
    expect(s.getRun(ran)!.extensionId).toBe(agent.id);
    expect(s.getRun(s.appendRun(WORKER, { role: "worker", runner: "worker" }))!.extensionId).toBeNull();
    expect(s.getRun(s.appendRun(WORKER, { role: "worker" }))!.extensionId).toBeNull();
    expect(s.getRun(s.appendRun(WORKER, { role: "worker", runner: "lint-fix" }))!.extensionId).toBeNull();
    s.markExtensionRemoved(agent.id, HUMAN);
    expect(s.getRun(s.appendRun(WORKER, { role: "worker", runner: "designer" }))!.extensionId).toBeNull();
    // The earlier run still names the removed row.
    expect(s.getRun(ran)!.extensionId).toBe(agent.id);
    expectRebuildEqual(s);
  });
});

/** A project folder of its own, for the tests that go through the gate. */
let project: string;
const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-extensions-")));
  delete process.env.CLAUDE_PROJECT_DIR;
});
afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
});

function withProject<T>(use: (s: Store) => T, create = false): T {
  const opened = openProjectStore(project, { create });
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

describe("a run the gate opens (trustmybot/tmb#468)", () => {
  test("a worker started as an installed agent extension names it; one started as the shipped worker names none", () => {
    const { taskId, agentId } = withProject((s) => {
      const agent = s.recordExtensionInstall({ kind: "agent", name: "designer", source: null }, HUMAN);
      const worktree = mkdtempSync(path.join(project, "wt-"));
      return { agentId: agent.id, taskId: s.appendTask(PLANNER, { issueId: s.createIssue(PLANNER, { title: "Goal" }), title: "Work", spec: "{}", state: "in_progress", worktree }) };
    }, true);
    decide({ type: "before-agent-start", projectDir: project, host: "host-a", role: "worker", runner: "designer", action: `task_id=${taskId}` });
    withProject((s) => expect(s.listTaskRuns(taskId)[0]).toMatchObject({ runner: "designer", extensionId: agentId }));
    decide({ type: "before-agent-start", projectDir: project, host: "host-a", role: "worker", runner: "worker", action: `task_id=${taskId}` });
    withProject((s) => {
      const runs = s.listTaskRuns(taskId);
      expect(runs.find((run) => run.runner === "worker")).toMatchObject({ extensionId: null });
    });
  });
});
