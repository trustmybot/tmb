// A store opened at the current shape writes nothing once another build raises user_version
// (trustmybot/tmb#827): the check runs under the write lock, in the transaction of the write.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store } from "../../../../src/engine/record/index.ts";
import { HUMAN, dbPath, openTestStore, peek, useStoreFixture } from "./store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

/** What a newer build does to the record: raises user_version through its own connection. */
function reshape(): void {
  const other = new Database(dbPath);
  try {
    other.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  } finally {
    other.close();
  }
}

const issues = (): number => peek((db) => (db.query("SELECT count(*) AS n FROM issues").get() as { n: number }).n);
const events = (): number => peek((db) => (db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n);

describe("a store open while a newer build reshapes the record", () => {
  test("writes nothing and refuses, naming the newer record and asking to call again", () => {
    store = openTestStore();
    store.createIssue(HUMAN, { title: "before", body: "" });
    const eventsBefore = events();
    reshape();
    const refusal = (): unknown => store!.createIssue(HUMAN, { title: "after", body: "" });
    expect(refusal).toThrow(new RegExp(`schema version ${SCHEMA_VERSION + 1}.*newer tmb.*reads up to version ${SCHEMA_VERSION}.*call the tool again`, "is"));
    expect(issues()).toBe(1);
    expect(events()).toBe(eventsBefore);
  });

  test("an explicit transaction refuses before its work runs", () => {
    store = openTestStore();
    reshape();
    let ran = false;
    expect(() =>
      store!.transaction(() => {
        ran = true;
      }),
    ).toThrow(/newer tmb/);
    expect(ran).toBe(false);
  });

  test("the writes outside an event refuse too: the planner mark, the config mark and the claims", () => {
    store = openTestStore();
    reshape();
    expect(() => store!.setPlannerToldThrough("x")).toThrow(/newer tmb/);
    expect(() => store!.markConfigFileWritten()).toThrow(/newer tmb/);
    expect(() => store!.mirror.releaseClaims("someone")).toThrow(/newer tmb/);
    expect(() => store!.rebuildProjections()).toThrow(/newer tmb/);
    expect(peek((db) => db.query("SELECT count(*) AS n FROM meta WHERE key IN ('planner_told_through', 'config_file_written')").get())).toEqual({ n: 0 });
  });

  test("the check runs under the write lock: no reshape can land between it and the write", () => {
    store = openTestStore();
    store.transaction(() => {
      // Inside the store's transaction the guard has passed and the lock is held, so the upgrade's own lock is refused.
      const other = new Database(dbPath);
      try {
        other.run("PRAGMA busy_timeout = 0");
        expect(() => other.run("BEGIN IMMEDIATE")).toThrow(/locked/);
      } finally {
        other.close();
      }
      store!.createIssue(HUMAN, { title: "inside", body: "" });
    });
    expect(issues()).toBe(1);
  });

  test("a record at the same version writes as before", () => {
    store = openTestStore();
    store.createIssue(HUMAN, { title: "fine", body: "" });
    store.setPlannerToldThrough("x");
    expect(store.plannerToldThrough()).toBe("x");
    expect(issues()).toBe(1);
  });
});
