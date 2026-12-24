// GITHUB_FIELDS.md says which column keeps each field GitHub gives. This test reads the columns it
// names and compares them with a fresh record, both ways: a column that does not exist, and a
// column of a mirrored table that the page leaves out.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openStore } from "../../src/engine/record/index.ts";
import { backticked, tablesIn } from "./schema-doc.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const DOC = "docs/architecture/GITHUB_FIELDS.md";
const MIRRORED_TABLES = ["issues", "pull_requests", "pull_request_reviews", "pull_request_commits", "comments", "milestones", "labels", "releases", "accounts", "passed_checks"];
/** The columns of a mirrored table that hold no field of GitHub's: the record's own keys, links, marks and times. */
const OWN_COLUMNS = ["id", "pull_request_id", "repo_id", "feature_id", "task_id", "link_source", "kind", "priority", "remote", "remote_gone_at", "decided_by", "agent_family", "login_key", "own", "created_by", "created_at", "updated_at"];

let dir: string;
let columns: Set<string>;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-github-fields-"));
  const file = path.join(dir, "trajectory.db");
  const opened = openStore(file, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
  const db = new Database(file, { readonly: true });
  const rows = db.query("SELECT m.name || '.' || c.name AS name FROM sqlite_master m, pragma_table_info(m.name) c WHERE m.type = 'table'").all() as { name: string }[];
  db.close();
  columns = new Set(rows.map((row) => row.name));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Each `table.column` the last cell of a field's row names. */
const named = tablesIn(readFileSync(path.resolve(import.meta.dir, "../..", DOC), "utf8"))
  .filter(({ header }) => header[0] === "GitHub field")
  .flatMap(({ rows }) => rows)
  .flatMap((row) => backticked(row.at(-1)!))
  .filter((name) => /^[a-z_]+\.[a-z_]+$/.test(name));

describe(`${DOC} and the record's columns`, () => {
  test("each column it names exists", () => {
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((name) => !columns.has(name))).toEqual([]);
  });

  test("each column that keeps a field of GitHub's is named", () => {
    const kept = [...columns].filter((name) => {
      const [table, column] = name.split(".") as [string, string];
      return MIRRORED_TABLES.includes(table) && !OWN_COLUMNS.includes(column);
    });
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.filter((name) => !named.includes(name))).toEqual([]);
  });
});
