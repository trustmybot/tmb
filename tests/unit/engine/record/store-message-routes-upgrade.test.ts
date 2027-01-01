// Schema version 77: a version 76 record gets an empty `message_routes` table and keeps every row and event as it was; a rebuild leaves the rows alone.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { EventLog } from "../../../../src/engine/record/event-log.ts";
import { type Store, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, SCHEMA_VERSION, runStep } from "../../../../src/engine/record/schema.ts";
import { openedStore } from "../../../lib/record.ts";
import { besidesConversations, besidesUsage, dbPath, EVENTS_SQL, peek, PLANNER, raw, snapshot, takeTodaysSessions, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const AT = "2026-12-01T00:00:00.000Z";
const events = () => peek((db) => db.query(EVENTS_SQL).all());
const rowsOf = (db: Database) => besidesConversations(snapshot(db));

test("a held request has no route after the upgrade, and a route an earlier build kept outlives a rebuild", () => {
  const db = new Database(dbPath, { create: true });
  for (const step of SCHEMA_STEPS.slice(0, 76)) runStep(db, step);
  takeTodaysSessions(db);
  db.run("PRAGMA user_version = 76");
  const log = new EventLog(db);
  const session = (id: string) => log.create(PLANNER, "session", { host: "host-a", host_session_id: id, role: "planner", started_at: AT, tmb_version: "2.0.0" });
  const [from, to] = [session("a"), session("b")];
  db.close();
  const [rows, before] = [peek(rowsOf), events()];

  const s = (store = openedStore(openStore(dbPath, { create: false })));
  expect(peek(rowsOf)).toEqual({ ...rows, sessions: rows.sessions!.map(besidesUsage) });
  expect(events()).toEqual(before);
  expect(peek((held) => held.query("SELECT (SELECT count(*) FROM message_routes) AS routes, (SELECT user_version FROM pragma_user_version) AS version").get())).toEqual({ routes: 0, version: SCHEMA_VERSION });

  const { id } = s.messages.create(PLANNER, { kind: "request", fromSession: from, toSession: to, body: "Run the tests" });
  const routes = () => peek((held) => held.query("SELECT * FROM message_routes").all());
  expect(routes()).toEqual([]);
  raw(`INSERT INTO message_routes VALUES ('${id}', '${to}', 'botob', 'unknown', '${AT}', '${AT}')`);
  const kept = routes();
  expect(kept).toMatchObject([{ message_id: id, session_id: to, transport: "botob", outcome: "unknown" }]);
  s.rebuildProjections();
  expect(routes()).toEqual(kept);
});
