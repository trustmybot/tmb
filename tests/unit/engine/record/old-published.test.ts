// A record an older tmb wrote into, when it could publish a local issue, note or decision itself and
// held a permission for that: it still opens, shows the addresses, and nothing shows the permission.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { effectivePermissions, PERMISSIONS } from "../../../../src/engine/index.ts";
import { history, issueGet, roleList } from "../../../../src/engine/tools/handlers/index.ts";
import { ISSUE_URL, NOTE_URL, writeOldPublishedRecord } from "../../../lib/old-publish.ts";
import { openRecord } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;

describe("a record an older tmb published into", () => {
  test("opens, rebuilds, and shows the issue's address in the tools and the note's in its history", () => {
    const first = openRecord();
    let store = first.store;
    const { issueId, noteId } = writeOldPublishedRecord(first);
    store.close();
    const reopened = openRecord({}, first.dir);
    store = reopened.store;
    try {
      store.rebuildProjections();
      expect(issueGet(store, HUMAN, { id: issueId }).issue).toMatchObject({ remoteUrl: ISSUE_URL, ref: "trustmybot/tmb#1" });
      expect(issueGet(store, HUMAN, { id: "trustmybot/tmb#1" }).comments.map((comment) => [comment.kind, comment.body])).toEqual([["note", "the record's words"]]);
      expect(history(store, HUMAN, { id: noteId }).map((event) => event.data.remote_url)).toContain(NOTE_URL);
    } finally {
      reopened.close();
      first.close();
    }
  });

  test("its grants of the permission that is gone show in no role and give nothing", () => {
    const record = openRecord();
    try {
      writeOldPublishedRecord(record);
      expect(Object.keys(PERMISSIONS)).not.toContain("issue.publish");
      expect(roleList(record.store, HUMAN, {}).flatMap((role) => role.permissions)).not.toContain("issue.publish");
      expect([...effectivePermissions("planner", record.store.listRoleChanges())]).not.toContain("issue.publish");
    } finally {
      record.close();
    }
  });
});
