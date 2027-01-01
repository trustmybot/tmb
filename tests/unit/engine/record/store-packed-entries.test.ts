// An entry's long values are packed on the disk and read back as they were written, and no SQL reads a field that may be packed.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import type { Store } from "../../../../src/engine/record/index.ts";
import { PACKED_FIELDS, PACKED_MARK, PACKED_OVER, entryColumns, entryData } from "../../../../src/engine/record/packed-entries.ts";
import { entryReadsIn } from "../../../lib/entry-reads.ts";
import { SRC } from "../../../lib/paths.ts";
import { randomFrom } from "../../../lib/random.ts";
import { filesHoldingText, recordTexts } from "../../../lib/record-texts.ts";
import { dbPath, dir, expectRebuildEqual, HUMAN, openTestStore, peek, PLANNER, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

type Row = { id: string; data: string; packed: Uint8Array | null };
const rowsOf = (id: string): Row[] => peek((db) => db.query("SELECT id, data, packed FROM events WHERE record_id = ? ORDER BY id").all(id) as Row[]);

/** Text whose JSON is `length` characters long. */
const textOf = (length: number): string => "a".repeat(length - 2);
const LONG = "Ünïcode, 漢字, 🧵 and a \"quote\"\n".repeat(40);

describe("an entry's long values", () => {
  test("are one zlib stream on the disk, a mark in the place of each, and every reader gets them as written, in the same order", () => {
    const s = (store = openTestStore());
    const id = s.createIssue(HUMAN, { title: "short", body: LONG });
    s.updateIssue(HUMAN, id, { body: "short now" });
    const [created, updated] = rowsOf(id);
    const data = JSON.parse(created!.data) as Record<string, unknown>;
    expect(data).toMatchObject({ title: "short", body: PACKED_MARK });
    expect(JSON.parse(inflateSync(created!.packed!).toString("utf8"))).toEqual({ body: LONG });
    // RFC 1950's first byte for a deflate stream with a 32 KB window.
    expect(created!.packed![0]).toBe(0x78);
    expect(updated).toMatchObject({ data: '{"body":"short now"}', packed: null });

    const [event] = s.history(id);
    expect(event!.data.body).toBe(LONG);
    expect(Object.keys(event!.data)).toEqual(Object.keys(data));
    expect(s.eventsById([created!.id])).toEqual([event!]);
    expect(s.outsideEvents("", ["issue"])[0]).toEqual(event!);
    expect(s.getIssue(id)!.body).toBe("short now");
    expectRebuildEqual(s);
  });

  test("come back from a task's work titles too, and a rebuild folds them", () => {
    const s = (store = openTestStore());
    const issueId = s.createIssue(HUMAN, { title: "goal" });
    const id = s.appendTask(PLANNER, { issueId, title: "work", spec: LONG });
    expect(rowsOf(id)[0]!.packed).not.toBeNull();
    expect(s.workTitleEvents().find(({ recordId }) => recordId === id)!.data.spec).toBe(LONG);
    expectRebuildEqual(s);
    expect(s.getTask(id)!.spec).toBe(LONG);
  });

  test("of any kind round trip with their keys in order, and only listed fields are packed", () => {
    const values = { title: LONG, cost: Array.from({ length: 9 }, (_, n) => ({ model: "m", n, half: n / 2, none: null })), body: LONG, state: "open", spec: null, amount: { z: 1, a: { lines: [LONG] } } };
    const row = entryColumns(values);
    expect(JSON.parse(row.data)).toEqual({ ...values, cost: PACKED_MARK, body: PACKED_MARK, amount: PACKED_MARK });
    expect(JSON.stringify(entryData({ id: "e", ...row }))).toBe(JSON.stringify(values));
  });

  test("are packed from one character over the limit on", () => {
    expect(entryColumns({ body: textOf(PACKED_OVER) }).packed).toBeNull();
    expect(entryColumns({ body: textOf(PACKED_OVER + 1) })).toMatchObject({ data: JSON.stringify({ body: PACKED_MARK }), packed: expect.any(Uint8Array) });
  });

  test("stay plain when packing makes them no smaller", () => {
    // Visible characters with no pattern, of which zlib saves less than the mark and its own header take.
    const random = randomFrom(1);
    const body = Array.from({ length: PACKED_OVER }, () => String.fromCharCode(0x23 + Math.floor(random() * 57))).join("");
    expect(entryColumns({ body })).toEqual({ data: JSON.stringify({ body }), packed: null });
  });

  test("leave a short text that reads as the mark alone", () => {
    const values = { body: PACKED_MARK, spec: LONG };
    expect(entryData({ id: "e", ...entryColumns(values) })).toEqual(values);
    expect(entryData({ id: "e", ...entryColumns({ body: PACKED_MARK }) })).toEqual({ body: PACKED_MARK });
  });
});

test("an entry whose packed values cannot be read fails by its name, and never shows the mark", () => {
  const s = (store = openTestStore());
  const id = s.createIssue(HUMAN, { title: "t", body: LONG });
  const [{ id: event, packed }] = rowsOf(id) as [Row];
  const write = (bytes: Uint8Array): void => {
    const db = new Database(dbPath);
    try {
      const trigger = db.query("SELECT sql FROM sqlite_master WHERE name = 'events_no_update'").get() as { sql: string };
      db.run("DROP TRIGGER events_no_update");
      db.query("UPDATE events SET packed = ? WHERE id = ?").run(bytes, event);
      db.run(trigger.sql);
    } finally {
      db.close();
    }
  };
  write(packed!.slice(0, 20));
  expect(() => s.history(id)).toThrow(`entry ${event} of the record's log cannot be read`);
  expect(() => s.rebuildProjections()).toThrow(`entry ${event} of the record's log cannot be read`);
  expect(s.getIssue(id)!.body).toBe(LONG);
  write(entryColumns({ spec: LONG }).packed!);
  expect(() => s.history(id)).toThrow(`entry ${event} of the record's log cannot be read`);
});

test("the tests' search for a text finds one that only a packed value holds", () => {
  const s = (store = openTestStore());
  const text = "made-up-secret";
  expect(filesHoldingText(dir, text)).toEqual([]);
  // A refresh is kept in its entry alone, in no column of its own.
  s.recordSettingChange(HUMAN, { key: "program", oldValue: null, newValue: null, detail: { refresh: { from: text, filler: "a".repeat(PACKED_OVER) } } });
  expect(readFileSync(dbPath).includes(text) || readFileSync(`${dbPath}-wal`).includes(text)).toBe(false);
  expect(filesHoldingText(dir, text)).toEqual([dbPath]);
  expect(peek(recordTexts)).toContain(`"from":"${text}"`);
});

describe("the source", () => {
  /** Every source file but the steps to a version before 83, which ran while every value was plain. */
  const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !/record\/(upgrade-|schema-v)/.test(file))
    .map((file) => ({ file: file.split(path.sep).join("/"), text: readFileSync(path.join(SRC, file), "utf8") }));
  /** The only reads in another form than a field's: each a piece of SQL, with a harmless one that takes its place while the rest is scanned. */
  const ALLOWED: { file: string; read: string; as: string; unpacks?: true }[] = [
    { file: "engine/record/event-log.ts", read: "* FROM events", as: "1 FROM events", unpacks: true },
    { file: "engine/record/reviews.ts", read: "e.data AS data, e.packed AS packed", as: "1", unpacks: true },
    // Which fields an entry set, by their names, which stay in data.
    { file: "engine/record/mirror.ts", read: "json_each(events.data) WHERE key IN", as: "json_each('[]') WHERE key IN" },
    // The length of each column, never its value.
    { file: "engine/record/record-fill.ts", read: 'sum(${rowLength(db, "events")})', as: "1" },
    // A read of `cause`, which the scan sees where it is written.
    { file: "dashboard/record/insight-queries.ts", read: "${cause} AS cause", as: "1" },
    // Rows of failed_checks.
    { file: "engine/record/failed-checks.ts", read: "SELECT * ${matching}", as: "SELECT 1 ${matching}" },
  ];

  /** The fields a path names: itself, or the values of the constant it is built from. */
  function fieldsOf(name: string): string[] {
    const constant = /^\$\{(\w+)\}$/.exec(name)?.[1];
    if (constant === undefined) return [name.split(/[.[]/)[0]!];
    const values = sources.flatMap(({ text }) => [...text.matchAll(new RegExp(`const ${constant}(?:: \\w+)? = "([^"]+)"`, "g"))].map((match) => match[1]!));
    if (values.length === 0) throw new Error(`SQL reads an entry's data by \${${constant}}, whose value this test cannot tell`);
    return values;
  }

  test("reads an entry's data in SQL only by a field that is never packed or by whether it has the field, and a whole entry only where it unpacks it", () => {
    const reads = sources.flatMap(({ file, text }) => {
      const allowed = ALLOWED.filter((each) => each.file === file);
      for (const { read, unpacks } of allowed) {
        expect(text).toContain(read);
        if (unpacks) expect(text).toContain("entryData(");
      }
      return entryReadsIn(allowed.reduce((rest, { read, as }) => rest.replaceAll(read, as), text)).map((read) => ({ file, ...read }));
    });
    expect(reads.filter(({ form }) => form !== "field" && form !== "presence")).toEqual([]);
    const fields = new Set(reads.flatMap((read) => (read.form === "field" ? fieldsOf(read.field) : [])));
    expect([...fields]).toContain("state");
    expect([...fields]).toContain("host_agent_id");
    expect([...fields].filter((field) => PACKED_FIELDS.includes(field))).toEqual([]);
  });

  /** The forms of the reads in a source file that holds this SQL in a template. */
  const formsIn = (sql: string): string[] => entryReadsIn(`db.query(\`${sql}\`)`).map((read) => (read.form === "field" ? read.field : read.form === "presence" ? `has ${read.field}` : read.form));

  test.each([
    ["IS NOT NULL", "SELECT id FROM events WHERE json_type(data, '$.body') IS NOT NULL", ["has body"]],
    ["IS NULL", "SELECT id FROM events e WHERE json_type(e.data, '$.spec') IS NULL", ["has spec"]],
    ["two of them", "SELECT id FROM events WHERE (json_type(data, '$.spec') IS NOT NULL OR json_type(data, '$.body') IS NOT NULL)", ["has spec", "has body"]],
  ])("may ask only whether an entry has a packed field: %s", (_, sql, forms) => {
    expect(formsIn(sql)).toEqual(forms);
  });

  test.each([
    ["its type alone", "SELECT json_type(data, '$.body') FROM events"],
    ["its type compared with a type", "SELECT id FROM events WHERE json_type(data, '$.body') = 'text'"],
    ["its type compared by IS with a type", "SELECT id FROM events WHERE json_type(data, '$.body') IS NOT 'null'"],
    ["its value compared with NULL", "SELECT id FROM events WHERE json_extract(data, '$.body') IS NOT NULL"],
    ["its value by an arrow compared with NULL", "SELECT id FROM events WHERE data ->> '$.body' IS NULL"],
    ["a path into it compared with NULL", "SELECT id FROM events WHERE json_type(data, '$.body.part') IS NOT NULL"],
    ["its value beside a presence read", "SELECT json_extract(data, '$.body') FROM events WHERE json_type(data, '$.body') IS NOT NULL"],
  ])("still reads a packed field with %s", (_, sql) => {
    expect(formsIn(sql)).toContain("body");
  });

  test.each([
    ["a bound path", "SELECT json_extract(data, ?) FROM events", "data"],
    ["a path put together in SQL", "SELECT json_extract(data, '$.' || ?) FROM events", "data"],
    ["a path from a variable alone", "SELECT json_extract(e.data, ${PATH}) FROM events e", "data"],
    ["a quoted key", `SELECT json_extract(data, '$."body"') FROM events`, "data"],
    ["a second path in one call", "SELECT json_extract(data, '$.state', '$.body') FROM events", "data"],
    ["an arrow with a bound key", "SELECT data ->> ? FROM events", "data"],
    ["every field of an entry", "SELECT value FROM events, json_each(events.data)", "data"],
    ["a comparison of data", "SELECT id FROM events WHERE data LIKE ?", "data"],
    ["a comparison in a part of a query", "data LIKE '%' || ? || '%'", "data"],
    ["data under another name", "SELECT x.data AS held FROM events x", "data"],
    ["data among the columns", "SELECT id, data FROM events", "data"],
    ["every column of an alias", "SELECT e.* FROM events e", "whole"],
    ["every column of an alias of any name", "SELECT log.* FROM tasks JOIN events AS log ON log.record_id = tasks.id", "whole"],
    ["every column of the table by its name", "SELECT events.* FROM events", "whole"],
    ["every distinct row", "SELECT DISTINCT * FROM events", "whole"],
    ["every column with a line break before FROM", "SELECT *\n  FROM events", "whole"],
    ["every column after another", "SELECT 1 AS one, * FROM events", "whole"],
    ["every column of a join", "SELECT * FROM tasks JOIN events ON events.record_id = tasks.id", "whole"],
    ["every column of a table in a variable", "SELECT * FROM ${table}", "whole"],
    ["every column in a query cut before its table", "SELECT * ", "whole"],
    ["columns in a variable", "SELECT id, ${columns} FROM events", "whole"],
  ])("would not pass with %s", (_, sql, form) => {
    expect(formsIn(sql)).toContain(form);
  });

  test("may read a field by its name, and whole rows of other tables", () => {
    expect(formsIn("SELECT json_extract(e.data, '$.body') FROM events e")).toEqual(["body"]);
    expect(formsIn("SELECT data ->> '$.spec' FROM events WHERE json_type(data, '$.cost.usd') = 'null'")).toEqual(["spec", "cost"]);
    expect(formsIn("SELECT json_extract(data, '$.${START_ID}') FROM events")).toEqual(["${START_ID}"]);
    expect(formsIn("SELECT * FROM tasks WHERE id IN (SELECT record_id FROM events)")).toEqual([]);
    expect(formsIn("SELECT count(*) FROM events")).toEqual([]);
  });
});
