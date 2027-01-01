// The one write path: every write appends one event and applies it to the projections in the
// same transaction. The record's repositories write only through here.
import type { Database } from "bun:sqlite";
import { isId, newId } from "../platform/index.ts";
import { type Actor, type ActorColumns, actorColumns, actorFromColumns, assertWriter } from "./actor.ts";
import { type EventType, type RecordKind, type StoredEvent, applyEvent, assertValues, currentEventData, currentRecordKind, storedRecordKinds } from "./projections.ts";
import { assertRecordNotNewer } from "./newer-record.ts";
import { type EntryColumns, entryColumns, entryData } from "./packed-entries.ts";
import { PROJECTION_TABLES } from "./schema.ts";

/** Details an entry keeps in its event's data, beyond its columns (trustmybot/tmb#408). */
export type EntryDetail = Record<string, unknown>;

type EventRow = ActorColumns & EntryColumns & { id: string; record_kind: RecordKind; record_id: string; type: EventType; at: string };

/** Drops undefined fields the way the stored JSON will, so the live apply and a rebuild see the same data. */
function asStoredData(data: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
}

function toEvent(row: EventRow): StoredEvent {
  // An event written before schema version 32 reads with today's record kinds, and one written
  // before version 31 with today's state names.
  const recordKind = currentRecordKind(row.record_kind) as RecordKind;
  return {
    id: row.id,
    recordKind,
    recordId: row.record_id,
    type: row.type,
    data: currentEventData(recordKind, entryData(row)),
    actor: actorFromColumns(row),
    at: row.at,
  };
}

/** The current time as the record writes it. */
export function nowIso(): string {
  return new Date().toISOString();
}

export class EventLog {
  private clock: () => string = nowIso;

  /** `afterApplied` runs in the transaction of each event written, once it is folded, and never in a rebuild: it keeps the reference rows an event needs. */
  constructor(
    readonly db: Database,
    private readonly afterApplied: (event: StoredEvent) => void = () => {},
  ) {}

  /** Creates a record: appends its created event under `id`, a new one unless given. */
  create(actor: Actor, kind: RecordKind, data: Record<string, unknown>, id: string = newId()): string {
    if (!isId(id)) throw new Error(`a ${kind} id must be a record id, got ${JSON.stringify(id)}`);
    this.append(actor, kind, id, "created", data);
    return id;
  }

  /** The time the next event is stamped at: now, or the time `backdated` gives. */
  now(): string {
    return this.clock();
  }

  /** Records a change to a record: appends its updated event. */
  update(actor: Actor, recordKind: RecordKind, recordId: string, data: Record<string, unknown>): void {
    this.append(actor, recordKind, recordId, "updated", data);
  }

  /**
   * Names the remote account that made each of these events of one record, by the event's id. The events were
   * written by tmb's syncer with none, and are append-only, so one `accounts_named` event holds the names and
   * every read of the events gives them back as the actor's own. It changes no row.
   */
  nameAccounts(actor: Actor, recordKind: RecordKind, recordId: string, accounts: Readonly<Record<string, string>>): void {
    this.write(() => {
      const unnamed = new Set(this.history(recordId).flatMap(({ id, actor: by }) => (by.kind === "tmb" && by.source === "syncer" && by.remote == null ? [id] : [])));
      for (const [id, account] of Object.entries(accounts)) {
        if (!unnamed.has(id)) throw new Error(`${id} is no event of ${recordKind} ${recordId} that tmb's syncer wrote with no account`);
        assertWriter({ kind: "tmb", source: "syncer", remote: account });
      }
      this.append(actor, recordKind, recordId, "accounts_named", { accounts });
    });
  }

  /** The events of these rows, each with the account a later `accounts_named` event gave it; those events themselves are left out, as they are no change. */
  private toNamedEvents(rows: readonly EventRow[]): StoredEvent[] {
    const accounts: Record<string, string> = Object.assign({}, ...rows.filter((row) => row.type === "accounts_named").map((row) => (entryData(row) as { accounts: Record<string, string> }).accounts));
    return rows.filter((row) => row.type !== "accounts_named").map((row) => toEvent(row.id in accounts ? { ...row, actor_remote: accounts[row.id] } : row));
  }

