// An overloaded function or method is one symbol in the graph, at its implementation: a signature
// with no body is not a symbol of its own, so a lookup by name opens the code that runs.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openView, type Store, writeSetting } from "../../../../src/engine/index.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { gitRepo, RECORD_IGNORE } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const SOURCE = `export function parse(x: string): number;
export function parse(x: number): number;
export function parse(x: string | number): number {
  return Number(x);
}

export class Reader {
  read(a: string): number;
  read(a: number): number;
  read(a: string | number): number {
    return parse(a);
  }
}
`;

let project: string;
let store: Store;
let db: Database;
let layer: string;

beforeAll(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-overloads-")));
  gitRepo(project, { ".gitignore": RECORD_IGNORE, "src/parse.ts": SOURCE });
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, { kind: "human" }, "base_branch", "main");
  writeSetting(store, { kind: "human" }, "graph_resolution", "name-based");
  await buildFirstGraph(project, store);
  ({ db, layer } = await openView(project, store));
});

afterAll(() => {
  db.close();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

test("each overloaded name is one symbol spanning its implementation, and its calls are its own", () => {
  const rows = db.query("SELECT qualified_name AS name, start_line AS start, end_line AS end, signature FROM symbols WHERE layer = ? AND qualified_name IN ('parse', 'Reader.read') ORDER BY start_line").all(layer);
  expect(rows).toMatchObject([
    { name: "parse", start: 3, end: 5, signature: expect.stringContaining("x: string | number") },
    { name: "Reader.read", start: 10, end: 12 },
  ]);
  const callers = db.query("SELECT s.qualified_name AS name FROM edges e JOIN symbols s ON s.id = e.src_id JOIN symbols d ON d.id = e.dst_id WHERE e.layer = ? AND d.qualified_name = 'parse'").all(layer);
  expect(callers).toEqual([{ name: "Reader.read" }]);
});
