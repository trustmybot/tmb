// The database tools (CODE_GRAPH.md, "A database's entity-relationship diagram"): code_graph_database_set
// names a database and refuses one that would hold a file another holds, with the fix;
// code_graph_database_list counts each database's tables and the tables in none; code_graph_database_remove
// removes one; code_graph_database_diagram answers one database's tables, links and Mermaid text, or the
// tables in no database. Writing takes code_graph.write; reading takes only code_graph.read.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { indexProject } from "../../../../../src/engine/workspace/fresh.ts";
import {
  graphDatabaseDiagram,
  graphDatabaseRemove,
  graphDatabases,
  graphDatabaseUpsert,
} from "../../../../../src/engine/tools/handlers/graph-databases.ts";
import { HandlerError } from "../../../../../src/engine/tools/errors.ts";
import { OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" } as Actor;
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" } as Actor;
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "host-a" } as Actor;

const TOOLS = ["code_graph_database_set", "code_graph_database_remove", "code_graph_database_list", "code_graph_database_diagram"] as const;

const FIXTURE: Record<string, string> = {
  ".gitignore": ".tmb/\n",
  "db/shop/001.sql": [
    "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);",
    "CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers (id));",
    "",
  ].join("\n"),
  "db/audit/001.sql": "CREATE TABLE events (id INTEGER PRIMARY KEY, note TEXT);\n",
  "scripts/seed.sql": "CREATE TABLE seeds (id INTEGER);\n",
  "README.md": "# shop\n",
};

let project: string;
let store: Store;
const context = () => ({ projectDir: project });

