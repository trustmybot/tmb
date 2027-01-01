// The upgrade to version 83 packs the long values of the older entries and changes nothing else, and an open that may compact then gives
// the space back to the disk.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { openStore, type Store } from "../../../../src/engine/record/index.ts";
import { BEFORE_UPGRADE_COPY } from "../../../../src/engine/record/open.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { SRC } from "../../../lib/paths.ts";
import { allStoredEvents, dbPath, dir, peek, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const AT = "2026-12-01T00:00:00.000Z";
const LONG = "a line of an older entry, with 漢字 and 🧵\n".repeat(30);
/** About 60 KB each, so 200 of them are more than an open leaves unused in the file. */
const HUGE = LONG.repeat(45);

/** Makes a version 82 record that holds these entries, as their JSON text; returns their ids. */
function recordAtV82(entries: { kind: string; data: string }[]): string[] {
  const db = new Database(dbPath, { create: true });
  try {
    db.run("PRAGMA journal_mode = WAL");
    for (const step of SCHEMA_STEPS.slice(0, 82)) runStep(db, step);
    db.run("PRAGMA user_version = 82");
    let last: string | undefined;
    return entries.map(({ kind, data }) => {
      last = newId(last);
      db.query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, at) VALUES (?, ?, 'r', 'updated', ?, 'human', ?)").run(last, kind, data, AT);
      return last;
    });
  } finally {
    db.close();
  }
}

const hugeEntries = () => Array.from({ length: 200 }, (_, n) => ({ kind: "issue", data: JSON.stringify({ body: `${n} ${HUGE}` }) }));

function open(options: Omit<Parameters<typeof openStore>[1], "create"> = {}): void {
  store?.close();
  const opened = openStore(dbPath, { create: false, ...options });
  if (!opened.ok) throw opened.error;
  store = opened.store;
}