  /**
   * Appends one event and applies it, in one transaction. The event id is made after the
   * newest stored one, so id order is the order events were applied in, which is the
   * order a rebuild replays them in.
   */
  private append(actor: Actor, recordKind: RecordKind, recordId: string, type: EventType, data: Record<string, unknown>): StoredEvent {
    assertWriter(actor);
    const stored = asStoredData(data);
    assertValues(recordKind, stored, actor);
    return this.write(() => {
        const newest = this.db.query("SELECT max(id) AS id FROM events").get() as { id: string | null };
        const event: StoredEvent = {
          id: newId(newest.id ?? undefined),
          recordKind,
          recordId,
          type,
          data: stored,
          actor,
          at: this.clock(),
        };
        const who = actorColumns(actor);
        const columns = entryColumns(event.data);
        this.db
          .query(
            `INSERT INTO events (id, record_kind, record_id, type, data, packed, actor_kind, actor_role, actor_host, actor_source, actor_remote, actor_session, at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(event.id, recordKind, recordId, type, columns.data, columns.packed, who.actor_kind, who.actor_role, who.actor_host, who.actor_source, who.actor_remote ?? null, who.actor_session ?? null, event.at);
        applyEvent(this.db, { ...event, actor: actorFromColumns(who) });
        this.afterApplied(event);
        return event;
      });
  }

  /**
   * The one place a write transaction opens: under the write lock, the record's schema version is
   * checked before `work` runs, so an older build with the record open writes nothing to a record
   * a newer one has reshaped (trustmybot/tmb#827). Nested, it joins the outer transaction's check.
   */
  write<T>(work: () => T): T {
    return this.db
      .transaction(() => {
        assertRecordNotNewer(this.db);
        return work();
      })
      .immediate();
  }

  /**
   * Runs `work` with every event it writes stamped at `at` instead of now, for records copied
   * from elsewhere that keep the time they were first made. Event ids still follow the newest
   * stored one, so a rebuild replays them in the order they were written.
   */
  backdated<T>(at: string, work: () => T): T {
    if (Number.isNaN(Date.parse(at))) throw new Error(`not a time: ${JSON.stringify(at)}`);
    const before = this.clock;
    this.clock = () => new Date(at).toISOString();
    try {
      return work();
    } finally {
      this.clock = before;
    }
  }

  /** Runs `work` in one transaction: the reads it makes and the records it writes stand or fall together. */
  transaction<T>(work: () => T): T {
    return this.write(work);
  }

  /** Every event of one record, oldest first, with the accounts named since. */
  history(recordId: string): StoredEvent[] {
    const rows = this.db.query("SELECT * FROM events WHERE record_id = ? ORDER BY id").all(recordId) as EventRow[];
    return this.toNamedEvents(rows);
  }

  /** The kinds of the newest `limit` events, oldest first, as `task updated`; never their content. */
  recentEventKinds(limit: number): string[] {
    const rows = this.db.query("SELECT record_kind, type FROM events ORDER BY id DESC LIMIT ?").all(limit) as { record_kind: string; type: string }[];
    return rows.reverse().map((row) => `${currentRecordKind(row.record_kind)} ${row.type}`);
  }

  /**
   * The events of these record kinds after `afterId`, oldest first, that a Human or the syncer
   * wrote: the changes made outside any agent's chat.
   */
  outsideEvents(afterId: string, kinds: readonly RecordKind[]): StoredEvent[] {
    const stored = storedRecordKinds(kinds);
    const marks = stored.map(() => "?").join(", ");
    const rows = this.db
      .query(
        `SELECT * FROM events WHERE id > ? AND record_kind IN (${marks})
         AND (actor_kind = 'human' OR (actor_kind = 'tmb' AND actor_source = 'syncer')) ORDER BY id`,
      )
      .all(afterId, ...stored) as EventRow[];
    // A name comes after the event it is for, so it is among these rows too.
    return this.toNamedEvents(rows);
  }

  workTitleEvents(): StoredEvent[] {
    return this.toNamedEvents(this.db.query(
      `SELECT * FROM events WHERE (record_kind = 'task' AND type IN ('created', 'updated') AND json_type(data, '$.title') = 'text')
        OR (record_kind = 'feature' AND type = 'created')
        OR (record_kind IN ('task', 'feature') AND type = 'updated' AND json_type(data, '$.spawn_alias') = 'text')
        ORDER BY id`,
    ).all() as EventRow[]);
  }

  /** Record IDs ordered by their append-only creation events. */
  createdRecordIds(kind: RecordKind): string[] {
    const stored = storedRecordKinds([kind]);
    const marks = stored.map(() => "?").join(", ");
    return this.db.query<{ id: string }, string[]>(
      `SELECT record_id AS id FROM events WHERE type = 'created' AND record_kind IN (${marks}) ORDER BY events.id`,
    ).all(...stored).map(({ id }) => id);
  }

  /** The events with these ids, oldest first, each with the account named for it since. */
  eventsById(ids: readonly string[]): StoredEvent[] {
    const rows = this.db
      .query(
        `SELECT * FROM events WHERE id IN (SELECT value FROM json_each(?1))
         UNION ALL SELECT * FROM events WHERE type = 'accounts_named' AND record_id IN (SELECT record_id FROM events WHERE id IN (SELECT value FROM json_each(?1))) ORDER BY id`,
      )
      .all(JSON.stringify(ids)) as EventRow[];
    return this.toNamedEvents(rows);
  }

  /** The newest event's id; null for an empty record. */
  newestEventId(): string | null {
    return (this.db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id;
  }

  /** When the record's first entry was written; null for an empty record. */
  firstEntryAt(): string | null {
    return (this.db.query("SELECT min(at) AS at FROM events").get() as { at: string | null }).at;
  }

  /**
   * Empties every projection and the search index, then replays all events into them. The links are checked once, when the
   * transaction commits: an older event may name a row this record does not hold, as one split off from another record does, and
   * a later event the right one. A link broken at the end fails the rebuild, which then changes nothing.
   */
  rebuildProjections(): void {
    this.write(() => {
        // SQLite turns it off again when the transaction ends.
        this.db.run("PRAGMA defer_foreign_keys = ON");
        for (const table of PROJECTION_TABLES) this.db.run(`DELETE FROM ${table}`);
        // The index is emptied whole: the texts of its entries went with the rows.
        this.db.run("INSERT INTO search (search) VALUES ('delete-all')");
        this.db.run("DELETE FROM search_entries");
        for (const row of this.db.query("SELECT * FROM events ORDER BY id").iterate() as IterableIterator<EventRow>) {
          applyEvent(this.db, toEvent(row));
        }
      });
  }
}

/** The actor a projection row names, from its JSON column. */
export function actorOf(column: string): Actor {
  return JSON.parse(column) as Actor;
}
