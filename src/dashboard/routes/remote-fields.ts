// Which of an issue's sidebar fields the Human changes on the remote instead of here: the engine's
// own rule, asked by handing its issue_update a change to each field and keeping what it refuses.
import { type Actor, HandlerError, type OperationContext, OPERATIONS } from "../../engine/index.ts";
import type { RecordQueries } from "../record/index.ts";

/** A changed value for each field the sidebar edits. */
const CHANGES = {
  assignees: (now: unknown) => [...(now as string[]), "someone else"],
  labels: (now: unknown) => [...(now as string[]), "another label"],
  type: (now: unknown) => `Not ${String(now)}`,
  priority: (now: unknown) => (now === "low" ? "high" : "low"),
} as const;

/** None for a local issue. Nothing is ever changed: the store is read-only, and the remote's writer here takes no change. */
export async function fieldsChangedOnRemote(queries: RecordQueries, actor: Actor, context: OperationContext, issue: Record<string, unknown>): Promise<string[]> {
  if (issue.remote_id === null) return [];
  const refused = async ([field, changeOf]: [string, (now: unknown) => unknown]): Promise<boolean> => {
    let reachedRemote = false;
    const remoteIssues = async () => ((reachedRemote = true), { ok: false as const, why: "only asked" });
    try {
      await queries.onReadOnlyStore((store) => OPERATIONS.issue_update.run(store, actor, { id: issue.id, [field]: changeOf(issue[field]) }, { ...context, remoteIssues }));
      return false;
    } catch (error) {
      return error instanceof HandlerError && error.code === "refused" && !reachedRemote;
    }
  };
  const fields = Object.entries(CHANGES);
  const answers = await Promise.all(fields.map(refused));
  return fields.filter((_, i) => answers[i]).map(([field]) => field);
}