const freePages = (): number => peek((db) => (db.query("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count);
const fileBytes = (): number => statSync(dbPath).size;
const triggers = (db: Database) => db.query("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all();

test("each older entry keeps every value, packed where long, whatever its kind, and the log refuses changes again", () => {
  const packed = [
    { kind: "issue", data: JSON.stringify({ title: LONG, body: LONG, state: "open" }) },
    { kind: "guard_decision", data: JSON.stringify({ event: LONG, decision: "allow" }) },
    { kind: "discussion", data: JSON.stringify({ body: LONG, kind: "note" }) },
    { kind: "audit", data: JSON.stringify({ findings: [{ id: "F1", text: LONG }], cost: { b: 1, a: 2 } }) },
  ];
  const plain = [
    { kind: "issue", data: JSON.stringify({ body: "short", title: LONG }) },
    // tmb would write these numbers and spaces in another form, so the entry stays as it is.
    { kind: "issue", data: `{ "body": ${JSON.stringify(LONG)}, "n": 1.0 }` },
  ];
  const ids = recordAtV82([...packed, ...plain]);
  const before = peek((db) => ({ events: allStoredEvents(db), raw: db.query("SELECT * FROM events ORDER BY id").all() as { data: string }[], triggers: triggers(db) }));

  open();
  peek((db) => {
    expect(allStoredEvents(db).slice(0, packed.length + 1)).toEqual(before.events.slice(0, packed.length + 1));
    expect(triggers(db)).toEqual(before.triggers);
    const rows = db.query("SELECT * FROM events ORDER BY id").all() as { id: string; data: string; packed: Uint8Array | null }[];
    expect(rows.map(({ id }) => id)).toEqual(ids);
    expect(rows.map((row) => row.packed !== null)).toEqual([...packed.map(() => true), ...plain.map(() => false)]);
    expect(rows.slice(packed.length).map(({ packed: _, ...row }) => row)).toEqual(before.raw.slice(packed.length) as never);
  });
  expect(store!.history("r").map(({ data }) => data.body ?? data.event ?? data.findings)).toEqual([LONG, LONG, LONG, [{ id: "F1", text: LONG }], "short", LONG]);
  const db = new Database(dbPath);
  try {
    expect(() => db.run("UPDATE events SET packed = NULL")).toThrow(/append-only/);
    expect(() => db.run("DELETE FROM events")).toThrow(/append-only/);
  } finally {
    db.close();
  }
  const copy = new Database(path.join(dir, BEFORE_UPGRADE_COPY), { readonly: true });
  try {
    expect(copy.query("PRAGMA user_version").get()).toEqual({ user_version: 82 });
    expect(copy.query("SELECT * FROM events ORDER BY id").all()).toEqual(before.raw);
  } finally {
    copy.close();
  }
});

test("an open that may compact makes the file smaller, with every row in its place, and leaves one with little to give alone", () => {
  recordAtV82(hugeEntries());
  const before = { bytes: fileBytes(), events: peek(allStoredEvents) };
  open({ compacts: true });
  expect(freePages()).toBe(0);
  expect(fileBytes()).toBeLessThan(before.bytes / 5);
  expect(peek(allStoredEvents)).toEqual(before.events);

  // One free page is not worth a compaction.
  store!.close();
  store = undefined;
  const db = new Database(dbPath);
  db.run("CREATE TABLE spare (x); DROP TABLE spare");
  db.close();
  const free = freePages();
  expect(free).toBeGreaterThan(0);
  open({ compacts: true });
  expect(freePages()).toBe(free);
});

test("a hook's open upgrades and leaves the space to a later open", () => {
  recordAtV82(hugeEntries());
  open();
  expect(freePages()).toBeGreaterThan(1000);
  open({ compacts: true });
  expect(freePages()).toBe(0);
});

test("an open on a disk with no room for a compaction does not try one, and a later one with room does it", () => {
  recordAtV82(hugeEntries());
  open();
  const free = freePages();
  const needed = fileBytes() * 2;
  const asked: string[] = [];
  const openWith = (room: number | null): void =>
    open({
      compacts: true,
      freeRoom: (folder) => {
        asked.push(folder);
        return room;
      },
    });
  openWith(needed - 1);
  expect(asked).toEqual([dir]);
  expect(freePages()).toBe(free);
  expect(store!.history("r")).toHaveLength(200);
  openWith(needed);
  expect(freePages()).toBe(0);
  expect(store!.history("r")).toHaveLength(200);
});

test("an open compacts where the free room cannot be read", () => {
  recordAtV82(hugeEntries());
  open({ compacts: true, freeRoom: () => null });
  expect(freePages()).toBe(0);
});

test("only the tool server, the dashboard and a sync may compact", () => {
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts") && readFileSync(path.join(SRC, file), "utf8").includes("compacts: true"));
  expect(files.map((file) => file.split(path.sep).join("/")).toSorted()).toEqual(["dashboard/index.ts", "engine/tools/server.ts", "syncer/sync.ts"]);
});

test("a record another process writes opens at once as it is, and a later open compacts it", () => {
  recordAtV82(hugeEntries());
  open();
  const writer = new Database(dbPath);
  try {
    writer.run("BEGIN IMMEDIATE");
    const started = performance.now();
    open({ compacts: true });
    // It does not wait the 5 seconds a write waits for another process.
    expect(performance.now() - started).toBeLessThan(2_500);
    expect(freePages()).toBeGreaterThan(1000);
    expect(store!.history("r")).toHaveLength(200);
    writer.run("ROLLBACK");
  } finally {
    writer.close();
  }
  open({ compacts: true });
  expect(freePages()).toBe(0);
});

test("a record another process reads is compacted, and the file shrinks at a later open", () => {
  recordAtV82(hugeEntries());
  open();
  // Brings the file to the size of its pages first.
  const checkpoint = new Database(dbPath);
  checkpoint.run("PRAGMA wal_checkpoint(TRUNCATE)");
  checkpoint.close();
  const bytes = fileBytes();
  const reader = new Database(dbPath, { readonly: true });
  try {
    reader.run("BEGIN");
    reader.query("SELECT count(*) FROM events").get();
    open({ compacts: true });
    expect(fileBytes()).toBe(bytes);
    reader.run("COMMIT");
  } finally {
    reader.close();
  }
  open({ compacts: true });
  expect(fileBytes()).toBeLessThan(bytes / 5);
});
