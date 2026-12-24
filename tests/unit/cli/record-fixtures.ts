// The records the doctor's setups share: each made by `newRecord` and closed after the test.
import type { Store } from "../../../src/engine/record/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

let records: TestRecord[] = [];

/** A record in a new project folder, with `settings` stored, closed after the test. */
export function newRecord(settings: Parameters<typeof openRecord>[0] = {}): TestRecord {
  const made = openRecord(settings);
  records.push(made);
  return made;
}

/** Uses the open record of the project at `dir`, one `newRecord` made. */
export function withStore<T>(dir: string, use: (store: Store) => T): T {
  const found = records.find((candidate) => candidate.dir === dir);
  if (found === undefined) throw new Error(`no record was made for ${dir}`);
  return use(found.store);
}

/** Closes every record `newRecord` made; a setup's afterEach calls it. */
export function closeRecords(): void {
  for (const made of records) made.close();
  records = [];
}
