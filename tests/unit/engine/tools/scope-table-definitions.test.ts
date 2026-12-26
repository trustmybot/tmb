// code_graph_scope follows table edges (trustmybot/tmb#309): through the tool, a function in scope that
// writes a table, or reads one the objective names, brings in the file that defines the table, with the
// reason `defines:<table>` (trustmybot/code-graph#57); the description says so, and the answer keeps its shape.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listTools } from "../../../../src/engine/tools/server.ts";
import { graphScope } from "./code-graph-calls.ts";
import { writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { git } from "../../../lib/git.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };

const FILES: Record<string, string> = {
  ".gitignore": ".tmb/\n",
  "db/schema.sql": "CREATE TABLE orders (id INTEGER PRIMARY KEY);\n",
  "src/report.ts": 'declare const db: { query(s: string): unknown };\nexport function countOrders() {\n  return db.query("SELECT count(*) FROM orders");\n}\n',
  "src/save.ts": 'declare const db: { run(s: string): unknown };\nexport function saveOrder() {\n  return db.run("INSERT INTO orders (id) VALUES (1)");\n}\n',
};

let project: string;
let store: Store;

beforeAll(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-tool-scope-tables-")));
  git(project, "init", "-q", "-b", "main");
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "first");
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  await buildFirstGraph(project, store);
});

afterAll(() => {
  store?.close();
  if (project) rmSync(project, { recursive: true, force: true });
});

describe("code_graph_scope follows table edges", () => {
  test("the description says the draft follows table edges to the file that defines a table, and names the reason", () => {
    const { description, inputSchema } = listTools().find((tool) => tool.name === "code_graph_scope")!;
    expect(description).toContain("file that defines a table");
    expect(description).toContain("defines:<table>");
    expect(inputSchema.additionalProperties).toBe(false);
  });

  test("a reader anchor brings in no defining file for a table it only reads", async () => {
    const answer = await graphScope(store, PLANNER, { anchors: ["countOrders"] }, { projectDir: project });
    expect(answer.files.map((f) => [f.path, f.via])).toEqual([["src/report.ts", ["anchor"]]]);
    expect(answer.draft).toEqual({ files: ["src/report.ts"], tests: [] });
  });

  test("a reader anchor with the table named in the objective: the defining file is in the draft with defines:<table>", async () => {
    const answer = await graphScope(store, PLANNER, { anchors: ["countOrders"], objective: "add a column to orders" }, { projectDir: project });
    expect(answer.files.find((f) => f.path === "db/schema.sql")?.via).toContain("defines:orders");
    expect(answer.draft.files).toContain("db/schema.sql");
  });

  test("the answer's shape is unchanged: each file has path, codeType, summary, via and areas", async () => {
    const answer = await graphScope(store, PLANNER, { anchors: ["saveOrder"] }, { projectDir: project });
    for (const key of ["files", "tests", "unresolvedAnchors", "concepts", "draft"]) expect(answer).toHaveProperty(key);
    const defining = answer.files.find((f) => f.path === "db/schema.sql");
    expect(defining && Object.keys(defining).sort()).toEqual(["areas", "codeType", "path", "summary", "via"]);
    expect(defining?.via).toEqual(["defines:orders"]);
  });
});
