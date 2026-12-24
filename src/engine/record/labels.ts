// The labels of a repo on the remote: one row per name, written by the syncer from what an item's own labels say and never
// removed. An issue and a pull request keep their labels as lists of names.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";

/** One label as an item on the remote carries it. */
export type RemoteLabel = {
  /** The remote's own id for it, which a rename does not change; null when the remote gives none. */
  remoteId: string | null;
  name: string;
  /** Its color as the remote gives it: six hex digits with no `#`. */
  color: string;
  /** What it is for; null when it has none. */
  description: string | null;
};

type LabelRow = Record<string, string | null> & { id: string };

export class LabelRepository {
  constructor(private readonly log: EventLog) {}

  /**
   * Keeps labels seen on a repo's items, `remote` being its `remotes` row: a name not held is a new row, and a held
   * one takes only what changed, by one event. A row is found by its name, as items hold their labels: a renamed
   * label is a new row, and the old one stays for the items that still name it. Returns how many rows it made and changed.
   */
  recordLabels(actor: Actor, repoId: string, remote: string, labels: readonly RemoteLabel[]): { created: number; updated: number } {
    return this.log.transaction(() => {
      const count = { created: 0, updated: 0 };
      for (const { name, color, description, remoteId } of labels) {
        const next: Record<string, string | null> = { color, description, remote, remote_id: remoteId };
        const held = this.log.db.query("SELECT * FROM labels WHERE repo_id = ? AND name = ?").get(repoId, name) as LabelRow | null;
        if (held === null) {
          this.log.create(actor, "label", { repo_id: repoId, name, ...next });
          count.created += 1;
          continue;
        }
        const changed = Object.fromEntries(Object.entries(next).filter(([column, value]) => held[column] !== value));
        if (Object.keys(changed).length === 0) continue;
        this.log.update(actor, "label", held.id, changed);
        count.updated += 1;
      }
      return count;
    });
  }
}
