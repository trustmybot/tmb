import { HandlerError } from "../platform/index.ts";
import type { FieldValue, PendingChange, TextEditor } from "../record/index.ts";

export { HandlerError, type HandlerErrorCode } from "../platform/index.ts";

/**
 * One field of a change that would replace a value on the remote the person was not shown: the value asked for, the remote's, each a state
 * with its status under the field `state`, when it was set and by which login, null when the remote names none, and the token that replaces that value.
 * `editors` are who edited a title or body of the user's since the text in force, newest first, where the remote was asked, and `sure` says whether that is all of them.
 * A local issue's has no login and no token: `theirs` is then what the record holds, and is passed as the `base` of the edit that replaces it.
 */
export type FieldConflict = { field: string; mine: FieldValue; theirs: FieldValue; changedAt: string; changedBy: string | null; token?: string; editors?: readonly TextEditor[]; sure?: boolean };

/** A change that waits for the remote or for the Human, as an answer gives it: a milestone by its title, a state with its status under the field `state`, and `token` to replace `theirs` with. */
export type ShownPendingChange = {
  id: string;
  field: string;
  /** Left out, as `base` and `theirs` are, of a change to the title or the body of an issue whose text is withheld. */
  value?: PendingChange["value"];
  /** What the record held when it was asked for; left out when it had never read it. */
  base?: PendingChange["value"];
  state: PendingChange["state"];
  why?: string;
  askedAt: string;
  theirs?: PendingChange["value"];
  theirsChangedAt?: string;
  theirsChangedBy?: string | null;
  /** Who edited `theirs`, as in `FieldConflict`. */
  theirsEditors?: readonly TextEditor[];
  theirsSure?: boolean;
  token?: string;
  /** The answer to a send of it never came, so the remote may already hold it. */
  inDoubt?: true;
};

/** The refusal of a change in conflict with the remote; `conflicts` is what its message says, as data for a page, and `pending` the change as it is kept. */
export class ConflictError extends HandlerError {
  constructor(
    message: string,
    readonly conflicts: readonly FieldConflict[],
    readonly pending: readonly ShownPendingChange[],
  ) {
    super("refused", message);
  }
}

/** The refusal of a change to a mirrored issue that nothing but the missing way to its remote stops. */
export class NoRemoteWriterError extends HandlerError {}
