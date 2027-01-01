// `tmb doctor` gives the record's size, and past a size says what fills it.
import { Database } from "bun:sqlite";
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LEFT_OUT_OF_QUICK_CHECKS, runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { LARGE_RECORD_BYTES, recordSizeCheck } from "../../../src/cli/commands/doctor/record-size-check.ts";
import type { TestRecord } from "../../lib/record.ts";
import { env, HUMAN, newRecord, setUpEachTest } from "./doctor-use-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const KB = 1024;
const SMALL = { limit: 100 * KB };

/** A record whose log is mostly issues: each body is in the log, the issues table and the search. Its words repeat nothing, so that packing leaves the log large. */
function filledRecord(): TestRecord {
  const made = newRecord();
  for (let n = 0; n < 20; n++) made.store.createIssue(HUMAN, { title: `issue ${n}`, body: Array.from({ length: 400 }, (_, word) => createHash("sha256").update(`${n} ${word}`).digest("hex")).join(" ") });
  return made;
}
/** The same record with its -wal file moved into it, so the file alone holds everything. */
function settledRecord(): TestRecord {
  const made = filledRecord();
  const db = new Database(made.path);
  db.run("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return made;
}
const check = (made: TestRecord, options: Parameters<typeof recordSizeCheck>[2] = SMALL) => recordSizeCheck(made.dir, made.store, options);
/** The record's store, failing the test when it is asked what fills the file. */
const unscanned = (made: TestRecord) => new Proxy(made.store, { get: (store, key) => (key === "filledBy" ? () => { throw new Error("the file was scanned"); } : Reflect.get(store, key)) });

test("below the size the check passes with the size of the file and its -wal file, and scans nothing", () => {
  const made = filledRecord();
  const size = statSync(made.path).size + statSync(`${made.path}-wal`).size;
  const at = recordSizeCheck(made.dir, unscanned(made), { limit: size });
  expect(at).toMatchObject({ check: "record size", scope: "project", status: "ok" });
  expect(at.summary).toMatch(/^the record takes [\d.]+ [KM]B$/);
  expect(at.details).toBeUndefined();
  expect(() => recordSizeCheck(made.dir, unscanned(made), { limit: size - 1 })).toThrow("the file was scanned");
});

test("doctor runs the check, with 500 MB as the size", () => {
  const made = filledRecord();
  expect(LARGE_RECORD_BYTES).toBe(500 * KB * KB);
  expect(runChecks(env(made.dir)).filter((finding) => finding.check === "record size")).toEqual([check(made, {})]);
});

test("past the size it warns with the three largest groups and the kinds that fill the log", () => {
  const found = check(settledRecord());
  expect(found.status).toBe("warn");
  expect(found.summary).toMatch(/^the record takes [\d.]+ [KM]B, more than 100 KB$/);
  const groups = found.details!.filter((line) => /\(\d+%\)/.test(line));
  expect(groups).toHaveLength(3);
  expect(groups.map((line) => line.split(":")[0]).sort()).toEqual(["issues", "the change log", "the full-text search"]);
  expect(groups.find((line) => line.startsWith("the change log"))).toMatch(/the kinds of entry that take most of it: issue \d+%/);
  expect(found.fix).toEqual({ say: "shown only: the record works at this size, and nothing in it may be deleted" });
  expect(found.details!.join("\n")).not.toMatch(/free space|-wal|copies/);
});

test("without dbstat the sizes are an estimate, and say so", () => {
  const { details } = check(settledRecord(), { ...SMALL, dbstat: false });
  expect(details![0]).toContain("estimate");
  expect(details!.slice(1).map((line) => line.split(":")[0]).sort()).toEqual(["issues", "the change log", "the full-text search"]);
  for (const line of details!.slice(1)) expect(line).toMatch(/: about [\d.]+ [KM]B \(\d+%\)/);
});

test("every copy beside the record is named with its size and its side files, whoever made it, and no other file", () => {
  const made = filledRecord();
  const folder = path.dirname(made.path);
  for (const name of ["trajectory.before-upgrade.db", "trajectory.db.broken-20270101T000000Z", "trajectory.db.recovered-20270101T000000Z", "trajectory.mine.db", "trajectory.mine.db-wal", "other.db", "trajectory-notes.txt"]) writeFileSync(path.join(folder, name), "x".repeat(2 * KB));
  const copies = check(made).details!.at(-1)!;
  expect(copies).toBe("copies of the record beside it, not counted above: 10 KB, which are the user's to delete: trajectory.mine.db (4.0 KB), trajectory.before-upgrade.db (2.0 KB), trajectory.db.broken-20270101T000000Z (2.0 KB), trajectory.db.recovered-20270101T000000Z (2.0 KB)");
});

test("free space is named when it is a large share of the file", () => {
  const made = filledRecord();
  const db = new Database(made.path);
  db.run("CREATE TABLE filler (data BLOB)");
  db.run("INSERT INTO filler VALUES (zeroblob(4000000))");
  db.run("DROP TABLE filler");
  db.close();
  expect(check(made).details!.find((line) => line.startsWith("free space"))).toMatch(/^free space in the file: 3\.8 MB \(\d+%\), which new entries fill, or tmb gives back to the disk at a later start$/);
});

test("the -wal file is named when it is a large share of the size", () => {
  const made = filledRecord();
  const bytes = statSync(`${made.path}-wal`).size;
  const share = Math.round((bytes / (bytes + statSync(made.path).size)) * 100);
  expect(share).toBeGreaterThan(20);
  expect(check(made).details!.filter((line) => line.startsWith("the record's -wal file"))).toEqual([expect.stringMatching(new RegExp(`: [\\d.]+ [KM]B \\(${share}%\\), which holds the newest changes until SQLite moves them into the record$`))]);
});

test("a session start's checks leave it out, as nothing ends the warning", () => {
  const made = filledRecord();
  const names = (skip?: ReadonlySet<string>) => runChecks(env(made.dir), skip).map((finding) => finding.check);
  expect(names()).toContain("record size");
  expect(names(LEFT_OUT_OF_QUICK_CHECKS)).not.toContain("record size");
});
