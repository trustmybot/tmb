// The texts the user kept over somebody else's edit on the remote, put back there: one PATCH of a title or a body, right after the item was
// read. Only the very text the user answered is replaced. One that holds the record's text already ends the row, so a repeat after an answer
// that never came sends nothing, and while it may still arrive nothing else of the user's is sent to that text; any other text is noted as arrived, and the user is asked anew.
import { isPutBackUnderWay, keptTextBlocked, loginsByRepo, loginsOfText, messageOf, type MirroredRow, type RemoteEdit, repoOfPost, sentBody, SENDING_MS, type Store, SYNCER, userLogins } from "../engine/index.ts";
import type { Folder } from "./fold.ts";
import { type ItemKind, itemPath, type Repo, remoteName, toComment, toIssue } from "./github.ts";
import { readItem } from "./reader.ts";
import { numberInUrl } from "./remote-values.ts";
import { type Answer, type Ask, neverLeft, type Send } from "./transport.ts";
import type { RemoteComment, RemoteIssue } from "./types.ts";
import { refusalOf, refused } from "./writer.ts";

type Place = { kind: Extract<ItemKind, "issue" | "comment" | "review_comment">; number: number };

const COMMENT_IN_URL = /#(issuecomment-|discussion_r)(\d+)$/;
/** The address of an issue, or of a comment by the number the remote gave it; null where the record holds none. */
function placeOf({ issueId }: RemoteEdit, row: MirroredRow): Place | null {
  if (issueId !== null) {
    const number = numberInUrl(String(row.remote_url));
    return number === null ? null : { kind: "issue", number };
  }
  const found = COMMENT_IN_URL.exec(String(row.url));
  return found === null ? null : { kind: found[1] === "discussion_r" ? "review_comment" : "comment", number: Number(found[2]) };
}

/** Whether the next kept text is tried, not once the remote answers for none, until the time it named, if any. */
type Outcome = { goOn: boolean; waitUntil: string | null };
const GO_ON: Outcome = { goOn: true, waitUntil: null };

type KeptTexts = { store: Store; repo: Repo; path: string; ask: Ask; send: Send; folder: Folder; clock: () => Date };

/**
 * Puts back each text of the repo that the user kept, where its sync direction is `bidirectional`, and asks the remote nothing with none. One the
 * remote refused for good waits for another answer or setting, any other failure for the next poll, each saying why. One whose text a
 * change of the user's own is to replace is left to that change. Answers the time the remote asked to wait until, null when it did not.
 */
export async function sendKeptTexts(texts: KeptTexts): Promise<string | null> {
  const { store, repo, path } = texts;
  const repoId = store.findRepo(path);
  const remote = remoteName(repo).toLowerCase();
  for (const edit of store.remoteEdits.inState("kept")) {
    const row = rowOf(store, edit);
    if (repoOfPost(store, row) !== repoId || String(row.remote).toLowerCase() !== remote) continue;
    const outcome = await sendOne(texts, edit).catch((error: unknown): Outcome => {
      store.remoteEdits.noteUnsent(SYNCER, edit, `tmb failed to send it: ${messageOf(error)}`);
      return GO_ON;
    });
    if (!outcome.goOn) return outcome.waitUntil;
  }
  return null;
}

const rowOf = (store: Store, { issueId, commentId }: RemoteEdit): MirroredRow => (issueId === null ? store.mirror.rowOf("comment", commentId!) : store.mirror.rowOf("issue", issueId))!;

/** The kept row as it is now, where its text may go out: still the one answered, with no change of the user's own to the same text. Null else. */
function sendable(store: Store, { id, token }: RemoteEdit): RemoteEdit | null {
  const now = store.remoteEdits.get(id)!;
  const isMet = now.issueId !== null && store.pendingChanges.live(now.issueId).some(({ field }) => field === now.field);
  return now.state !== "kept" || now.token !== token || isMet ? null : now;
}

