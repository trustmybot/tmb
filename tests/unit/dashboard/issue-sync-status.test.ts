import { Database } from "bun:sqlite";
import { expect, setDefaultTimeout, test } from "bun:test";
import { openRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

test("the status comes from the issue's address on the remote: the record's issues have no column for it", () => {
  const record = openRecord();
  const db = new Database(record.path, { readonly: true });
  try {
    const columns = (db.query("PRAGMA table_info(issues)").all() as Array<{ name: string }>).map((column) => column.name);
    expect(columns).toContain("remote_url");
    expect(columns.filter((name) => /sync/i.test(name))).toEqual([]);
  } finally {
    db.close();
    record.close();
  }
});
