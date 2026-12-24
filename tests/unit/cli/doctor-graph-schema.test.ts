// `tmb doctor`'s code graph check and the graph file's schema version: doctor opens the file read-only and
// never migrates it, so a file of another schema version than this tmb's is reported before any layer is
// read. An older one was built by an older indexer, fixed by the next lookup; a newer one was written by a
// newer code-graph, a warning, never a crash.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { env, of, record, setUpEachTest } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);

setUpEachTest();

/** The schema version of the graph file at `file`. */
function schemaOf(file: string): number {
  const db = new Database(file, { readonly: true });
  try {
    return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  } finally {
    db.close();
  }
}

/** The schema version this tmb writes: the healthy project's graph was just made at it. */
const currentSchema = () => schemaOf(record.graphFile());

/** Rewrites the project's graph file in place: runs `statements`, then sets its schema version. */
function rewriteGraph(version: number, statements: string[] = []): void {
  const db = new Database(record.graphFile());
  try {
    for (const statement of statements) db.run(statement);
    db.run(`PRAGMA user_version = ${version}`);
  } finally {
    db.close();
  }
}

describe("the code graph check and the graph file's schema version", () => {
  test("a graph one schema version behind, without the newest columns: built by an older indexer, fixed by the next lookup", () => {
    // Schema 28 added the symbols' columns makes_objects and constructs; a schema-27 graph lacks both.
    rewriteGraph(currentSchema() - 1, ["ALTER TABLE symbols DROP COLUMN makes_objects", "ALTER TABLE symbols DROP COLUMN constructs"]);
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("warn");
    expect(finding!.summary).toBe("the code graph: built by an older indexer");
    expect(finding!.fix?.say).toBe("the next lookup of the code graph brings it up to date");
  });

  test("a graph doctor reads leaves its schema version as it was: doctor never migrates it", () => {
    const older = currentSchema() - 1;
    rewriteGraph(older);
    runChecks(env());
    expect(schemaOf(record.graphFile())).toBe(older);
  });

  test("a graph a newer code-graph wrote: a warning that says so, not a crash", () => {
    const newer = currentSchema() + 1;
    rewriteGraph(newer);
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("warn");
    // The same line and fix as the lookups refuse with.
    expect(finding!.summary).toStartWith(`The code graph of this project cannot be built: its graph file ${record.graphFile()} (schema ${newer}) was written by a code-graph newer than the one in use. To fix it, run \`tmb code-graph install\`; `);
  });
});
