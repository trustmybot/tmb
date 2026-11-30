// A repos row for every repo at init, and setting changes and imports name their repo by repo_id (trustmybot/tmb#466).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter } from "../../../../src/adapters/index.ts";
import { runInit } from "../../../../src/cli/commands/setup.ts";
import { openProjectStore, projectDbPath, TMB_EVENT_TYPES } from "../../../../src/engine/index.ts";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Store, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { git } from "../../../lib/git.ts";
import { HUMAN, PLANNER, dbPath, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const at = (n: number) => `2026-11-01T00:00:0${n}.000Z`;

describe("setting changes and imports name their repo by repo_id (trustmybot/tmb#466)", () => {
  /**
   * Leaves a version-18 database as tmb at version 18 wrote it: a repos row for `web` already made,
   * setting changes of the project, of `web` and of `api`, and imports of `app` and of no repo.
   */
  function version18Database() {
    const old = new Database(dbPath, { create: true });
    for (const step of SCHEMA_STEPS.slice(0, 18)) runStep(old, step);
    old.run("PRAGMA user_version = 18");
    const planner = JSON.stringify(PLANNER);
    const event = (kind: string, id: string, data: Record<string, unknown>, when: string) =>
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, 'created', ?, 'agent', 'planner', 'host-a', ?)")
        .run(newId(), kind, id, JSON.stringify(data), when);
    const web = newId();
    event("repo", web, { path: "web" }, at(0));
    old.query("INSERT INTO repos (id, path, created_by, created_at) VALUES (?, 'web', ?, ?)").run(web, planner, at(0));
    const settings: Record<string, string> = {};
    for (const [n, key, repo, value] of [
      [1, "base_branch", null, '"main"'],
      [2, "review_mode", "web", '"truest"'],
      [3, "review_mode", "api", '"agile"'],
    ] as const) {
      const id = newId();
      event("setting_change", id, { key, repo, old_value: null, new_value: value, how: null }, at(n));
      old
        .query("INSERT INTO setting_changes (id, key, repo, old_value, new_value, how, created_by, created_at) VALUES (?, ?, ?, NULL, ?, NULL, ?, ?)")
        .run(id, key, repo, value, planner, at(n));
      settings[`${key}:${repo}`] = id;
    }
    const imports: Record<string, string> = {};
    for (const [n, repo] of [[4, "app"], [5, null]] as const) {
      const id = newId();
      const detail = { repo };
      event("import", id, { source: "plugin", repo, detail }, at(n));
      old.query("INSERT INTO imports (id, source, repo, detail, created_by, created_at) VALUES (?, 'plugin', ?, ?, ?, ?)").run(id, repo, JSON.stringify(detail), planner, at(n));
      imports[String(repo)] = id;
    }
    old.close();
    return { web, settings, imports };
  }

  test("an upgrade from v18 keeps every row, each pointing at its repo's row, and a rebuild from events gives the same rows", () => {
    const ids = version18Database();
    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    store = result.store;

    const pathOf = peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 21 });
      for (const table of ["setting_changes", "imports"]) {
        const columns = (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name);
        expect(columns).toContain("repo_id");
        expect(columns).not.toContain("repo");
        expect(db.query(`PRAGMA foreign_key_list(${table})`).all()).toContainEqual(expect.objectContaining({ table: "repos", from: "repo_id", to: "id" }));
      }
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      expect((db.query("SELECT count(*) AS n FROM setting_changes").get() as { n: number }).n).toBe(3);
      expect((db.query("SELECT count(*) AS n FROM imports").get() as { n: number }).n).toBe(2);
      // `web` keeps the row it had; `api` and `app` get one each; no row stands for "no repo".
      expect(db.query("SELECT path FROM repos ORDER BY path").all()).toEqual([{ path: "api" }, { path: "app" }, { path: "web" }]);
      expect(db.query("SELECT id FROM repos WHERE path = 'web'").get()).toEqual({ id: ids.web });
      const rows = db
        .query("SELECT t.id, r.path FROM (SELECT id, repo_id FROM setting_changes UNION ALL SELECT id, repo_id FROM imports) t LEFT JOIN repos r ON r.id = t.repo_id")
        .all() as { id: string; path: string | null }[];
      return Object.fromEntries(rows.map((row) => [row.id, row.path]));
    });
    expect(pathOf).toEqual({
      [ids.settings["base_branch:null"]!]: null,
      [ids.settings["review_mode:web"]!]: "web",
      [ids.settings["review_mode:api"]!]: "api",
      [ids.imports["app"]!]: "app",
      [ids.imports["null"]!]: null,
    });

    // Readers name the repo as before.
    const s = store;
    expect(s.listSettingChanges().map((change) => [change.key, change.repo, change.newValue])).toEqual([
      ["base_branch", null, '"main"'],
      ["review_mode", "web", '"truest"'],
      ["review_mode", "api", '"agile"'],
    ]);
    expect(s.newestSettingChange("review_mode", "web")?.newValue).toBe('"truest"');
    expect(s.newestSettingChange("review_mode")).toBeNull();
    expect(s.newestSettingChange("base_branch")?.newValue).toBe('"main"');
    expect(s.listImports("plugin").map((entry) => entry.repo)).toEqual(["app", null]);

    // The upgrade's events are tmb's, and a rebuild from every event gives the same rows.
    const upgradeKinds = peek((db) => db.query("SELECT record_kind, type FROM events WHERE actor_source = 'upgrade' AND record_kind IN ('setting_change', 'import', 'repo') ORDER BY id").all());
    // `web`'s change points at the row it had; `api` and `app` get theirs before the row that names them.
    expect(upgradeKinds).toEqual([
      { record_kind: "setting_change", type: "updated" },
      { record_kind: "repo", type: "created" },
      { record_kind: "setting_change", type: "updated" },
      { record_kind: "repo", type: "created" },
      { record_kind: "import", type: "updated" },
    ]);
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("a new setting change and import write repo_id, NULL for none, and read back their repo", () => {
    const s = (store = openTestStore());
    s.recordSettingChange(HUMAN, { key: "review_mode", repo: "web", oldValue: null, newValue: '"truest"' });
    s.recordSettingChange(HUMAN, { key: "review_mode", oldValue: null, newValue: '"agile"' });
    s.recordImport(HUMAN, { source: "plugin", repo: "web", detail: {} });
    s.recordImport(HUMAN, { source: "plugin", detail: {} });
    expect(s.newestSettingChange("review_mode", "web")?.newValue).toBe('"truest"');
    expect(s.newestSettingChange("review_mode")?.newValue).toBe('"agile"');
    expect(s.listImports("plugin").map((entry) => entry.repo)).toEqual(["web", null]);
    peek((db) => {
      const web = (db.query("SELECT id FROM repos WHERE path = 'web'").get() as { id: string }).id;
      expect(db.query("SELECT repo_id FROM setting_changes ORDER BY id").all()).toEqual([{ repo_id: web }, { repo_id: null }]);
      expect(db.query("SELECT repo_id FROM imports ORDER BY id").all()).toEqual([{ repo_id: web }, { repo_id: null }]);
      expect(db.query("SELECT count(*) AS n FROM repos").get()).toEqual({ n: 1 });
    });
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });
});

