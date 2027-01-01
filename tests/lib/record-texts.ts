// Where a text is kept, for a test that says it is kept nowhere. The log packs its long values, so neither a record's raw rows nor the
// bytes of its file show every text it holds.
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { entryData } from "../../src/engine/record/packed-entries.ts";

type Row = Record<string, unknown>;

/** A row of the log as JSON, its packed values in their places in `data`. */
function entryText({ packed = null, ...row }: Row): string {
  return JSON.stringify({ ...row, data: entryData({ ...row, packed } as Parameters<typeof entryData>[0]) });
}

/** Every value of every row of a record, as one text, each entry of its log whole. */
export function recordTexts(db: Database): string {
  // A virtual table keeps its rows in tables of its own, which are read too.
  const tables = db.query("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'").all() as { name: string }[];
  return tables
    .flatMap(({ name }) => {
      const rows = db.query(`SELECT * FROM "${name}"`).all() as Row[];
      return name === "events" ? rows.map(entryText) : rows.flatMap((row) => Object.values(row).map((value) => (value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : String(value))));
    })
    .join("\n");
}

/** The files at any depth under `folder` that hold `text`, in their bytes or, for a database, in its rows. */
export function filesHoldingText(folder: string, text: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => {
      const bytes = readFileSync(file);
      if (bytes.includes(text)) return true;
      if (bytes.subarray(0, 15).toString("latin1") !== "SQLite format 3") return false;
      const db = new Database(file, { readonly: true });
      try {
        return recordTexts(db).includes(text);
      } finally {
        db.close();
      }
    });
}
