// The edits found on the remote of the user's own texts, an issue's title or body or the body of a comment, a note or a decision, that
// the record does not take before it is known who made them: one live row per text, folded from events. Whose text one is and which
// texts go through here is decided in tools/handlers/mirrored-issue.ts, and the syncer asks who made each edit; this file compares the
// texts, and finds and writes the rows.
import { createHash } from "node:crypto";
import type { Actor } from "./actor.ts";
import { type AttributionColumns, readAttribution } from "./attribution.ts";
import type { EventLog } from "./event-log.ts";
import { isUnderWay } from "./pending-changes.ts";
import { unticked } from "./required-outcomes.ts";
import { LIVE_REMOTE_EDIT_STATES, type RemoteEditState } from "./values.ts";

/** A text of the user's that the remote holds too: an issue's title or body, or a comment's body. */
export type TextField = "title" | "body";
/** What a text is on: an issue, or a comment, a note or a decision by its comment's id. */
export type TextOwner = { issueId: string; commentId?: undefined } | { commentId: string; issueId?: undefined };
/** One edit of a text: the login, null for an account the remote no longer names, when, and whether it is one of the user's own logins. */
export type TextEditor = { login: string | null; at: string; yours: boolean };
/** An edit as its row keeps it; `ticked` has the required outcomes it ticked, on a `ticked` row alone. */
type KeptEditor = TextEditor & { ticked?: readonly string[] };

/** A blank title on the remote still makes an issue the record can show. */
export const UNTITLED = "(untitled)";

/** A title or a body as one text, equal for two that say the same on the remote: a title without the white space around it, a body whatever its line endings and trailing white space. */
export function textKey(field: TextField, text: string): string {
  if (field === "title") return text.trim() === "" ? UNTITLED : text.trim();
  return text.replace(/\r\n?/g, "\n").trimEnd();
}

/** A text without the attribution line it ends with. */
export const unattributed = (field: TextField, text: string): string => (field === "title" ? text : (readAttribution(text)?.text ?? text));
/** Whether two texts say the same, whatever attribution line each ends with. */
export const isSameText = (field: TextField, one: string, other: string): boolean => textKey(field, unattributed(field, one)) === textKey(field, unattributed(field, other));

/** Whether two bodies differ in the state of their checkboxes alone: the same lines, some items of a list ticked or unticked. */
export function isTicksAlone(one: string, other: string): boolean {
  const [before, after] = [one, other].map((body) => textKey("body", unattributed("body", body)).split("\n")) as [string[], string[]];
  return before.length === after.length && before.every((line, at) => unticked(line) === unticked(after[at]!));
}

/** The token that stands for one value of a field at an address, by the value's key. */
export const valueToken = (url: string, field: string, key: string): string => createHash("sha256").update(JSON.stringify([url, field, key])).digest("hex").slice(0, 16);
/** The token of a title or a body, the same one the writer gives that value (`tokenOf` in syncer/remote-values.ts). */
export const textToken = (url: string, field: TextField, text: string): string => valueToken(url, field, JSON.stringify(textKey(field, text)));

