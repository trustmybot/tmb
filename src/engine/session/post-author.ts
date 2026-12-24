// Who wrote a post on the remote decides what the planner is told of it, and tmb's code decides
// that, not the model: anyone can write on a public repository.
import type { Store } from "../record/index.ts";

/** 1: the planner's own post. 2: another post by the project's account. 3: an owner's, member's or collaborator's. 4: anyone else's. */
export type PostRow = 1 | 2 | 3 | 4;

/** GitHub's `author_association` values that make a post row 3. */
const TRUSTED_ROLES: readonly string[] = ["OWNER", "MEMBER", "COLLABORATOR"];

/** The row of a post, the first that matches. `logins` are the project account's, null when none is set. */
export function postRow(login: string | null, role: string | null, logins: ReadonlySet<string> | null, decidedBy: string | null): PostRow {
  // A deleted account leaves a role and no login, which nothing vouches for.
  if (login === null || login === "") return 4;
  const lower = login.toLowerCase();
  if ([...(logins ?? [])].some((each) => each.toLowerCase() === lower)) return decidedBy === "planner" ? 1 : 2;
  return role !== null && TRUSTED_ROLES.includes(role) ? 3 : 4;
}

/** The writer of a mirrored post, and its row. */
export type Writer = { row: PostRow; login: string | null; role: string | null };

const textOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/**
 * Who wrote a mirrored issue, comment or pull request; null for one with no row, which is told as
 * the record's own: a local issue or note, a pull request of tmb's own work, and a post whose
 * author the record never read.
 */
export function writerOf(store: Store, kind: "issue" | "comment" | "pull_request", id: string, logins: ReadonlySet<string> | null): Writer | null {
  const row = store.mirror.rowOf(kind, id);
  if (row === null || row.remote_id === null || (kind === "comment" && row.kind !== "comment")) return null;
  const login = textOf(kind === "pull_request" ? row.author : row.remote_author);
  const role = textOf(row.author_association);
  // A pull request of tmb's own work names no author: the feature branch or task says whose it is.
  if (kind === "pull_request" && login === null && row.link_source === "tmb") return null;
  // Login and role both NULL were never read, as on a row mirrored before schema version 52 that no
  // poll has read since, so it is treated as before. A new row always carries a role, so a stranger
  // cannot produce this.
  if (login === null && role === null) return null;
  return { row: postRow(login, role, logins, textOf(row.decided_by)), login, role };
}

/**
 * Whether an issue opened by a row 4 writer is not accepted yet. Accepted means a decision is
 * recorded on it in tmb: the syncer mirrors a remote comment as a comment, never as a decision.
 */
export function awaitsYes(store: Store, issueId: string, logins: ReadonlySet<string> | null): boolean {
  return writerOf(store, "issue", issueId, logins)?.row === 4 && store.newestDecision(issueId) === null;
}
