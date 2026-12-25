// The Human's edit of a mirrored issue that GitHub did not take at once: kept, so not an edit made, and answered as such.
import { type IssueUpdateResult, runningName } from "../../engine/index.ts";
import { HttpError, type Json } from "../http/index.ts";

/** An update's result when it was made; a 409 with the kept changes as `pending` when one it asked for is kept. An older change to another field is no part of it. */
export function madeOrKept(input: Json, result: IssueUpdateResult): IssueUpdateResult {
  const pending = (result.pending ?? []).filter(({ field }) => input[field] !== undefined);
  if (pending.length === 0) return result;
  const why = [...new Set(pending.flatMap((change) => change.why ?? []))];
  const dropped = Array.isArray(input.take_remote) ? input.take_remote : [];
  const message = [
    `Your change to the issue's ${pending.map(({ field }) => field).join(", ")} is kept, but not made: ${why.join("; ") || "GitHub did not take it"}.`,
    "The issue shows GitHub's value until GitHub takes yours.",
    ...(result.changed.length === 0 ? [] : [`Its ${result.changed.join(", ")} did change.`]),
    ...(dropped.length === 0 ? [] : [`Your earlier change to its ${dropped.join(", ")} is dropped.`]),
    `\`${runningName()} sync pending\` lists what waits, and takes it back.`,
  ];
  throw new HttpError(409, "refused", message.join(" "), { pending });
}
