// What an older tmb wrote when it could publish a local issue, note or decision itself and held a
// permission for that. Nothing writes it any more, and a record that holds it stays readable.
import { Database } from "bun:sqlite";
import type { Actor, Store } from "../../src/engine/index.ts";
import { EventLog } from "../../src/engine/record/event-log.ts";

export const ISSUE_URL = "https://github.com/trustmybot/tmb/issues/1";
export const NOTE_URL = `${ISSUE_URL}#issuecomment-1`;

const HUMAN: Actor = { kind: "human" };
const REMOTE = "github.com/trustmybot/tmb";

/** A published issue with a published note, and the grants of the permission to publish. */
export function writeOldPublishedRecord(record: { store: Store; path: string }): { issueId: string; noteId: string } {
  const { store } = record;
  const publish = (kind: "issue" | "comment", id: string, remoteId: string, remoteUrl: string) => {
    const remote = store.mirror.remoteOf(HUMAN, REMOTE);
    const db = new Database(record.path);
    try {
      new EventLog(db).update(HUMAN, kind, id, { remote, remote_id: remoteId, remote_url: remoteUrl });
    } finally {
      db.close();
    }
  };
  const issueId = store.createIssue(HUMAN, { title: "Published long ago", body: "the body" });
  publish("issue", issueId, "I1", ISSUE_URL);
  const noteId = store.appendComment(HUMAN, { issueId, kind: "note", body: "the record's words" });
  publish("comment", noteId, "C1", NOTE_URL);
  for (const role of ["planner", "worker"]) store.recordRoleChange(HUMAN, { role, permission: "issue.publish", change: "grant" });
  return { issueId, noteId };
}