async function sendOne({ store, repo, ask, send, folder, clock }: KeptTexts, edit: RemoteEdit): Promise<Outcome> {
  /** Says why the text stays in tmb for now, `isRefused` for good, and goes on with the next one. */
  const leave = (why: string, isRefused = false): Outcome => {
    store.remoteEdits.noteUnsent(SYNCER, edit, why, isRefused);
    return GO_ON;
  };
  const blocked = keptTextBlocked(store, edit);
  if (blocked !== null) return leave(blocked);
  if (edit.isRefused || sendable(store, edit) === null) return GO_ON;
  const row = rowOf(store, edit);
  const repoId = String(repoOfPost(store, row));
  const logins = userLogins(store, remoteName(repo), loginsByRepo(store)(repoId));
  if (loginsOfText(store, edit.issueId === null ? "comment" : "issue", row, logins) === null) return leave("the account in force is not the one whose text this is");
  const place = placeOf(edit, row);
  if (place === null) return leave("the record holds no address for it on GitHub", true);
  const item = edit.issueId === null ? "comment" : "issue";

  const read = await readItem({ repo, ask, kind: place.kind, number: place.number, now: clock() });
  if (!read.ok) return { ...leave(read.why), goOn: read.cannot === "failed" && read.waitUntil === null, waitUntil: read.waitUntil };
  if (read.gone) return leave(`the ${item} is gone from GitHub, deleted or out of reach`, true);
  const held = read.item as RemoteIssue | RemoteComment;
  if (held.remote.toLowerCase() !== String(row.remote).toLowerCase()) return leave(`the ${item} moved to ${held.remote} on GitHub, so it is sent once tmb syncs from there`);
  folder.noteText(held, edit);
  // The user may have answered anew, or changed the text, while GitHub was read.
  const until = new Date(clock().getTime() + SENDING_MS).toISOString();
  const isClaimed = store.transaction(() => {
    const now = sendable(store, edit);
    // An earlier send nobody heard of may still arrive.
    if (now === null || isPutBackUnderWay(now, clock().getTime())) return false;
    store.remoteEdits.beginSend(SYNCER, edit.id, until);
    return true;
  });
  if (!isClaimed) return GO_ON;

  const mine = String(rowOf(store, edit)[edit.field] ?? "");
  const text = edit.field === "title" ? mine : sentBody(store, { ...row, repo_id: repoId }, mine);
  const answer = await send({ host: repo.host, path: itemPath(repo, place.kind, place.number), method: "PATCH", fields: { [edit.field]: text } });
  if (isOver(answer)) store.remoteEdits.endSend(SYNCER, edit.id);
  const why = refusalOf(answer, repo, clock(), item);
  if (why !== null) {
    const { temporary, everyIssue, waitUntil } = refused(why, answer, clock());
    return { ...leave(why, temporary !== true), goOn: everyIssue !== true, waitUntil: waitUntil ?? null };
  }
  const now = answeredItem(answer, place.kind, held.remote);
  if (now === null) return leave("GitHub's answer does not say what it holds now, so the next sync looks");
  folder.noteText(now, edit);
  return GO_ON;
}

/** Whether a send can no longer reach the remote: it answered, or the send never left. */
const isOver = (answer: Answer): boolean => (answer.sent ? answer.status < 500 && answer.status !== 408 : neverLeft(answer));

/** The item as the answer to its write gives it; null where the answer cannot be read. */
function answeredItem(answer: Answer, kind: Place["kind"], remote: string): RemoteIssue | RemoteComment | null {
  try {
    const raw = JSON.parse((answer as Extract<Answer, { sent: true }>).body) as Record<string, unknown>;
    if (typeof raw.body !== "string" && typeof raw.title !== "string") return null;
    return kind === "issue" ? toIssue(raw, remote) : toComment(raw, remote, kind === "review_comment");
  } catch {
    return null;
  }
}
