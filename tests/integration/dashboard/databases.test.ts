// The dashboard's Databases part of the Code page (CODE_GRAPH.md, "A database's entity-relationship
// diagram"), run as `tmb dashboard` over a repo with SQL: the routes answer the list of databases and
// one database's diagram with its Mermaid text, a 404 for a database not named, and with none named
// the one diagram of every table; the page lists the databases and draws a diagram with its columns,
// keys, marks in words, labelled lines and the Mermaid text to copy.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { openGraphDb, openProjectStore } from "../../../src/engine/index.ts";
import { upsertDatabase } from "../../../src/engine/graph/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type ApiFailure, type GraphRead, onceBuilt } from "./server.ts";
import type { DiagramResult } from "../../../src/dashboard/graph/code-graph-types.ts";
import type { DatabaseOverview } from "../../../src/engine/index.ts";
import { gitRepo, RECORD_IGNORE } from "../../lib/project.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const CLI = path.join(REPO_ROOT, "src", "cli", "index.ts");

const FILES: Record<string, string> = {
  ".gitignore": RECORD_IGNORE,
  "db/shop/001.sql": [
    "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);",
    "CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers (id), warehouse_id INTEGER REFERENCES warehouses (id));",
    "ALTER TABLE customers RENAME COLUMN name TO full_name;",
    "",
  ].join("\n"),
  "db/audit/001.sql": "CREATE TABLE events (id INTEGER PRIMARY KEY, kind TEXT);\n",
  // Created in a file no database holds.
  "scripts/seed.sql": "CREATE TABLE seeds (id INTEGER);\n",
  "README.md": "# shop\n",
};

let scratch: string;
let child: ChildProcess;
let base: string;

function startDashboard(projectDir: string): Promise<string> {
  child = spawn(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, CLI, "dashboard", "--port", "0", "--project", projectDir], {
    cwd: scratch,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr!.on("data", (chunk) => (stderr += String(chunk)));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`tmb dashboard did not start: ${stderr}`)), 30_000);
    child.once("exit", (code) => reject(new Error(`tmb dashboard exited ${code}: ${stderr}`)));
    createInterface({ input: child.stdout! }).on("line", (line) => {
      const match = /: (http:\/\/127\.0\.0\.1:\d+\/)$/.exec(line);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]!);
      }
    });
  });
}

const get = (route: string) => fetch(new URL(`api/${route}`, base));

/** The page rendered against the server, in a process of its own (render-page.ts says why). */
function render(steps: RenderStep[]): RenderedStep[] {
  const script = path.join(import.meta.dir, "render-page.ts");
  const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, script, base, JSON.stringify(steps)], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000 });
  if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
  return JSON.parse(result.stdout) as RenderedStep[];
}
/** Reads a route that must answer 200; `T` is the shape the route answers. */
const read = async <T>(route: string): Promise<T> => {
  const res = await get(route);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};
const overviewOf = () => read<GraphRead<DatabaseOverview>>("graph/databases");
const diagramOf = (route: string) => read<GraphRead<DiagramResult>>(route);

/** Names a database as the planner's tool does, in the graph the dashboard reads. */
function nameDatabase(name: string, include: string[]): void {
  const db = openGraphDb(scratch);
  try {
    const result = upsertDatabase(db, { kind: "agent", role: "planner", host: "claude-code" } as never, { name, purpose: `The ${name} database.`, include, exclude: [] });
    if ("reason" in result) throw new Error(result.reason);
  } finally {
    db.close();
  }
}

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-db-")));
  gitRepo(scratch, FILES);
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
  base = await startDashboard(scratch);
  await onceBuilt(() => get("graph/databases"));
}, 60_000);

