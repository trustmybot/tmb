// The record's basics: the shape's writer it signs, the ids it makes and the actors it accepts.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createIdFactory, idTime, isId, newId } from "../../../../src/engine/platform/ids.ts";
import { type Actor, ActorError, SCHEMA_VERSION, SHAPE_WRITER_KEY, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { upgradeAdvice } from "../../../../src/engine/platform/program.ts";
import { HUMAN, PLANNER, WORKER, dbPath, openTestStore, peek, useStoreFixture } from "../../../lib/store-fixtures.ts";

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

describe("the shape's writer (trustmybot/tmb#89)", () => {
  const shapeWriter = (db: Database) => JSON.parse((db.query("SELECT value FROM meta WHERE key = ?").get(SHAPE_WRITER_KEY) as { value: string }).value) as unknown;

  test("a new or upgraded database names the tmb that wrote its shape", () => {
    const made = openStore(dbPath, { create: true, writer: { version: "1.0.0-dev.3", program: "tmb-dev" } });
    if (!made.ok) throw made.error;
    expect(peek(shapeWriter)).toEqual({ version: "1.0.0-dev.3", program: "tmb-dev", shape: SCHEMA_VERSION });
    made.store.close();
    // Opening at the same shape signs nothing again.
    const again = openStore(dbPath, { create: false, writer: { version: "1.0.0", program: "tmb" } });
    if (!again.ok) throw again.error;
    expect(peek(shapeWriter)).toEqual({ version: "1.0.0-dev.3", program: "tmb-dev", shape: SCHEMA_VERSION });
    again.store.close();
  });

  test("an older tmb refuses a newer database and names the version that wrote it", () => {
    const made = openStore(dbPath, { create: true });
    if (!made.ok) throw made.error;
    made.store.close();
    const db = new Database(dbPath);
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.query("UPDATE meta SET value = ? WHERE key = ?").run(JSON.stringify({ version: "9.9.0-dev.4", program: "tmb-dev", shape: SCHEMA_VERSION + 1 }), "shape_writer");
    db.close();
    const result = openStore(dbPath, { create: true });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.failure).toBe("newer");
      expect(result.error.writer).toEqual({ version: "9.9.0-dev.4", program: "tmb-dev" });
      expect(result.error.message).toContain("made by a newer tmb (tmb-dev 9.9.0-dev.4 wrote it)");
      expect(result.error.message).toContain(`reads up to version ${SCHEMA_VERSION}`);
      expect(result.error.message).toContain("run tmb-dev in this project");
      // A command to run, never a version to find: the writer may be a build no channel offers (trustmybot/tmb#173).
      expect(result.error.message).toContain("update this program with `tmb update`");
      expect(result.error.message).not.toContain("9.9.0-dev.4;");
      expect(result.error.message).not.toContain("at least as new");
    }
  });

  test("the way to a newer build is a command: the program's own update, or the installer when it is pinned (trustmybot/tmb#173)", () => {
    expect(upgradeAdvice({ name: "tmb-dev", channel: "dev" }, "0.1.0-dev.75.gh144")).toBe("update this program with `tmb-dev update`");
    expect(upgradeAdvice({ name: "tmb-1.0.0", channel: null }, "1.0.0", "darwin")).toBe(
      "install a newer tmb with `curl -fsSL https://github.com/trustmybot/tmb-releases/releases/download/dev/install.sh | TMB_CHANNEL=stable sh`",
    );
    expect(upgradeAdvice({ name: "tmb-1.0.0-rc.2", channel: null }, "1.0.0-rc.2", "win32")).toContain("install.ps1 | iex");
  });
});

describe("ids", () => {
  test("10,000 ids are unique, well formed and sorted in the order they were made", () => {
    const ids = Array.from({ length: 10_000 }, () => newId());
    expect(new Set(ids).size).toBe(10_000);
    expect(ids.every(isId)).toBe(true);
    expect([...ids].sort()).toEqual(ids);
  });

  test("ids sort by time across factories, and stay monotonic when the clock stands still or steps back", () => {
    let now = 1_700_000_000_000;
    const a = createIdFactory(() => now);
    const b = createIdFactory(() => now);
    const first = a();
    now += 1;
    const later = b();
    expect(later > first).toBe(true);
    expect(idTime(later)).toBe(now);

    const sameMs = [a(), a(), a()];
    expect([...sameMs].sort()).toEqual(sameMs);
    now -= 1000;
    const afterStepBack = a();
    expect(afterStepBack > sameMs[2]!).toBe(true);
  });

  test("a floor id makes the next id sort after it", () => {
    const behind = createIdFactory(() => 1_000);
    const ahead = createIdFactory(() => 9_000)();
    expect(behind(ahead) > ahead).toBe(true);
  });
});

describe("actors", () => {
  test("every write records its actor on the event and on the record", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "by the user" });
    s.updateIssue(PLANNER, issueId, { state: "closed" });
    const noteId = s.appendComment(WORKER, { issueId, kind: "note", body: "by a worker" });

    expect(s.history(issueId).map((event) => event.actor)).toEqual([HUMAN, PLANNER]);
    expect(s.getIssue(issueId)?.createdBy).toEqual(HUMAN);
    expect(s.listComments(issueId)[0]?.createdBy).toEqual(WORKER);
    peek((db) => {
      const rows = db.query("SELECT record_id, actor_kind, actor_role, actor_host FROM events ORDER BY id").all();
      // The first issue of a record with no repo makes the project folder's row, by the same actor (trustmybot/tmb#466).
      const folder = s.getIssue(issueId)!.repoId;
      expect(rows).toEqual([
        { record_id: folder, actor_kind: "human", actor_role: null, actor_host: null },
        { record_id: issueId, actor_kind: "human", actor_role: null, actor_host: null },
        { record_id: issueId, actor_kind: "agent", actor_role: "planner", actor_host: "host-a" },
        { record_id: noteId, actor_kind: "agent", actor_role: "worker", actor_host: "host-b" },
      ]);
    });
  });

  test("a write with no actor, or a malformed one, is refused and stores nothing", () => {
    const s = open();
    const missing = undefined as unknown as Actor;
    expect(() => s.createIssue(missing, { title: "nobody" })).toThrow(ActorError);
    expect(() => s.recordSettingChange(null as unknown as Actor, { key: "host", oldValue: null, newValue: '"nobody"' })).toThrow(ActorError);
    expect(() => s.createIssue({ kind: "agent", role: "worker", host: "" } as Actor, { title: "no host" })).toThrow(ActorError);
    // A role the project created is any lowercase name; the Human's name or a malformed one is no agent's.
    expect(() => s.createIssue({ kind: "agent", role: "human", host: "h" } as unknown as Actor, { title: "bad role" })).toThrow(ActorError);
    expect(() => s.createIssue({ kind: "agent", role: "Boss!", host: "h" } as unknown as Actor, { title: "bad role" })).toThrow(ActorError);
    expect(peek((db) => db.query("SELECT count(*) AS n FROM events").get())).toEqual({ n: 0 });
  });
});
