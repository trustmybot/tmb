// A record an older tmb wrote into, when it could publish a local issue and note itself: the syncer
// follows the published issue and keeps the note's text.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Folder } from "../../../src/syncer/index.ts";
import { writeOldPublishedRecord } from "../../lib/old-publish.ts";
import { openRecord } from "../../lib/record.ts";
import { changes } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

test("the syncer follows the published issue and leaves a published note's text as the record holds it", () => {
  const record = openRecord();
  try {
    const { issueId, noteId } = writeOldPublishedRecord(record);
    new Folder(record.store, ".").fold(changes());
    expect(record.store.getIssue(issueId)!.title).toBe(changes().issues[0]!.title);
    expect(record.store.listComments(issueId)).toMatchObject([{ id: noteId, kind: "note", body: "the record's words" }]);
  } finally {
    record.close();
  }
});
