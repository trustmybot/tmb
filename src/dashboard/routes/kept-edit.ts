// The user's edit of a mirrored issue that GitHub did not take at once: kept, so not an edit made, and answered as such.
import { changeField, changeLabel, type IssueUpdateResult, runningName } from "../../engine/index.ts";
import type { PendingChange, RefusedEdit } from "../answers/index.ts";
import { HttpError, type Json } from "../http/index.ts";

/** An update's result when it was made; a 409 with the kept changes as `pending` when one it asked for is kept. A change to another field is no part of it, nor is a later one, of a field this update did change. */
export function madeOrKept(input: Json, result: IssueUpdateResult): IssueUpdateResult {
  const asked = new Set(Object.keys(input).filter((field) => input[field] !== undefined).map(changeField));
  const made = new Set(result.changed.map(changeField));
  const pending = (result.pending ?? []).filter(({ field }) => asked.has(field) && !made.has(field));
  if (pending.length === 0) return result;
  const why = [...new Set(pending.flatMap((change) => change.why ?? []))];
  const message = [
    `Your change to the issue's ${pending.map(changeLabel).join(", ")} is kept, but not made: ${why.join("; ") || "GitHub did not take it"}.`,
    "The issue shows GitHub's value until GitHub takes yours.",
    ...(result.changed.length === 0 ? [] : [`Its ${result.changed.join(", ")} did change.`]),
    ...(result.dropped === undefined ? [] : [result.dropped]),
    `\`${runningName()} sync pending\` lists what waits, and takes it back.`,
  ];
  throw new HttpError(409, "refused", message.join(" "), { pending: pending as PendingChange[] } satisfies Pick<RefusedEdit, "pending">);
}
