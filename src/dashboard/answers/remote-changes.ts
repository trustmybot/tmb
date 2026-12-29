// What crosses between the record and the issue remote: the user's changes that wait, those in conflict, and what somebody else changed there.

/** A field's value; an issue's state goes with its status, under the field `state`. */
export type PendingValue = string | string[] | { state?: string; status?: string | null } | null;

/** One edit of a text on GitHub: the login, null for an account GitHub no longer names, when, and whether it is the user's own. */
export type TextEditor = { login: string | null; at: string; yours: boolean };

/** One field's change that waits for GitHub, or, in `conflict`, for the user: the value asked for, why it waits, and GitHub's value when it is in conflict with one. */
export type PendingChange = {
  id: string;
  field: string;
  value: PendingValue;
  /** What the record held when it was asked for; left out when it had never read it. */
  base?: PendingValue;
  state: "waiting" | "conflict";
  why?: string;
  askedAt: string;
  theirs?: PendingValue;
  theirsChangedAt?: string;
  theirsChangedBy?: string | null;
  /** Who edited `theirs`, newest first, where GitHub was asked; `theirsSure` says whether that is everyone. */
  theirsEditors?: readonly TextEditor[];
  theirsSure?: boolean;
  /** Replaces GitHub's value when sent back as `replace_remote`. */
  token?: string;
  /** The answer to a send of it never came, so GitHub may already hold it. */
  inDoubt?: true;
};

/**
 * One field of a refused edit that would replace a value the person was not shown; `token` replaces `theirs` when sent back as `replace_remote`.
 * A local issue's has none: its `theirs` goes back as the `base` of `mine`.
 */
export type FieldConflict = {
  field: string;
  mine: PendingValue;
  theirs: PendingValue;
  changedAt: string;
  /** Null when GitHub names nobody. */
  changedBy: string | null;
  token?: string;
  /** Who edited `theirs`, newest first, where GitHub was asked; `sure` says whether that is everyone. */
  editors?: readonly TextEditor[];
  sure?: boolean;
};

/** What the refusal of an edit in conflict holds beside its message: the fields in conflict, and the changes it left waiting. */
export type RefusedEdit = { conflicts: readonly FieldConflict[]; pending: readonly PendingChange[] };

/** An edit somebody else made on GitHub of a text of the user's: `open` waits for their answer, `kept` is answered and not on GitHub yet, and `checking`, only in a refused answer, waits until GitHub said who edited it. */
export type ShownRemoteEdit = {
  id: string;
  /** What the text is on, by its record id. */
  target: { kind: "issue" | "comment" | "note" | "decision"; id: string };
  field: "title" | "body";
  mine: string;
  theirs: string;
  /** Newest first; empty where GitHub does not say. */
  editors: readonly TextEditor[];
  /** Whether `editors` are all there were. */
  sure: boolean;
  /** Stands for `theirs` in an answer. */
  token: string;
  state: "open" | "kept" | "checking";
  /** Why the user's text, once kept, stays in tmb alone; null where a sync puts it back on GitHub. */
  why: string | null;
  /** Said where the user's own edit is the newest. */
  note?: string;
};

/** One of GET /api/remote-edits: an edited issue title that waits for the user, with its issue. */
export type EditedTitle = { on: { kind: "issue"; id: string; title: string; url: string | null; repo: string | null }; edit: ShownRemoteEdit };

/** What came of one answer; a refused one has `why`, and the edit as it stands unless it is settled. */
export type AnsweredRemoteEdit = { id: string; result: "taken" | "kept" | "refused"; why?: string; edit?: ShownRemoteEdit };

/** POST /api/remote-edits/answer; `untrusted` is the engine's word on the texts of others, there when an answer holds one. */
export type AnsweredRemoteEdits = { answers: AnsweredRemoteEdit[]; untrusted?: string };

/** An edit by somebody else that ticked required outcomes nobody confirmed; `tickedBy` is null where GitHub does not say. */
export type ShownTicks = { id: string; outcomes: Array<{ outcome: string; tickedBy: TextEditor | null }> };

export type ConfirmedTicks = { id: string; result: "confirmed" | "refused"; why?: string };

/** POST /api/ticks/confirm. */
export type AnsweredTicks = { confirmed: ConfirmedTicks[] };
