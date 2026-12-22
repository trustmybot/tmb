// `tmb doctor`'s code graph check and the graph file's schema version: doctor opens the file read-only and
// never migrates it, so a file of another schema version than this tmb's is reported before any layer is
// read. An older one was built by an older indexer, fixed by `tmb index`; a newer one was made by a newer
// tmb, a warning, never a crash.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { GRAPH_SCHEMA_VERSION, graphDbPath } from "../../../src/engine/graph/index.ts";
import { env, of, project, setUpEachTest } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);

setUpEachTest();

/** Rewrites the project's graph file in place: runs `statements`, then sets its schema version. */
function rewriteGraph(version: number, statements: string[] = []): void {
  const db = new Database(graphDbPath(project));
  try {
    for (const statement of statements) db.run(statement);
    db.run(`PRAGMA user_version = ${version}`);
  } finally {
    db.close();
  }
}

describe("the code graph check and the graph file's schema version", () => {
  test("a graph one schema version behind, without the newest columns: built by an older indexer, fixed by `tmb index`", () => {
    // Schema 28 added the symbols' columns makes_objects and constructs; a schema-27 graph lacks both.
    rewriteGraph(GRAPH_SCHEMA_VERSION - 1, ["ALTER TABLE symbols DROP COLUMN makes_objects", "ALTER TABLE symbols DROP COLUMN constructs"]);
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("warn");
    expect(finding!.summary).toBe("the code graph: built by an older indexer");
    expect(finding!.fix?.say).toBe("`tmb index`");
  });

  test("a graph doctor reads leaves its schema version as it was: doctor never migrates it", () => {
    rewriteGraph(GRAPH_SCHEMA_VERSION - 1);
    runChecks(env());
    const db = new Database(graphDbPath(project), { readonly: true });
    try {
      expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(GRAPH_SCHEMA_VERSION - 1);
    } finally {
      db.close();
    }
  });

  test("a graph a newer tmb made: a warning that says so, not a crash", () => {
    rewriteGraph(GRAPH_SCHEMA_VERSION + 1);
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("warn");
    // The same line and fix as the lookups refuse with.
    expect(finding!.summary).toStartWith(`The code graph of this project cannot be built: the code graph at ${graphDbPath(project)} was made by a newer tmb (schema ${GRAPH_SCHEMA_VERSION + 1}). To fix it, run \`tmb update\`.`);
  });

  test("a graph at the current schema: the check is ok", () => {
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("ok");
  });
});
