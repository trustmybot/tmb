// Who made the edits found on the remote of the user's own texts, which the fold noted and did not take: it asks for the versions
// of each, takes those that only the user made, and leaves any other open for the user to answer.
import { isSameText, loginsByRepo, loginsOfText, type RemoteEdit, type RemoteEditJudgment, repoOfPost, type Store, unattributed, userLogins } from "../engine/index.ts";
import type { Folder } from "./fold.ts";
import { type Repo, remoteName } from "./github.ts";
import { isAskedOn } from "./posts.ts";
import { othersSince, readTextEdits, type TextEdits } from "./text-edits.ts";
import type { Ask } from "./transport.ts";

const NOT_THEIRS: RemoteEditJudgment = { state: "taken", editors: [], sure: false };
const editorOf = ({ login, at }: { login: string | null; at: string }) => ({ login, at });

/**
 * What the remote's answer on the versions of a text says of the edit `theirs` over the text in force; null where it gave none, so it is
 * asked again. The user's edits are those by `logins`. An edit nobody can be named for is not the user's.
 */
export function judgeEdit({ field, theirs }: Pick<RemoteEdit, "field" | "theirs">, inForce: string, edits: TextEdits | undefined, logins: ReadonlySet<string>): RemoteEditJudgment | null {
  if (edits === undefined || edits.kind === "missed") return null;
  if (edits.kind === "not_said") return { state: "open", editors: [], sure: false };
  // The record's own text has no attribution line, and a version has the one it was posted with.
  const versions = edits.versions.map((version) => ({ ...version, text: version.text === null ? null : unattributed(field, version.text) }));
  const [newest] = versions;
  if (newest === undefined) return edits.more ? { state: "open", editors: [], sure: false } : { state: "gone", editors: [], sure: true };
  const isTextOf = (text: string) => (version: { text: string | null }) => version.text !== null && isSameText(field, version.text, text);
  // It was put back since it was read.
  if (isTextOf(inForce)(newest)) return { state: "gone", editors: [editorOf(newest)], sure: true };
  const { others, sure } = othersSince(field, unattributed(field, inForce), versions, logins);
  // Where every version there ever was is the user's own, it does not matter which of them the record holds.
  if (others.length > 0 || !(sure || !edits.more)) return { state: "open", editors: others, sure };
  const since = sure ? versions.slice(0, versions.findIndex(isTextOf(inForce))) : versions;
  const own = newest.text === null ? newest : since.find(isTextOf(theirs));
  return own === undefined ? { state: "open", editors: [], sure: false } : { state: "taken", editors: [editorOf(own)], sure: true };
}

/**
 * Settles the edits of the texts on `repo`'s remote that are still to be asked about, each by the logins in force for the repo of the workspace
 * its item belongs to, in as few requests as they fit, and none with none to ask. One the remote gave no answer for is not asked for again by the same settler, but by the next poll's. Answers the time the remote asked to wait until, null when it did not.
 */
export function remoteEditSettler({ store, repo, ask, folder, clock }: { store: Store; repo: Repo; ask: Ask; folder: Folder; clock: () => Date }): () => Promise<string | null> {
  const asked = new Set<string>();
  const keyOf = ({ id, token }: RemoteEdit): string => `${id} ${token}`;
  const rowOf = ({ issueId, commentId }: RemoteEdit) => (issueId === null ? store.mirror.rowOf("comment", commentId!) : store.mirror.rowOf("issue", issueId))!;
  return async () => {
    const unasked = store.remoteEdits.toAsk().filter((edit) => !asked.has(keyOf(edit)));
    if (unasked.length === 0) return null;
    const isOurs = isAskedOn(store, remoteName(repo));
    const host = `${repo.host}/`.toLowerCase();
    const edits = unasked.map((edit) => ({ edit, row: rowOf(edit) })).filter(({ row }) => String(row.remote).toLowerCase().startsWith(host) && isOurs(row)).map(({ edit }) => edit);
    if (edits.length === 0) return null;
    const loginsIn = loginsByRepo(store);
    for (const edit of edits) asked.add(keyOf(edit));
    const answer = await readTextEdits({ repo, ask, ids: [...new Set(edits.map((edit) => String(rowOf(edit).remote_id)))], now: clock() });
    for (const edit of edits) {
      const row = rowOf(edit);
      const own = loginsOfText(store, edit.issueId === null ? "comment" : "issue", row, userLogins(store, remoteName(repo), loginsIn(repoOfPost(store, row))));
      // Nobody's edit is waited for once the text is no longer read as the user's, as after a change of the `account` setting.
      const judgment = own === null ? NOT_THEIRS : judgeEdit(edit, String(row[edit.field] ?? ""), answer.edits.get(String(row.remote_id))?.[edit.field], own);
      if (judgment !== null) folder.settleEdit(edit, judgment);
    }
    return answer.failure?.waitUntil ?? null;
  };
}
