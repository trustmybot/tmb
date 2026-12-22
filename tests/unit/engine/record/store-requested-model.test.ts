// Schema version 41: a run keeps the model its start asked for in `requested_model`, NULL on older runs,
// and never rewritten by the upgrade; its stop's resolved model goes to `model`, empty until then, and leaves it alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Store, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { PLANNER, dbPath, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const AT = "2026-12-01T00:00:00.000Z";

/** A version-40 database holding one run that named the model `sonnet`, folded as tmb at version 40 wrote it. */
function version40Database(): string {
  const db = new Database(dbPath, { create: true });
  for (const step of SCHEMA_STEPS.slice(0, 40)) runStep(db, step);
  db.run("PRAGMA user_version = 40");
  const id = newId();
  db.query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, 'run', ?, 'created', ?, 'agent', 'planner', 'host-a', ?)").run(
    newId(),
    id,
    JSON.stringify({ role: "worker", started_at: AT, model: "sonnet" }),
    AT,
  );
  db.query("INSERT INTO runs (id, role, started_at, model, created_by, created_at) VALUES (?, 'worker', ?, 'sonnet', ?, ?)").run(id, AT, JSON.stringify(PLANNER), AT);
  db.close();
  return id;
}

describe("schema version 41 adds runs.requested_model", () => {
  test("an upgrade from v40 leaves an old run's model as it was, its requested_model NULL, and writes no event", () => {
    const id = version40Database();
    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    store = result.store;
    expect(store.getRun(id)).toMatchObject({ model: "sonnet", requestedModel: null });
    expect(peek((db) => db.query("SELECT count(*) AS n FROM events WHERE actor_source = 'upgrade'").get())).toEqual({ n: 0 });
    const before = peek(snapshot);
    store.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("a run opened with a requested model has no model until its end sets the resolved one, and a rebuild agrees", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(PLANNER, { role: "worker", requestedModel: "sonnet" });
    expect(s.getRun(id)).toMatchObject({ model: null, requestedModel: "sonnet" });
    s.endRun(PLANNER, id, { outcome: "stopped", model: "claude-sonnet-5-5" });
    expect(s.getRun(id)).toMatchObject({ model: "claude-sonnet-5-5", requestedModel: "sonnet" });
    s.endRun(PLANNER, id, { outcome: "stopped" });
    expect(s.getRun(id)).toMatchObject({ model: "claude-sonnet-5-5", requestedModel: "sonnet" });
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });
});
