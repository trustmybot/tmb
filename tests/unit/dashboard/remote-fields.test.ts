// The dashboard's check of which sidebar fields the Human changes on the remote instead of here asks the engine over a connection that
// can write nothing, so what it asks may write nothing.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { fieldsChangedOnRemote } from "../../../src/dashboard/routes/remote-fields.ts";
import { mirrorRow } from "../../lib/mirrored-rows.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;
const REMOTE = "github.com/o/r";

let record: TestRecord;
let db: Database;
beforeEach(() => {
  record = openRecord();
  db = new Database(record.path, { readonly: true });
});
afterEach(() => {
  db.close();
  record.close();
});

test.each([
  ["that sends fields", { direction: "bidirectional", push: ["fields"] }, []],
  ["that only pulls", { direction: "pull" }, ["assignees", "labels", "type", "priority"]],
])("with a sync %s, each field's change is judged with no error of the database", async (_name, issues, expected) => {
  record.set("sync", { issues });
  const id = mirrorRow(record.store, REMOTE, "issue", "I1", { title: "Mirrored", state: "open", remote_url: `https://${REMOTE}/issues/1`, remote_updated_at: "2026-11-30T00:00:00Z", labels: [], assignees: [] });
  // A guard that is over, which an edit that is sent would end.
  record.store.remoteGuards.set(id, "labels", { setAt: "2026-11-30T00:00:00Z", sent: true, read: true });
  const queries = new RecordQueries(db);
  const errors: unknown[] = [];
  const ask = queries.onReadOnlyStore.bind(queries);
  queries.onReadOnlyStore = ((use) => Promise.resolve(ask(use)).catch((error: unknown) => (errors.push(error), Promise.reject(error)))) as typeof queries.onReadOnlyStore;
  const issue = queries.issueDetail(id)!.issue as Record<string, unknown>;
  expect(await fieldsChangedOnRemote(queries, HUMAN, { projectDir: record.dir }, issue)).toEqual(expected);
  expect(errors).toHaveLength(4);
  // The engine's own refusals have a code of its list; an error of the database has another, or none.
  expect(errors.filter((error) => !["refused", "invalid_input"].includes((error as { code?: string }).code ?? ""))).toEqual([]);
  expect(record.store.remoteGuards.get(id, "labels")).toMatchObject({ read: true });
});
