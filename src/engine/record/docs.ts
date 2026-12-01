// Design documents (trustmybot/tmb#302): one row per document of a repo, so the planner finds the
// design whether it lives in the repo, outside it such as on a wiki, or in the record itself, where
// its text is in `body`. A retired doc keeps its row; a task names the current doc it implements.
import type { Actor } from "./actor.ts";
import { type EventLog, actorOf } from "./event-log.ts";
import { type DocState, ValueError } from "./values.ts";

/** A doc to add: its repo by its `repos` row, where it lives, what it is for, and its text when the record keeps it. */
export type NewDoc = { repoId: string; location: string; title: string; purpose: string; body?: string | null };

/** What an update may change; only the fields given change, and a null body clears it. */
export type DocChanges = { location?: string; title?: string; purpose?: string; body?: string | null; state?: DocState };

export type Doc = {
  id: string;
  repoId: string;
  /** A path inside the repo, a link outside it, or a name for a document kept in the record. */
  location: string;
  /** The document's text, only for a document kept in the record. */
  body: string | null;
  title: string;
  /** What the document is for and when to read it. */
  purpose: string;
  state: DocState;
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
};

type DocRow = {
  id: string;
  repo_id: string;
  location: string;
  body: string | null;
  title: string;
  purpose: string;
  state: DocState;
  created_by: string;
  created_at: string;
  updated_at: string;
};

function toDoc(row: DocRow): Doc {
  return {
    id: row.id,
    repoId: row.repo_id,
    location: row.location,
    body: row.body,
    title: row.title,
    purpose: row.purpose,
    state: row.state,
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function nonBlank(what: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new ValueError(`a doc's ${what} must be a non-blank text, got ${JSON.stringify(value)}`);
  return value;
}

function bodyOf(value: unknown): string | null {
  if (value !== null && typeof value !== "string") throw new ValueError(`a doc's body must be a text or null, got ${JSON.stringify(value)}`);
  return value;
}

export class DocRepository {
  constructor(private readonly log: EventLog) {}

  /** Adds a current doc to a repo the record holds; a second doc at the same location in that repo is refused. */
  addDoc(actor: Actor, doc: NewDoc): string {
    const data = {
      repo_id: doc.repoId,
      location: nonBlank("location", doc.location),
      title: nonBlank("title", doc.title),
      purpose: nonBlank("purpose", doc.purpose),
      body: bodyOf(doc.body ?? null),
    };
    return this.log.transaction(() => {
      if (typeof doc.repoId !== "string" || this.log.db.query("SELECT 1 FROM repos WHERE id = ?").get(doc.repoId) === null) {
        throw new ValueError(`a doc's repo must be a repos row the record holds, got ${JSON.stringify(doc.repoId)}`);
      }
      this.assertLocationFree(doc.repoId, data.location, null);
      return this.log.create(actor, "doc", data);
    });
  }

  /** Changes the fields given of a doc the record holds; at least one must be given. */
  updateDoc(actor: Actor, id: string, changes: DocChanges): void {
    const data: Record<string, unknown> = {};
    if (changes.location !== undefined) data.location = nonBlank("location", changes.location);
    if (changes.title !== undefined) data.title = nonBlank("title", changes.title);
    if (changes.purpose !== undefined) data.purpose = nonBlank("purpose", changes.purpose);
    if (changes.body !== undefined) data.body = bodyOf(changes.body);
    // The state is checked against its list where every write is (values.ts).
    if (changes.state !== undefined) data.state = changes.state;
    if (Object.keys(data).length === 0) throw new ValueError("a doc update must change one of: location, body, title, purpose, state");
    this.log.transaction(() => {
      const held = this.getDoc(id);
      if (held === null) throw new ValueError(`no doc ${id} in the record`);
      if (typeof data.location === "string" && data.location !== held.location) this.assertLocationFree(held.repoId, data.location, id);
      this.log.update(actor, "doc", id, data);
    });
  }

  /** Retires a doc the record holds: its state becomes `retired` and its row is kept. A retired doc stays as it is. */
  retireDoc(actor: Actor, id: string): void {
    this.log.transaction(() => {
      const held = this.getDoc(id);
      if (held === null) throw new ValueError(`no doc ${id} in the record`);
      if (held.state === "retired") return;
      this.log.update(actor, "doc", id, { state: "retired" });
    });
  }

  getDoc(id: string): Doc | null {
    const row = this.log.db.query("SELECT * FROM docs WHERE id = ?").get(id) as DocRow | null;
    return row === null ? null : toDoc(row);
  }

  /** A repo's docs, oldest first: the current ones, and the retired ones too when asked. */
  listDocs(repoId: string, options: { retired?: boolean } = {}): Doc[] {
    const rows = (
      options.retired === true
        ? this.log.db.query("SELECT * FROM docs WHERE repo_id = ? ORDER BY id").all(repoId)
        : this.log.db.query("SELECT * FROM docs WHERE repo_id = ? AND state = 'current' ORDER BY id").all(repoId)
    ) as DocRow[];
    return rows.map(toDoc);
  }

  /** Refuses a location another doc of the repo has, a retired one included: the row keeps it. */
  private assertLocationFree(repoId: string, location: string, self: string | null): void {
    const row = this.log.db.query("SELECT id, state FROM docs WHERE repo_id = ? AND location = ?").get(repoId, location) as { id: string; state: string } | null;
    if (row === null || row.id === self) return;
    throw new ValueError(`repo ${repoId} has a ${row.state} doc at ${JSON.stringify(location)} already: ${row.id}. Update that doc instead`);
  }
}

/** Refuses a doc a task cannot name: one the record does not hold, or a retired one. */
export function assertCurrentDoc(log: EventLog, docId: unknown): void {
  const row = typeof docId === "string" ? (log.db.query("SELECT state FROM docs WHERE id = ?").get(docId) as { state: string } | null) : null;
  if (row === null) throw new ValueError(`a task's doc must be a doc the record holds, got ${JSON.stringify(docId)}`);
  if (row.state !== "current") throw new ValueError(`doc ${docId} is ${row.state}, so a task cannot name it as its design`);
}
