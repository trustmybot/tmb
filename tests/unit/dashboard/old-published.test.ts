// A record an older tmb wrote into, when it could publish a local issue itself: the dashboard still
// shows the issue's address.
import { Database } from "bun:sqlite";
import { expect, setDefaultTimeout, test } from "bun:test";
import { RecordQueries } from "../../../src/dashboard/record/queries.ts";
import { ISSUE_URL, writeOldPublishedRecord } from "../../lib/old-publish.ts";
import { openRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

test("the dashboard shows the address of an issue an older tmb published", () => {
  const record = openRecord();
  try {
    const { issueId } = writeOldPublishedRecord(record);
    const db = new Database(record.path, { readonly: true });
    try {
      expect((new RecordQueries(db).issueDetail(issueId) as { issue: Record<string, unknown> }).issue.remote_url).toBe(ISSUE_URL);
    } finally {
      db.close();
    }
  } finally {
    record.close();
  }
});