describe("tmb init makes a repos row for every repo (trustmybot/tmb#466)", () => {
  let workspace: string;
  const output: string[] = [];
  const host: HostAdapter = {
    id: "a",
    name: "Host A",
    command: "host-a",
    reconnectToolServer: "restart Host A",
    limits: { canDenyToolCall: true, modelPerRole: true, namesAgentOnToolCall: true, events: TMB_EVENT_TYPES },
    detect: () => ({ installed: true }),
    setup(projectDir) {
      const opened = openProjectStore(projectDir, { create: true });
      if (!opened.ok) throw opened.error;
      opened.store.close();
      return ["wired a"];
    },
    remove: () => [],
    answerHook: () => "",
  };

  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "tmb-repo-rows-"));
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  function makeRepo(name: string): void {
    const dir = path.join(workspace, name);
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.name", "t");
    git(dir, "config", "user.email", "t@example.com");
    writeFileSync(path.join(dir, "README.md"), `${name}\n`);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", `first in ${name}`);
  }

  const init = () =>
    runInit({ projectDir: workspace, tmbCommand: ["tmb"], adapters: [host], supportedHostIds: ["a"], flags: {}, ask: null, out: (line) => output.push(line) });

  function repoPaths(): string[] {
    const db = new Database(projectDbPath(workspace), { readonly: true });
    try {
      return (db.query("SELECT path FROM repos ORDER BY path").all() as { path: string }[]).map((row) => row.path);
    } finally {
      db.close();
    }
  }

  test("a workspace gets one row per repo and the project folder's, a folder that is no repo none, and a second init adds none", async () => {
    makeRepo("api");
    makeRepo("web");
    mkdirSync(path.join(workspace, "notes"));
    writeFileSync(path.join(workspace, "notes", "todo.md"), "x\n");
    await init();
    expect(repoPaths()).toEqual([".", "api", "web"]);
    await init();
    expect(repoPaths()).toEqual([".", "api", "web"]);
  });

  test("a project of one repo gets the project folder's row", async () => {
    await init();
    expect(repoPaths()).toEqual(["."]);
    await init();
    expect(repoPaths()).toEqual(["."]);
  });
});
