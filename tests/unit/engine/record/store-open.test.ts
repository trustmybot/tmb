// openStore: creating, reopening and upgrading a database, and the files it refuses.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { BEFORE_UPGRADE_COPY } from "../../../../src/engine/record/open.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { SRC } from "../../../lib/paths.ts";
import { HUMAN, PLANNER, dbPath, dir, openTestStore, peek, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

/** This file's subject is making the record, so each new one here is made for real. */
function open(): Store {
  const result = openStore(dbPath, { create: true });
  if (!result.ok) throw result.error;
  store = result.store;
  return store;
}

const copyPath = (): string => path.join(dir, BEFORE_UPGRADE_COPY);

/** The copy's file and anything a copy left beside it. */
const copyFiles = (): string[] => readdirSync(dir).filter((name) => name.startsWith(BEFORE_UPGRADE_COPY));

function readCopy<T>(read: (db: Database) => T): T {
  const db = new Database(copyPath(), { readonly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

const copyHeader = (): object => readCopy((db) => ({ ...(db.query("PRAGMA user_version").get() as object), ...(db.query("PRAGMA quick_check").get() as object) }));

describe("openStore", () => {
  test("creates a database at the current schema version with WAL and foreign keys", () => {
    open();
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      expect(db.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    });
    const s = store!;
    expect(() => s.appendComment(HUMAN, { issueId: newId(), kind: "note", body: "orphan" })).toThrow(/FOREIGN KEY/);
  });

  /**
   * Leaves a database at schema `version` as an older tmb wrote it: an issue, a decision on it
   * and a task, each as its event and its projection row.
   */
  function oldDatabase(version: number): { issueId: string; commentId: string; taskId: string } {
    const old = new Database(dbPath, { create: true });
    for (const step of SCHEMA_STEPS.slice(0, version)) runStep(old, step);
    old.run(`PRAGMA user_version = ${version}`);
    const at = "2026-11-01T00:00:00.000Z";
    const by = JSON.stringify(HUMAN);
    const event = (kind: string, id: string, data: Record<string, unknown>) =>
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, 'created', ?, 'human', NULL, NULL, ?)")
        .run(newId(), kind, id, JSON.stringify(data), at);
    const [issueId, commentId, taskId] = [newId(), newId(), newId()];
    event("issue", issueId, { title: "kept goal", body: "from before", milestone: null });
    old.query("INSERT INTO issues (id, title, body, created_by, created_at, updated_at) VALUES (?, 'kept goal', 'from before', ?, ?, ?)").run(issueId, by, at, at);
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, 'kept goal', 'from before')").run(issueId, issueId);
    event("discussion", commentId, { issue_id: issueId, kind: "decision", body: "kept decision" });
    old.query("INSERT INTO discussions (id, issue_id, kind, body, created_by, created_at) VALUES (?, ?, 'decision', 'kept decision', ?, ?)").run(commentId, issueId, by, at);
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('discussion', ?, ?, '', 'kept decision')").run(commentId, issueId);
    event("task", taskId, { issue_id: issueId, title: "kept task", spec: "", state: "closed", branch: "tmb/old", commit_sha: "abc1234" });
    old
      .query("INSERT INTO tasks (id, issue_id, title, spec, state, branch, commit_sha, created_by, created_at, updated_at) VALUES (?, ?, 'kept task', '', 'closed', 'tmb/old', 'abc1234', ?, ?, ?)")
      .run(taskId, issueId, by, at, at);
    old.close();
    return { issueId, commentId, taskId };
  }

  // 8 and 9 take the multi-repo and dropped-task steps on to the run links of version 10 (trustmybot/tmb#163, trustmybot/tmb#170, trustmybot/tmb#135).
  for (const version of [1, 2, 3, 8, 9]) {
    test(`upgrades a version-${version} database in place, keeping its records`, () => {
      const records = oldDatabase(version);
      const result = openStore(dbPath, { create: false });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      store = result.store;
      expect(store.getIssue(records.issueId)).toMatchObject({ title: "kept goal", body: "from before", state: "open" });
      expect(store.newestDecision(records.issueId)).toMatchObject({ id: records.commentId, body: "kept decision" });
      expect(store.search("decision").map((hit) => hit.id)).toEqual([records.commentId]);
      expect(store.getTask(records.taskId)).toMatchObject({ title: "kept task", state: "done", commitSha: "abc1234", featureId: null, kind: null });
      // Version 18 points the task at the project folder's repos row, by a new event of tmb's upgrade.
      expect(store.history(records.taskId)).toHaveLength(2);
      expect(store.history(records.taskId)[1]).toMatchObject({ type: "updated", actor: { kind: "tmb", source: "upgrade" } });

      const before = peek(snapshot);
      store.rebuildProjections();
      expect(peek(snapshot)).toEqual(before);
      const featureId = store.createFeature(PLANNER, { name: "feat/after", baseBranch: "main", baseCommit: "abc1234" });
      expect(store.findFeature("feat/after")).toMatchObject({ id: featureId, state: "open" });
      const db = new Database(dbPath);
      try {
        expect(() => db.run("DELETE FROM events")).toThrow(/append-only/);
        expect(() => db.run("UPDATE events SET type = 'tampered'")).toThrow(/append-only/);
        // The three old records, the project folder's repos row, the task's repo_id and, from version 30, the issue's from the upgrade, the issue's status from version 43 and its category from version 49, and the new feature.
        expect((db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n).toBe(9);
      } finally {
        db.close();
      }
    });
  }

  test("an upgraded database has the same schema as a new one", () => {
    oldDatabase(1);
    const kept = (() => {
      const result = openStore(path.join(dir, "fresh.db"), { create: true });
      if (!result.ok) throw result.error;
      result.store.close();
      return new Database(path.join(dir, "fresh.db"), { readonly: true });
    })();
    const freshSchema = kept.query("SELECT type, name, sql FROM sqlite_master ORDER BY name").all();
    kept.close();

    const result = openStore(dbPath, { create: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    store = result.store;
    const issueId = store.createIssue(HUMAN, { title: "after the upgrade" });
    const taskId = store.appendTask(PLANNER, { issueId, title: "t", worktree: "/w", baseCommit: "abc" });
    expect(store.getTask(taskId)).toMatchObject({ worktree: "/w", baseCommit: "abc" });
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      expect(db.query("SELECT type, name, sql FROM sqlite_master ORDER BY name").all()).toEqual(freshSchema);
    });
  });

  /** Every row of every table, with its rowid where it has one, and the schema. */
  function contents(db: Database): object {
    const schema = db.query("SELECT type, name, sql FROM sqlite_master ORDER BY name").all() as { type: string; name: string; sql: string | null }[];
    const rows = schema
      .filter((entry) => entry.type === "table")
      .map(({ name, sql }) => [name, db.query(`SELECT ${/WITHOUT ROWID/i.test(sql ?? "") ? "" : "rowid AS row_number, "}* FROM "${name}"`).all()]);
    return { version: db.query("PRAGMA user_version").get(), schema, rows };
  }

  function openOnce(): void {
    const result = openStore(dbPath, { create: true });
    if (!result.ok) throw result.error;
    result.store.close();
  }

  test("an upgrade leaves a copy of the record as it was, and the next one replaces it", () => {
    oldDatabase(9);
    const first = peek(contents);
    // What a copy cut short leaves.
    writeFileSync(`${copyPath()}.part`, "half a copy");
    writeFileSync(`${copyPath()}.part-journal`, "its journal");
    openOnce();
    expect(readCopy(contents)).toEqual(first);
    expect(copyFiles()).toEqual([BEFORE_UPGRADE_COPY]);

    for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) rmSync(file, { force: true });
    oldDatabase(10);
    const second = peek(contents);
    openOnce();
    expect(readCopy(contents)).toEqual(second);
    expect(copyFiles()).toEqual([BEFORE_UPGRADE_COPY]);
  });

  test("a new record and a current one get no copy", () => {
    openOnce();
    openOnce();
    expect(copyFiles()).toEqual([]);
  });

  test("refuses to upgrade a record it cannot copy, leaving it and the older copy as they were", () => {
    oldDatabase(9);
    const before = peek(contents);
    writeFileSync(copyPath(), "the older copy");
    // A folder in the way of the temporary file stops the copy, as a full disk does.
    mkdirSync(`${copyPath()}.part`);
    const refused = openStore(dbPath, { create: false });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.failure).toBe("unwritable");
    expect(refused.error.message).toStartWith(`tmb could not copy ${dbPath} to ${copyPath()} before upgrading it (`);
    expect(refused.error.message).toEndWith(`so the record is not upgraded and is unchanged. To fix it, free space on its disk and make sure tmb can write in ${dir}, then try again`);
    expect(peek(contents)).toEqual(before);
    expect(readFileSync(copyPath(), "utf8")).toBe("the older copy");

    rmSync(`${copyPath()}.part`, { recursive: true });
    openOnce();
    expect(readCopy(contents)).toEqual(before);
  });

  test("upgrades a version-1 database once when several processes open it at the same moment", async () => {
    const opener = path.join(dir, "open-once.ts");
    const openModule = path.join(SRC, "engine/record/open.ts");
    writeFileSync(
      opener,
      `import { openStore } from ${JSON.stringify(openModule)};
const result = openStore(process.argv[2]!, { create: false });
if (!result.ok) { console.error(result.error.message); process.exit(1); }
result.store.close();
`,
    );
    for (let round = 0; round < 3; round++) {
      const roundPath = path.join(dir, `concurrent-${round}.db`);
      const old = new Database(roundPath, { create: true });
      old.run("PRAGMA journal_mode = WAL");
      runStep(old, SCHEMA_STEPS[0]!);
      old.run("PRAGMA user_version = 1");
      old.close();

      const openers = Array.from({ length: 8 }, () =>
        Bun.spawn([process.execPath, "run", opener, roundPath], { stdout: "pipe", stderr: "pipe" }),
      );
      const outcomes = await Promise.all(
        openers.map(async (child) => ({ code: await child.exited, stderr: await new Response(child.stderr).text() })),
      );
      expect(outcomes.filter((outcome) => outcome.code !== 0)).toEqual([]);

      const db = new Database(roundPath, { readonly: true });
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      db.close();
      // The one process that upgraded copied the record first; the others found it current.
      expect(copyHeader()).toEqual({ user_version: 1, quick_check: "ok" });
      expect(copyFiles()).toEqual([BEFORE_UPGRADE_COPY]);
    }
  }, 60_000);

  test("creates a new database once when several processes open it at the same moment", async () => {
    const opener = path.join(dir, "create-once.ts");
    const openModule = path.join(SRC, "engine/record/open.ts");
    writeFileSync(
      opener,
      `import { openStore } from ${JSON.stringify(openModule)};
const result = openStore(process.argv[2]!, { create: true });
if (!result.ok) { console.error(result.error.message); process.exit(1); }
result.store.close();
`,
    );
    for (let round = 0; round < 5; round++) {
      const roundPath = path.join(dir, `create-${round}.db`);
      const openers = Array.from({ length: 8 }, () =>
        Bun.spawn([process.execPath, "run", opener, roundPath], { stdout: "pipe", stderr: "pipe" }),
      );
      const outcomes = await Promise.all(
        openers.map(async (child) => ({ code: await child.exited, stderr: await new Response(child.stderr).text() })),
      );
      expect(outcomes.filter((outcome) => outcome.code !== 0)).toEqual([]);

      const db = new Database(roundPath, { readonly: true });
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      expect(db.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
      db.close();
    }
  }, 60_000);

  test("reopens an existing database without create", () => {
    const id = open().createIssue(HUMAN, { title: "kept" });
    store!.close();
    store = undefined;
    const result = openStore(dbPath, { create: false });
    expect(result.ok).toBe(true);
    if (result.ok) {
      store = result.store;
      expect(store.getIssue(id)?.title).toBe("kept");
    }
  });

  test("refuses a missing file without create", () => {
    const result = openStore(dbPath, { create: false });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.failure).toBe("missing");
      expect(result.error.message).toContain(dbPath);
    }
  });

  test("refuses a file that is not SQLite as unreadable", () => {
    writeFileSync(dbPath, "this is plain text, not a database ".repeat(200));
    const result = openStore(dbPath, { create: true });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.failure).toBe("unreadable");
      expect(result.error.message).toMatch(/not a readable SQLite database/);
    }
  });

  test("refuses a corrupt database as unreadable", () => {
    open().createIssue(HUMAN, { title: "about to be damaged" });
    store!.close();
    store = undefined;
    const bytes = readFileSync(dbPath);
    bytes.fill(0xff, 0, 100); // overwrite the SQLite header
    writeFileSync(dbPath, bytes);
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
    const result = openStore(dbPath, { create: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.failure).toBe("unreadable");
  });

  test("refuses a SQLite file that is not a tmb database", () => {
    const db = new Database(dbPath);
    db.run("CREATE TABLE other (x)");
    db.close();
    const result = openStore(dbPath, { create: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.failure).toBe("unreadable");
  });

  test("refuses a database made by a newer tmb, naming both versions", () => {
    open();
    store!.close();
    store = undefined;
    const db = new Database(dbPath);
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    const result = openStore(dbPath, { create: true });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.failure).toBe("newer");
      expect(result.error.message).toContain(`version ${SCHEMA_VERSION + 1}`);
      expect(result.error.message).toContain(`up to version ${SCHEMA_VERSION}`);
    }
  });
});

