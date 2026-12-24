// The accounts of a repo on the remote: one row per login the syncer read on an item, with its role in the repo and whether it is
// the project's own. The rows come from what the syncer reads anyway, and are never removed: a renamed login is a new row.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";

/** A login as one read of an item names it. */
export type SeenAccount = {
  /** As the remote writes it. */
  login: string;
  /** Its role in the repo, in the remote's words; null when the item says none, as of an assignee. */
  role: string | null;
  /** When the item that names it was written, or was changed, closed or merged by it. */
  at: string;
  /** The remote's time of last change of that item: of two items read together, the newer one's role stands. */
  readAt: string;
  /** Whether the item is new or changed since the record last read it. One read again unchanged only fills a role never seen. */
  news: boolean;
};

type AccountRow = { id: string; login: string; role: string | null; own: number; first_seen_at: string; last_seen_at: string };

/** A login as its row is found by: GitHub's logins compare ignoring case. */
const keyOf = (login: string): string => login.toLowerCase();

export class AccountRepository {
  constructor(private readonly log: EventLog) {}

  /**
   * Keeps the logins one read of a repo's items names, `own` being the project's own there in lower case: a new one is a row, and a held
   * one takes only what changed, by one event. A role changes only when a new or changed item gives one.
   */
  recordSeen(actor: Actor, repoId: string, seen: readonly SeenAccount[], own: ReadonlySet<string> | null): void {
    const byKey = Map.groupBy(seen, ({ login }) => keyOf(login));
    if (byKey.size === 0) return;
    this.log.transaction(() => {
      for (const [key, named] of byKey) {
        const held = this.log.db.query("SELECT * FROM accounts WHERE repo_id = ? AND login_key = ?").get(repoId, key) as AccountRow | null;
        const times = [...named.map(({ at }) => at), ...(held === null ? [] : [held.first_seen_at, held.last_seen_at])].sort();
        const roles = named.filter(({ role, news }) => role !== null && (news || held?.role == null));
        const next = {
          login: named.at(-1)!.login,
          role: roles.reduce<SeenAccount | null>((newest, each) => (newest === null || each.readAt >= newest.readAt ? each : newest), null)?.role ?? held?.role ?? null,
          first_seen_at: times[0]!,
          last_seen_at: times.at(-1)!,
        };
        if (held === null) {
          this.log.create(actor, "account", { repo_id: repoId, login_key: key, own: Number(own?.has(key) ?? false), ...next });
          continue;
        }
        const changed = Object.fromEntries(Object.entries(next).filter(([column, value]) => held[column as keyof AccountRow] !== value));
        if (Object.keys(changed).length > 0) this.log.update(actor, "account", held.id, changed);
      }
    });
  }

  /** A login's role in the repo, in the remote's words; null when it has no row or none was seen. */
  roleOf(repoId: string, login: string): string | null {
    const row = this.log.db.query("SELECT role FROM accounts WHERE repo_id = ? AND login_key = ?").get(repoId, keyOf(login)) as { role: string | null } | null;
    return row?.role ?? null;
  }

  /**
   * Applies the project's own logins, which `ownOf` gives by repo in lower case, null for none, to the rows of that repo, by one
   * event for each that changes: every repo's rows, or those of the repo `only`.
   */
  applyOwn(actor: Actor, ownOf: (repoId: string) => ReadonlySet<string> | null, only?: string): void {
    const rows = this.log.db.query("SELECT id, repo_id, login_key, own FROM accounts ORDER BY id").all() as { id: string; repo_id: string; login_key: string; own: number }[];
    const stale = rows.filter((row) => (only === undefined || row.repo_id === only) && (row.own === 1) !== (ownOf(row.repo_id)?.has(row.login_key) ?? false));
    if (stale.length === 0) return;
    this.log.transaction(() => {
      for (const row of stale) this.log.update(actor, "account", row.id, { own: 1 - row.own });
    });
  }

  /**
   * Whether a login is the project's own: what its row in the repo says, else whether `own`, the `account` setting's logins in
   * lower case, has it. A row follows a changed setting only from the next sync, so a reader outside a sync asks the setting.
   */
  isOwn(repoId: string | null, login: string, own: ReadonlySet<string> | null): boolean {
    const row = this.log.db.query("SELECT own FROM accounts WHERE repo_id = ? AND login_key = ?").get(repoId, keyOf(login)) as { own: number } | null;
    return row === null ? (own?.has(keyOf(login)) ?? false) : row.own === 1;
  }
}
