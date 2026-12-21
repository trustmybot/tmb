// Schema version 42: a comment mirrored from the remote keeps its author's role on the remote, as the
// remote words it (OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, NONE and the rest), in `author_association`.
// The column is nullable and stays NULL on older comments: none kept a role before, and one made up now
// would be a false one, so each reads as an unknown role. No row changes, so no event is written. Nothing
// here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const VERSION_42_SQL = `ALTER TABLE comments ADD COLUMN author_association TEXT CHECK (author_association IS NULL OR length(trim(author_association)) > 0);`;

/** Adds the nullable `comments.author_association`. */
export function upgradeAuthorAssociation(db: Database): void {
  db.run(VERSION_42_SQL);
}