afterAll(() => {
  child?.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

const names = (diagram: { tables: { name: string }[] }) => diagram.tables.map((t) => t.name);

describe("with no database named", () => {
  test("the list names none and counts every table in no named database", async () => {
    const overview = await overviewOf();
    expect(overview.databases).toEqual([]);
    expect(overview.baseBranch).toBe("main");
    expect(typeof overview.commit).toBe("string");
    const all = await diagramOf("graph/database");
    expect(overview.tablesInNoDatabase).toBe(all.diagram.tables.length);
  });

  test("no database named answers the one diagram of every table, with its Mermaid text", async () => {
    const all = await diagramOf("graph/database");
    expect(all.database).toBeNull();
    expect(names(all.diagram)).toEqual(["customers", "events", "orders", "seeds", "warehouses"]);
    expect(all.mermaid.startsWith("erDiagram\n")).toBe(true);
    // A blank name is no name.
    expect((await diagramOf("graph/database?name=%20")).diagram).toEqual(all.diagram);
  });

  test("a name the planner never gave is a 404 with the message", async () => {
    const res = await get("graph/database?name=nope");
    expect(res.status).toBe(404);
    const body = (await res.json()) as ApiFailure;
    expect(body.error).toBe("not_found");
    expect(body.message).toBe("no database nope in the code graph; none is named yet");
  });
});

describe("with databases named", () => {
  beforeAll(() => {
    nameDatabase("shop", ["db/shop"]);
    nameDatabase("audit", ["db/audit/**"]);
    // Its patterns hold no creating statement.
    nameDatabase("archive", ["db/archive"]);
  });

  test("the list gives each database with its purpose and table count, the mark for none created, and the tables in none", async () => {
    const overview = await overviewOf();
    const by = (name: string) => overview.databases.find((d) => d.name === name);
    expect(by("shop")).toMatchObject({ purpose: "The shop database.", tables: 2, noCreatingStatement: false });
    expect(by("audit")).toMatchObject({ tables: 1, noCreatingStatement: false });
    expect(by("archive")).toMatchObject({ tables: 0, noCreatingStatement: true });
    const none = await diagramOf("graph/database");
    expect(names(none.diagram)).toEqual(["seeds"]);
    expect(overview.tablesInNoDatabase).toBe(none.diagram.tables.length);
  });

  test("one database's diagram: its tables with columns and keys, its links, its marks and its Mermaid text", async () => {
    const shop = await diagramOf("graph/database?name=shop");
    expect(shop.database).toBe("shop");
    expect(names(shop.diagram)).toEqual(["customers", "orders", "warehouses"]);
    const table = (name: string) => shop.diagram.tables.find((t) => t.name === name)!;
    expect(table("customers").marks).toEqual(["reshaped"]);
    expect(table("customers").columns[0]).toEqual({ name: "id", type: "INTEGER", notNull: false, primaryKey: true });
    expect(table("warehouses")).toMatchObject({ defined: false, columns: [], marks: ["not_defined_in_repo"] });
    expect(shop.diagram.links).toEqual([
      { from: "orders", columns: ["customer_id"], to: "customers", referred: ["id"] },
      { from: "orders", columns: ["warehouse_id"], to: "warehouses", referred: ["id"] },
    ]);
    expect(shop.mermaid).toContain('"orders" }o--|| "customers" : "customer_id"');
  });

  test("a database with no tables answers an empty diagram, and a name not given is still a 404", async () => {
    expect((await diagramOf("graph/database?name=archive")).diagram).toEqual({ tables: [], links: [] });
    const res = await get("graph/database?name=nope");
    expect(res.status).toBe(404);
    expect(((await res.json()) as ApiFailure).message).toBe("no database nope in the code graph; the databases are archive, audit, shop");
  });

  describe("the page", () => {
    test("the list: each database with its purpose and table count, the mark, and the tables in no named database", () => {
      const [list] = render([{ hash: "#/code/databases", texts: ["The shop database.", "Pick a database"], selectors: ['[aria-label="Code page"] a[aria-current="page"]'] }]);
      for (const text of ["shop", "2 tables", "audit", "1 table", "archive", "No creating statement in its patterns", "Tables in no named database"]) expect(list!.text).toContain(text);
      expect(list!.found['[aria-label="Code page"] a[aria-current="page"]']).toEqual(["Databases"]);
    });

    test("a database's diagram: entities with columns and keys, marks in words, labelled lines, its foreign keys as text and the Mermaid text to copy", () => {
      const selectors = [
        '[data-entity="warehouses"]',
        '[data-entity="warehouses"] table',
        '[data-entity="orders"] abbr[title="foreign key"]',
        '[data-entity="orders"] abbr[title="primary key"]',
        '[data-entity="customers"] [data-mark]',
        '[data-entity="customers"] tbody th',
        "svg text",
        'button[aria-label="Copy Mermaid erDiagram of the database shop"]',
        '[aria-label="Foreign keys"] li',
      ];
      const [shop] = render([{ hash: "#/code/databases?db=shop", texts: ["Foreign keys", "erDiagram"], selectors }]);
      const found = shop!.found;
      // A table not defined in this repo shows by name alone, with its mark in words.
      expect(found['[data-entity="warehouses"]']).toEqual(["warehousesNot defined in this repo"]);
      expect(found['[data-entity="warehouses"] table']).toEqual([]);
      expect(found['[data-entity="orders"] abbr[title="foreign key"]']).toEqual(["FK", "FK"]);
      expect(found['[data-entity="orders"] abbr[title="primary key"]']).toEqual(["PK"]);
      expect(found['[data-entity="customers"] [data-mark]']).toEqual(["Reshaped by a statement"]);
      expect(found['[data-entity="customers"] tbody th']).toEqual(["id", "name"]);
      // Each foreign key is a line labelled with its columns, and listed as text below the drawing.
      expect(found["svg text"]).toEqual(["customer_id", "warehouse_id"]);
      expect(found['[aria-label="Foreign keys"] li']).toEqual(["orders (customer_id) → customers (id)", "orders (warehouse_id) → warehouses (id)"]);
      expect(found['button[aria-label="Copy Mermaid erDiagram of the database shop"]']).toHaveLength(1);
      expect(shop!.text).toContain('"orders" }o--|| "customers" : "customer_id"');
      expect(shop!.text).toContain("not null");
    });

    test("a database with no tables, and the tables in no named database", () => {
      render([
        { hash: "#/code/databases?db=archive", texts: ["No tables in archive"] },
        { hash: "#/code/databases?nodb=1", texts: ["seeds", "1 table, 0 foreign keys"] },
      ]);
    });
  });
});
