// Schema version 83: an entry of the log keeps its long values compressed in `events.packed`, and this step packs those of the older
// entries, retired record kinds included (trustmybot/tmb#1438). It is the one step that rewrites entries: the triggers that refuse it are
// lifted for the rewrite and made again as they were, and only `data` and `packed` change. Each rewritten entry is read back and compared
// with the text it held, and one difference fails the whole upgrade. An entry whose JSON tmb would write in another form stays plain, so no
// value changes its form either. The fields and the length are written out here, so a later change to the log's own never changes this step;
// the format is frozen in packed-entries.ts.
import type { Database } from "bun:sqlite";
import { type EntryColumns, entryColumns, entryData } from "./packed-entries.ts";

const FIELDS: readonly string[] = ["body", "spec", "commands", "event", "findings", "cost", "amount", "tools", "usage_delta", "host_report", "commits", "diff_hunk", "theirs", "failures", "refresh"];
const OVER = 200;
/** How many entries are held in memory at once. */
const PAGE = 500;

/** Adds `events.packed` and packs the long values of every entry held. */
export function upgradePackedEntries(db: Database): void {
  db.run("ALTER TABLE events ADD COLUMN packed BLOB");
  const triggers = db.query("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events' ORDER BY name").all() as { name: string; sql: string }[];
  for (const { name } of triggers) db.run(`DROP TRIGGER ${name}`);
  packEntries(db);
  for (const { sql } of triggers) db.run(sql);
}

function packEntries(db: Database): void {
  const next = db.query<{ id: string; data: string }, [string, number, number]>("SELECT id, data FROM events WHERE id > ? AND length(CAST(data AS BLOB)) > ? ORDER BY id LIMIT ?");
  const rewrite = db.query("UPDATE events SET data = ?, packed = ? WHERE id = ?");
  const held = db.query<EntryColumns & { id: string }, [string]>("SELECT id, data, packed FROM events WHERE id = ?");
  for (let page = next.all("", OVER, PAGE); page.length > 0; page = next.all(page.at(-1)!.id, OVER, PAGE)) {
    for (const { id, data: before } of page) {
      const values = JSON.parse(before) as Record<string, unknown>;
      if (JSON.stringify(values) !== before) continue;
      const { data, packed } = entryColumns(values, FIELDS, OVER);
      if (packed === null) continue;
      rewrite.run(data, packed, id);
      if (JSON.stringify(entryData(held.get(id)!)) !== before) throw new Error(`the upgrade to schema version 83 would change entry ${id} of the record's log`);
    }
  }
}