export type RemoteEdit = {
  id: string;
  /** The issue the text is on, or null for a comment's; exactly one of the two is set. */
  issueId: string | null;
  commentId: string | null;
  field: TextField;
  /** The remote's text, a body without its attribution line. */
  theirs: string;
  /** What that line says, for the row to take with the text. */
  attribution: AttributionColumns;
  /** Who made the edits the state was judged by, newest first; null while the remote is still to be asked about this text. */
  editors: readonly KeptEditor[] | null;
  /** Whether those are all of them; null with `editors`. */
  sure: boolean | null;
  /** Stands for `theirs`, for the user's answer. */
  token: string;
  state: RemoteEditState;
  /** Of a `kept` row, why the user's text was not put back on the remote at the last try; null before one, and in any other state. */
  why: string | null;
  /** Whether the remote refused the user's text for good, so it is not sent again before they answer anew or the setting changes. */
  isRefused: boolean;
  /** Until when a send of the user's text may still reach the remote; null with none on its way. */
  sendingUntil: string | null;
  /** The remote's time of the item when it showed this text. */
  remoteUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** A text as the remote shows it now, and the record's own. `address` is the item's on the remote. */
export type ArrivedText = { field: TextField; inForce: string; theirs: string; attribution: AttributionColumns; address: string; remoteUpdatedAt: string | null };

/** How a text that was asked about is settled. `tickers` has which of `editors` ticked each required outcome, where that is known. */
export type RemoteEditJudgment = { state: "open" | "ticked" | "taken" | "gone"; editors: readonly TextEditor[]; sure: boolean; tickers?: ReadonlyMap<string, TextEditor> };

type RemoteEditRow = AttributionColumns & {
  id: string;
  issue_id: string | null;
  comment_id: string | null;
  field: TextField;
  theirs: string;
  editors: string | null;
  sure: number | null;
  token: string;
  state: RemoteEditState;
  why: string | null;
  refused: number | null;
  sending_until: string | null;
  remote_updated_at: string | null;
  created_at: string;
  updated_at: string;
};

/** The editors of a row; one an older tmb kept does not say whose it is, and was somebody else's. */
export const keptEditors = (json: string): KeptEditor[] => (JSON.parse(json) as (Omit<KeptEditor, "yours"> & { yours?: boolean })[]).map((editor) => ({ ...editor, yours: editor.yours === true }));

const toRemoteEdit = (row: RemoteEditRow): RemoteEdit => ({
  id: row.id,
  issueId: row.issue_id,
  commentId: row.comment_id,
  field: row.field,
  theirs: row.theirs,
  attribution: { decided_by: row.decided_by, agent_family: row.agent_family },
  editors: row.editors === null ? null : keptEditors(row.editors),
  sure: row.sure === null ? null : row.sure === 1,
  token: row.token,
  state: row.state,
  why: row.why,
  isRefused: row.refused === 1,
  sendingUntil: row.sending_until,
  remoteUpdatedAt: row.remote_updated_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const LIVE = `state IN (${LIVE_REMOTE_EDIT_STATES.map((state) => `'${state}'`).join(", ")})`;
const NO_ANSWER = { editors: null, sure: null } as const;
/** What was said of a try to put the user's text back, over once another text or answer stands. */
const NOT_TRIED = { why: null, refused: null } as const;

/** The user's answer to an edit: whose text stays. */
export type RemoteEditAnswer = "remote" | "mine";

export class RemoteEditRepository {
  constructor(private readonly log: EventLog) {}

  /**
   * Takes note of a text the remote shows, and answers whether it is another than the record's, which the record then keeps. Another
   * text makes the live row, or takes its place in the one there is, to be asked about; the same text as the record's ends that row. One
   * noted already, or found before to be no edit, writes nothing. A comment found blank at another time than the one it was settled at was
   * blanked anew, maybe by somebody else; an issue's time moves with each comment on it, so it says nothing of the text.
   */
  arrive(actor: Actor, owner: TextOwner, { field, inForce, theirs, attribution, address, remoteUpdatedAt }: ArrivedText): boolean {
    return this.log.transaction(() => {
      if (isSameText(field, inForce, theirs)) {
        this.end(actor, owner, field);
        return false;
      }
      const newest = this.newestOf(owner, field);
      const live = newest !== null && isLive(newest) ? newest : null;
      const token = textToken(address, field, theirs);
      const isKnown = newest?.token === token && (live !== null || (isNoEdit(newest) && (!isBlankComment(newest) || newest.remoteUpdatedAt === remoteUpdatedAt)));
      if (isKnown) return true;
      const text = { theirs, ...attribution, token, remote_updated_at: remoteUpdatedAt };
      if (live === null) this.log.create(actor, "remote_edit", { issue_id: owner.issueId ?? null, comment_id: owner.commentId ?? null, field, ...text, state: "checking" });
      else this.log.update(actor, "remote_edit", live.id, { ...text, ...NO_ANSWER, ...(live.state === "kept" ? { state: "checking", ...NOT_TRIED } : {}) });
      return true;
    });
  }

  /** Ends the live row of a text, if it has one: the record holds what the remote does. */
  end(actor: Actor, owner: TextOwner, field: TextField): void {
    this.log.transaction(() => {
      const live = this.liveOf(owner, field);
      if (live !== null) this.log.update(actor, "remote_edit", live.id, { state: "gone" });
    });
  }

  /** Settles the row whose text was asked about, and answers whether it still was the one to settle: a text that arrived since, or an end, makes it another. */
  judge(actor: Actor, { id, token }: Pick<RemoteEdit, "id" | "token">, { state, editors, sure, tickers }: RemoteEditJudgment): boolean {
    return this.log.transaction(() => {
      const now = this.get(id);
      if (now === null || !isLive(now) || now.token !== token || now.editors !== null) return false;
      const tickedBy = ({ login, at }: TextEditor): string[] => [...(tickers ?? [])].flatMap(([outcome, by]) => (by.login === login && by.at === at ? [outcome] : []));
      const kept = state !== "ticked" ? editors : editors.map((editor): KeptEditor => ({ ...editor, ticked: tickedBy(editor) }));
      this.log.update(actor, "remote_edit", id, { ...(now.state === state ? {} : { state }), editors: JSON.stringify(kept), sure });
      return true;
    });
  }

  /** Settles a row as the user answered: the remote's text is `taken`, or their own `kept`. `said` are their words, where an agent passed them on; the event keeps them. */
  answer(actor: Actor, id: string, keep: RemoteEditAnswer, said?: string): void {
    this.log.update(actor, "remote_edit", id, { state: keep === "remote" ? "taken" : "kept", ...NOT_TRIED, ...(said === undefined ? {} : { said }) });
  }

  /** Says why the user's text of a `kept` row was not put back; `isRefused` where the remote refused it for good. Writes nothing the row says already. */
  noteUnsent(actor: Actor, { id, token }: Pick<RemoteEdit, "id" | "token">, why: string | null, isRefused = false): void {
    this.log.transaction(() => {
      const now = this.get(id);
      if (now === null || now.state !== "kept" || now.token !== token || (now.why === why && now.isRefused === isRefused)) return;
      this.log.update(actor, "remote_edit", id, { why, refused: isRefused });
    });
  }

  /** Marks that the user's text of a `kept` row is on its way to the remote, `until` when it may still arrive there. */
  beginSend(actor: Actor, id: string, until: string): void {
    this.log.update(actor, "remote_edit", id, { sending_until: until });
  }

  /** Says that a send is over: the remote answered it, or it never left. */
  endSend(actor: Actor, id: string): void {
    this.log.update(actor, "remote_edit", id, { sending_until: null });
  }

  /** Records, once, that the outcomes an edit ticked are all that keeps its issue open. */
  holdClose(actor: Actor, id: string, why: string): void {
    if (this.get(id)?.why === null) this.log.update(actor, "remote_edit", id, { why });
  }

  /** Records that the outcomes an edit ticked are confirmed. */
  confirm(actor: Actor, id: string): void {
    this.log.update(actor, "remote_edit", id, { state: "taken" });
  }

  /** The edits of an issue's body that ticked an outcome and are not confirmed, the oldest first. */
  tickedOn(issueId: string): RemoteEdit[] {
    return (this.log.db.query("SELECT * FROM remote_edits WHERE issue_id = ? AND state = 'ticked' ORDER BY id").all(issueId) as RemoteEditRow[]).map(toRemoteEdit);
  }

  get(id: string): RemoteEdit | null {
    const row = this.log.db.query("SELECT * FROM remote_edits WHERE id = ?").get(id) as RemoteEditRow | null;
    return row === null ? null : toRemoteEdit(row);
  }

  /** Whether the edit of this token was the text's last, and is over as the remote shows the record's text again. */
  isPutBack(owner: TextOwner, field: TextField, token: string | null): boolean {
    const newest = this.newestOf(owner, field);
    return newest?.state === "gone" && newest.token === token;
  }

  /** The live row of a text; null when it has none. */
  liveOf(owner: TextOwner, field: TextField): RemoteEdit | null {
    const newest = this.newestOf(owner, field);
    return newest !== null && isLive(newest) ? newest : null;
  }

  /** The live rows of an issue and its comments, or of a pull request's comments, the oldest first. */
  on(place: { issueId: string } | { pullRequestId: string }): RemoteEdit[] {
    const [where, id] = "issueId" in place ? ["coalesce(remote_edits.issue_id, comments.issue_id)", place.issueId] : ["comments.pull_request_id", place.pullRequestId];
    const rows = this.log.db.query(`SELECT remote_edits.* FROM remote_edits LEFT JOIN comments ON comments.id = remote_edits.comment_id WHERE remote_edits.${LIVE} AND ${where} = ? ORDER BY remote_edits.id`).all(id) as RemoteEditRow[];
    return rows.map(toRemoteEdit);
  }

  /** Every row in one state, the oldest first. */
  inState(state: RemoteEditState): RemoteEdit[] {
    return (this.log.db.query("SELECT * FROM remote_edits WHERE state = ? ORDER BY id").all(state) as RemoteEditRow[]).map(toRemoteEdit);
  }

  /** The live rows whose editors the remote is still to be asked for, the oldest first; not those of an item gone from the remote. */
  toAsk(): RemoteEdit[] {
    const rows = this.log.db
      .query(
        `SELECT remote_edits.* FROM remote_edits LEFT JOIN comments ON comments.id = remote_edits.comment_id
         LEFT JOIN issues ON issues.id = coalesce(remote_edits.issue_id, comments.issue_id) LEFT JOIN pull_requests ON pull_requests.id = comments.pull_request_id
         WHERE remote_edits.${LIVE} AND remote_edits.editors IS NULL
         AND coalesce(comments.remote_gone_at, issues.remote_gone_at, pull_requests.remote_gone_at) IS NULL ORDER BY remote_edits.id`,
      )
      .all() as RemoteEditRow[];
    return rows.map(toRemoteEdit);
  }

  private newestOf({ issueId, commentId }: TextOwner, field: TextField): RemoteEdit | null {
    const row = this.log.db
      .query(`SELECT * FROM remote_edits WHERE ${issueId === undefined ? "comment_id" : "issue_id"} = ? AND field = ? ORDER BY id DESC LIMIT 1`)
      .get(issueId ?? commentId!, field) as RemoteEditRow | null;
    return row === null ? null : toRemoteEdit(row);
  }
}

/** Whether an edit left a comment with no text, which the record cannot hold. */
export const isBlankComment = ({ commentId, theirs }: Pick<RemoteEdit, "commentId" | "theirs">): boolean => commentId !== null && theirs.trim() === "";

/** Whether an edit waits for the user: the remote said of its text who made it, and nobody answered. */
export const isOpenEdit = ({ state, editors }: Pick<RemoteEdit, "state" | "editors">): boolean => state === "open" && editors !== null;

/** Whether the user's text is being put back at `now`. A send whose end was never told is over once its time ran out. */
export const isPutBackUnderWay = ({ sendingUntil }: Pick<RemoteEdit, "sendingUntil">, now: number): boolean => sendingUntil !== null && isUnderWay(sendingUntil, now);

const isLive = ({ state }: { state: RemoteEditState }): boolean => (LIVE_REMOTE_EDIT_STATES as readonly RemoteEditState[]).includes(state);
/** Whether a row ended as the remote says its text was never edited, so the same text is no news. */
const isNoEdit = ({ state, editors, sure }: RemoteEdit): boolean => state === "gone" && sure === true && editors?.length === 0;