describe("openStore of a record it may not write", () => {
  /** A record as Linux leaves it after its last close: all of it in the file, no -wal or -shm. */
  function closedRecord(): void {
    const made = openStore(dbPath, { create: true });
    if (made.ok) made.store.close();
    const db = new Database(dbPath);
    db.run("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  }

  function refusal(target: string, mode: number): { failure: string; message: string } {
    const before = statSync(target).mode;
    chmodSync(target, mode);
    try {
      const opened = openStore(dbPath, { create: false });
      if (opened.ok) {
        opened.store.close();
        throw new Error("the record opened");
      }
      return { failure: opened.error.failure, message: opened.error.message };
    } finally {
      chmodSync(target, before);
    }
  }

  test("names the read-only folder and its chmod", () => {
    closedRecord();
    const { failure, message } = refusal(dir, 0o555);
    expect(failure).toBe("unwritable");
    expect(message).toStartWith(`${dir} is not writable (`);
    expect(message).toEndWith(`). To fix it, make it writable, as with \`chmod u+w ${dir}\``);
  });

  test("names the read-only file when the file is the cause", () => {
    closedRecord();
    const db = new Database(dbPath);
    db.run("PRAGMA user_version = 42");
    db.close();
    const { failure, message } = refusal(dbPath, 0o444);
    expect(failure).toBe("unwritable");
    expect(message).toStartWith(`${dbPath} is not writable (`);
    expect(message).toContain(`\`chmod u+w ${dbPath}\``);
  });

  test("keeps a damaged record's message, read-only or not", () => {
    writeFileSync(dbPath, "not a database at all ".repeat(200));
    const { failure, message } = refusal(dir, 0o555);
    expect(failure).toBe("unreadable");
    expect(message).toBe(`${dbPath} is not a readable SQLite database: file is not a database`);
  });
});