beforeEach(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-database-tools-")));
  git(project, "init", "-q", "-b", "main");
  for (const [file, text] of Object.entries(FIXTURE)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "first");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  await indexProject(project, store, { rebuild: false });
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

async function refusal(call: () => Promise<unknown>): Promise<HandlerError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

const shop = { name: "shop", purpose: "Orders and customers.", include: ["db/shop"] };

describe("the database tools' schemas", () => {
  test("each is in the catalog with a closed schema and a description on every field", () => {
    for (const tool of TOOLS) {
      const schema = OPERATIONS[tool].inputSchema;
      expect(schema.additionalProperties).toBe(false);
      for (const field of Object.values(schema.properties)) expect(field.description.trim()).not.toBe("");
    }
    expect(OPERATIONS.code_graph_database_set.inputSchema.required).toEqual(["name", "purpose", "include"]);
    expect(OPERATIONS.code_graph_database_diagram.inputSchema.required).toEqual([]);
    expect(Object.keys(OPERATIONS.code_graph_database_diagram.inputSchema.properties).sort()).toEqual(["database", "feature", "repo", "task_id"]);
  });

  test("the writing tools take code_graph.write and the reading ones code_graph.read, as the area tools", () => {
    expect(OPERATIONS.code_graph_database_set.permission).toBe(OPERATIONS.code_graph_area_set.permission);
    expect(OPERATIONS.code_graph_database_remove.permission).toBe(OPERATIONS.code_graph_area_remove.permission);
    expect(OPERATIONS.code_graph_database_list.permission).toBe(OPERATIONS.code_graph_area_list.permission);
    expect(OPERATIONS.code_graph_database_diagram.permission).toBe(OPERATIONS.code_graph_area_list.permission);
    expect(OPERATIONS.code_graph_database_list.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
    expect(OPERATIONS.code_graph_database_diagram.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
    expect(OPERATIONS.code_graph_database_set.annotations).toEqual({ readOnlyHint: false, openWorldHint: false });
  });
});

describe("code_graph_database_set", () => {
  test("writes a database and answers it", async () => {
    const answer = await graphDatabaseUpsert(store, PLANNER, { ...shop, exclude: ["db/shop/old"] }, context());
    expect(answer.database).toMatchObject({ name: "shop", purpose: "Orders and customers.", include: ["db/shop"], exclude: ["db/shop/old"] });
    expect(answer.freshness).toBeDefined();
    const again = await graphDatabaseUpsert(store, PLANNER, { ...shop, purpose: "Shop tables." }, context());
    expect(again.database).toMatchObject({ name: "shop", purpose: "Shop tables.", exclude: [] });
  });

  test("an overlap with another database is refused naming both databases, the file and the fix, and nothing is written", async () => {
    await graphDatabaseUpsert(store, PLANNER, shop, context());
    const error = await refusal(() => graphDatabaseUpsert(store, PLANNER, { name: "everything", purpose: "All.", include: ["db"] }, context()));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("everything");
    expect(error.message).toContain("shop");
    expect(error.message).toContain("db/shop/001.sql");
    expect(error.message).toContain("narrow the include patterns or add an exclude pattern");
    expect(error.message).toContain("code_graph_database_list");
    expect((await graphDatabases(store, PLANNER, {}, context())).databases.map((d) => d.name)).toEqual(["shop"]);
  });

  test("the overlap refusal is an isError result through the operation", async () => {
    await graphDatabaseUpsert(store, PLANNER, shop, context());
    const error = await refusal(async () => OPERATIONS.code_graph_database_set.run(store, PLANNER, { name: "all", purpose: "All.", include: ["db/**"] }, context()));
    expect(error.code).toBe("refused");
  });

  test("an empty include, a blank pattern or a purpose of two lines is invalid input", async () => {
    for (const bad of [
      { ...shop, include: [] },
      { ...shop, include: [" "] },
      { ...shop, purpose: "one\ntwo" },
      { name: "shop", purpose: "x" },
    ]) {
      expect((await refusal(() => graphDatabaseUpsert(store, PLANNER, bad, context()))).code).toBe("invalid_input");
    }
  });
});

describe("code_graph_database_list", () => {
  test("answers each database with its table count, the mark for patterns holding no creating statement, and the count of tables in no database", async () => {
    await graphDatabaseUpsert(store, PLANNER, shop, context());
    await graphDatabaseUpsert(store, PLANNER, { name: "audit", purpose: "Audit trail.", include: ["db/audit"] }, context());
    await graphDatabaseUpsert(store, PLANNER, { name: "empty", purpose: "Nothing yet.", include: ["README.md"] }, context());
    const answer = await graphDatabases(store, PLANNER, {}, context());
    expect(answer.databases.map((d) => [d.name, d.tables, d.noCreatingStatement])).toEqual([
      ["audit", 1, false],
      ["empty", 0, true],
      ["shop", 2, false],
    ]);
    expect(answer.databases.find((d) => d.name === "shop")).toMatchObject({ purpose: "Orders and customers.", include: ["db/shop"], exclude: [] });
    expect(answer.tablesInNoDatabase).toBe(1);
  });

  test("with no database named, every table is in no database", async () => {
    expect(await graphDatabases(store, PLANNER, {}, context())).toMatchObject({ databases: [], tablesInNoDatabase: 4 });
  });
});

describe("code_graph_database_remove", () => {
  test("removes a database and answers its name", async () => {
    await graphDatabaseUpsert(store, PLANNER, shop, context());
    expect(await graphDatabaseRemove(store, PLANNER, { name: "shop" }, context())).toMatchObject({ removed: "shop" });
    expect((await graphDatabases(store, PLANNER, {}, context())).databases).toEqual([]);
  });

  test("an unknown name is not_found naming the value and the list tool", async () => {
    const error = await refusal(() => graphDatabaseRemove(store, PLANNER, { name: "nope" }, context()));
    expect(error.code).toBe("not_found");
    expect(error.message).toBe("no database nope in the code graph; code_graph_database_list lists them");
  });
});

describe("code_graph_database_diagram", () => {
  test("answers one database's tables, links and Mermaid erDiagram text", async () => {
    await graphDatabaseUpsert(store, PLANNER, shop, context());
    const answer = await graphDatabaseDiagram(store, PLANNER, { database: "shop" }, context());
    expect(answer.database).toBe("shop");
    expect(answer.diagram.tables.map((t) => t.name)).toEqual(["customers", "orders"]);
    expect(answer.diagram.tables[0]).toMatchObject({ name: "customers", defined: true, marks: [] });
    expect(answer.diagram.tables[0]!.columns.map((c) => c.name)).toEqual(["id", "name"]);
    expect(answer.diagram.links).toEqual([{ from: "orders", columns: ["customer_id"], to: "customers", referred: ["id"] }]);
    expect(answer.mermaid).toStartWith("erDiagram\n");
    expect(answer.mermaid).toContain(`"orders" }o--|| "customers" : "customer_id"`);
  });

  test("with no database given, answers the tables in no named database: every table while none is named", async () => {
    const all = await graphDatabaseDiagram(store, PLANNER, {}, context());
    expect(all.database).toBeNull();
    expect(all.diagram.tables.map((t) => t.name)).toEqual(["customers", "events", "orders", "seeds"]);
    await graphDatabaseUpsert(store, PLANNER, shop, context());
    const rest = await graphDatabaseDiagram(store, PLANNER, {}, context());
    expect(rest.diagram.tables.map((t) => t.name)).toEqual(["events", "seeds"]);
  });

  test("an unknown database is not_found naming the value given and the list tool", async () => {
    await graphDatabaseUpsert(store, PLANNER, shop, context());
    const error = await refusal(() => graphDatabaseDiagram(store, PLANNER, { database: "warehouse" }, context()));
    expect(error.code).toBe("not_found");
    expect(error.message).toContain("warehouse");
    expect(error.message).toContain("shop");
    expect(error.message).toContain("code_graph_database_list lists them");
  });
});

describe("permissions", () => {
  test("a role without code_graph.write is refused the two writing tools and can call the two reading ones", async () => {
    await graphDatabaseUpsert(store, PLANNER, shop, context());
    for (const actor of [WORKER, REVIEWER]) {
      expect((await refusal(async () => OPERATIONS.code_graph_database_set.run(store, actor, { name: "audit", purpose: "x", include: ["db/audit"] }, context()))).code).toBe("refused");
      expect((await refusal(async () => OPERATIONS.code_graph_database_remove.run(store, actor, { name: "shop" }, context()))).code).toBe("refused");
      expect(await OPERATIONS.code_graph_database_list.run(store, actor, {}, context())).toMatchObject({ databases: [{ name: "shop" }] });
      expect(await OPERATIONS.code_graph_database_diagram.run(store, actor, { database: "shop" }, context())).toMatchObject({ database: "shop" });
    }
  });
});
