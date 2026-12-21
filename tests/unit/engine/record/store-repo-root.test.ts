// Schema version 40: a repo row keeps its repo's root commit in `root_commit`, NULL on older rows, so a
// renamed repo folder keeps its row; a rename moves the row's path and keeps its id.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Store, openStore, SCHEMA_VERSION } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { HUMAN, PLANNER, dbPath, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const ROOT = "a".repeat(40);
type Column = { name: string; type: string; notnull: number; dflt_value: string | null };
const rootColumn = (db: Database) => (db.query("PRAGMA table_info(repos)").all() as Column[]).find((column) => column.name === "root_commit");
const repoRows = (db: Database) => db.query("SELECT id, path, root_commit FROM repos ORDER BY id").all() as { id: string; path: string; root_commit: string | null }[];

/** A version-39 database holding the repos `.` and `web`, each folded from its event as tmb at version 39 wrote it. */
function version39Database(): { folder: string; web: string } {
  const db = new Database(dbPath, { create: true });
  for (const step of SCHEMA_STEPS.slice(0, 39)) runStep(db, step);
  db.run("PRAGMA user_version = 39");
  const make = (path: string): string => {
    const id = newId();
    db.query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, 'repo', ?, 'created', ?, 'agent', 'planner', 'host-a', ?)").run(
      newId(),
      id,
      JSON.stringify({ path }),
      "2026-12-01T00:00:00.000Z",
    );
    db.query("INSERT INTO repos (id, path, created_by, created_at) VALUES (?, ?, ?, ?)").run(id, path, JSON.stringify(PLANNER), "2026-12-01T00:00:00.000Z");
    return id;
  };
  const ids = { folder: make("."), web: make("web") };
  db.close();
  return ids;
}

function upgrade(): Store {
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  return (store = result.store);
}

/** Rebuilds the projections from the events and expects every table as it was. */
function expectRebuildEqual(s: Store): void {
  const before = peek(snapshot);
  s.rebuildProjections();
  expect(peek(snapshot)).toEqual(before);
}

describe("schema version 40 adds repos.root_commit", () => {
  test("the schema is at version 40", () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(40);
  });

  test("an upgrade from v39 adds a nullable root_commit, NULL on every row it finds, writes no event, and keeps each row's id and path", () => {
    const { folder, web } = version39Database();
    const s = upgrade();
    expect(peek(rootColumn)).toMatchObject({ name: "root_commit", type: "TEXT", notnull: 0, dflt_value: null });
    expect(peek(repoRows)).toEqual(
      [
        { id: folder, path: ".", root_commit: null },
        { id: web, path: "web", root_commit: null },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    );
    expect(peek((db) => db.query("SELECT count(*) AS n FROM events WHERE actor_source = 'upgrade'").get())).toEqual({ n: 0 });
    expectRebuildEqual(s);
  });

  test("a fresh record has the same column", () => {
    store = openTestStore();
    expect(peek(rootColumn)).toMatchObject({ name: "root_commit", type: "TEXT", notnull: 0, dflt_value: null });
  });
});

describe("a repo row's root commit and its rename", () => {
  test("a row takes a root commit once, by an updated event, and keeps it; a rebuild gives the same row", () => {
    const s = (store = openTestStore());
    const id = s.registerRepoRoot(HUMAN, "web", null);
    expect(s.repoRootCommit("web")).toBeNull();
    expect(s.registerRepoRoot(HUMAN, "web", ROOT)).toBe(id);
    expect(s.repoRootCommit("web")).toBe(ROOT);
    s.registerRepoRoot(HUMAN, "web", "b".repeat(40));
    expect(s.repoRootCommit("web")).toBe(ROOT);
    const updates = peek((db) => db.query("SELECT data FROM events WHERE record_kind = 'repo' AND type = 'updated'").all() as { data: string }[]);
    expect(updates.map((row) => JSON.parse(row.data))).toEqual([{ root_commit: ROOT }]);
    expectRebuildEqual(s);
  });

  test("the project folder's row, null as tools name it, takes its root commit too", () => {
    const s = (store = openTestStore());
    s.registerRepoRoot(HUMAN, null, null);
    s.registerRepoRoot(HUMAN, null, ROOT);
    expect(s.repoRootCommit(null)).toBe(ROOT);
  });

  test("two rows may share a root commit, as two clones of one project do", () => {
    const s = (store = openTestStore());
    s.registerRepoRoot(HUMAN, "web", ROOT);
    s.registerRepoRoot(HUMAN, "web-copy", ROOT);
    expect([s.repoRootCommit("web"), s.repoRootCommit("web-copy")]).toEqual([ROOT, ROOT]);
  });

  test("a rename keeps the row's id, so a record that names it follows the new name; a rebuild gives the same rows", () => {
    const s = (store = openTestStore());
    const id = s.registerRepoRoot(HUMAN, "web", ROOT);
    const issue = s.createIssue(HUMAN, { title: "an issue of web", repoId: id });
    expect(s.renameRepo(HUMAN, "web", "site")).toBe(id);
    expect(s.findRepo("site")).toBe(id);
    expect(s.findRepo("web")).toBeNull();
    expect(s.getIssue(issue)!.repoId).toBe(id);
    expect(s.repoRootCommit("site")).toBe(ROOT);
    expectRebuildEqual(s);
  });

  test("a rename is refused when no row has the old name, or one already has the new name", () => {
    const s = (store = openTestStore());
    s.registerRepo(HUMAN, "web");
    s.registerRepo(HUMAN, "site");
    expect(() => s.renameRepo(HUMAN, "gone", "new")).toThrow('the record holds no repo "gone" to rename');
    expect(() => s.renameRepo(HUMAN, "web", "site")).toThrow('the record already holds a repo "site", so "web" cannot take its name');
  });
});
