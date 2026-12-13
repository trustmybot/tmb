// What the rules scan and the close's doc review read beyond the repo: the record (issues by the
// references pages cite, their state at a time, their decisions and notes, and the names its schema
// defines) and tmb's tool catalog, which the operation table puts in the operation context.
import { recordSchemaNames, type Store } from "../../record/index.ts";
import type { RecordEntry, RulesRecord, ToolCatalog } from "../../rules/index.ts";
import type { OperationContext } from "./common.ts";

const REFERENCE = /^(?:([\w.-]+\/[\w.-]+))?#(\d+)$/;

export function rulesRecordOf(store: Store): RulesRecord {
  return {
    issueOf(ref) {
      const found = REFERENCE.exec(ref);
      if (found === null) return null;
      const wanted = found[1] === undefined ? null : `${found[1]}#${found[2]}`.toLowerCase();
      const ids = new Set(
        store.mirror
          .issuesNumbered(Number(found[2]))
          .filter((row) => {
            const held = store.getIssue(row.id)?.ref ?? null;
            return held !== null && (wanted === null || held.toLowerCase() === wanted);
          })
          .map((row) => row.id),
      );
      return ids.size === 1 ? [...ids][0]! : null;
    },
    refOf: (issueId) => store.getIssue(issueId)?.ref ?? null,
    closedAt(issueId, at) {
      const cutoff = Date.parse(at);
      let closedAt: string | null = null;
      for (const event of store.history(issueId)) {
        if (event.recordId !== issueId || Date.parse(event.at) > cutoff) continue;
        if (event.data.state === "closed") closedAt = event.at;
        else if (event.data.state === "open") closedAt = null;
      }
      return closedAt;
    },
    entries: (issueId) =>
      store
        .listComments(issueId)
        .filter((comment): comment is typeof comment & { kind: RecordEntry["kind"] } => comment.kind === "decision" || comment.kind === "note")
        .map((comment) => ({ id: comment.id, kind: comment.kind, body: comment.body, createdAt: comment.createdAt })),
    schemaNames: recordSchemaNames(),
  };
}

/** The tool catalog in the context; `user` names the caller in the error when a caller left it out, a wiring defect. */
export function toolCatalogOf(context: OperationContext, user: string): ToolCatalog {
  if (context.toolCatalog === undefined) throw new Error(`${user} needs the tool catalog in its operation context: call it through the operation table (OPERATIONS or runTool), or give it toolCatalog()`);
  return context.toolCatalog;
}
