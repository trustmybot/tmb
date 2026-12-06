// The dashboard's entity-relationship diagram layout (CODE_GRAPH.md, "A database's entity-relationship
// diagram"): every table is placed once, no two entities overlap, from one table to hundreds; each
// entity is wide enough for its text and tall enough for its marks and columns; each foreign key's
// line runs between the edges of its two entities; and linked tables are placed together.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  CHAR,
  type Entity,
  entitySize,
  foreignKeyColumns,
  HEADER_H,
  layoutDiagram,
  MARK_H,
  MARK_TEXT,
  MAX_CHARS,
  PAD,
  placementOrder,
  ROW_H,
} from "../../../src/dashboard/web/views/code/diagramLayout.ts";
import { DIAGRAM_MARKS, type Diagram, type DiagramTable } from "../../../src/dashboard/web/views/code/types.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const column = (name: string, type = "INTEGER", primaryKey = false, notNull = false) => ({ name, type, notNull, primaryKey });
const table = (name: string, columns = [column("id", "INTEGER", true)], marks: DiagramTable["marks"] = []): DiagramTable => ({ name, defined: !marks.includes(DIAGRAM_MARKS.notDefined), columns, marks });

const overlaps = (a: Entity, b: Entity) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function expectNoOverlap(entities: Entity[]): void {
  for (let i = 0; i < entities.length; i++) {
    for (let j = i + 1; j < entities.length; j++) {
      if (overlaps(entities[i]!, entities[j]!)) throw new Error(`${entities[i]!.name} overlaps ${entities[j]!.name}`);
    }
  }
}

/** The numbers of an SVG path, as [x, y] pairs. */
const points = (path: string): [number, number][] => {
  const n = path.match(/-?\d+(\.\d+)?/g)!.map(Number);
  return n.reduce<[number, number][]>((out, v, i) => (i % 2 === 0 ? [...out, [v, n[i + 1]!]] : out), []);
};

const onBorder = ([x, y]: [number, number], e: Entity) => {
  const inX = x >= e.x - 0.1 && x <= e.x + e.w + 0.1;
  const inY = y >= e.y - 0.1 && y <= e.y + e.h + 0.1;
  const edgeX = Math.abs(x - e.x) < 0.2 || Math.abs(x - (e.x + e.w)) < 0.2;
  const edgeY = Math.abs(y - e.y) < 0.2 || Math.abs(y - (e.y + e.h)) < 0.2;
  return inX && inY && (edgeX || edgeY);
};

describe("one table", () => {
  test("is placed alone, inside the drawing, with no line", () => {
    const layout = layoutDiagram({ tables: [table("orders")], links: [] });
    expect(layout.entities.map((e) => e.name)).toEqual(["orders"]);
    const [e] = layout.entities;
    expect(e!.x).toBeGreaterThanOrEqual(0);
    expect(e!.x + e!.w).toBeLessThanOrEqual(layout.width);
    expect(e!.y + e!.h).toBeLessThanOrEqual(layout.height);
    expect(layout.links).toEqual([]);
  });

  test("no table gives an empty drawing", () => {
    expect(layoutDiagram({ tables: [], links: [] }).entities).toEqual([]);
  });
});

describe("an entity's size", () => {
  test("is tall enough for its header, each mark and each column", () => {
    const t = table("orders", [column("id", "INTEGER", true), column("total", "NUMERIC", false, true)], [DIAGRAM_MARKS.reshaped, DIAGRAM_MARKS.statedDifferently]);
    expect(entitySize(t).h).toBe(HEADER_H + 2 * MARK_H + 2 * ROW_H + PAD);
  });

  test("is wide enough for its name, its marks in words and its widest column, a long name cut at the limit", () => {
    const long = "x".repeat(MAX_CHARS + 30);
    const t = table(long, [column("a_rather_long_column_name", "VARCHAR(255)")], [DIAGRAM_MARKS.statedDifferently]);
    const size = entitySize(t);
    expect(size.w).toBeGreaterThanOrEqual(MAX_CHARS * CHAR + 2 * PAD);
    expect(size.w).toBeLessThan(long.length * CHAR);
    expect(size.w).toBeGreaterThanOrEqual(MARK_TEXT[DIAGRAM_MARKS.statedDifferently].length * CHAR);
    expect(size.widths.name).toBeGreaterThanOrEqual("a_rather_long_column_name".length * CHAR);
    expect(size.widths.type).toBeGreaterThanOrEqual("VARCHAR(255)".length * CHAR);
    // The cells fill the entity's width inside its padding.
    const cells = size.widths.keys + size.widths.name + size.widths.type + size.widths.nullity;
    expect(Math.abs(cells - (size.w - 2 * PAD))).toBeLessThanOrEqual(1);
  });

  test("a table not defined in this repo is its name and its mark alone", () => {
    const t = table("warehouses", [], [DIAGRAM_MARKS.notDefined]);
    expect(entitySize(t).h).toBe(HEADER_H + MARK_H + PAD);
  });

  test("a column with no type leaves room for the word untyped", () => {
    expect(entitySize(table("t", [column("x", "")])).widths.type).toBeGreaterThanOrEqual("untyped".length * CHAR);
  });
});

describe("foreign keys", () => {
  const diagram: Diagram = {
    tables: [table("customers"), table("orders", [column("id", "INTEGER", true), column("customer_id"), column("warehouse_id")]), table("warehouses", [], [DIAGRAM_MARKS.notDefined])],
    links: [
      { from: "orders", columns: ["customer_id"], to: "customers", referred: ["id"] },
      { from: "orders", columns: ["warehouse_id"], to: "warehouses", referred: ["id"] },
    ],
  };

  test("a column is a foreign key when it is one of a link's columns from its table", () => {
    const keys = foreignKeyColumns(diagram);
    expect([...keys.get("orders")!]).toEqual(["customer_id", "warehouse_id"]);
    expect(keys.has("customers")).toBe(false);
  });

  test("each link is a line from the edge of its table's entity to the edge of the referenced one, labelled with its columns", () => {
    const layout = layoutDiagram(diagram);
    const by = new Map(layout.entities.map((e) => [e.name, e]));
    expect(layout.links.map((l) => [l.from, l.to, l.label])).toEqual([
      ["orders", "customers", "customer_id"],
      ["orders", "warehouses", "warehouse_id"],
    ]);
    for (const l of layout.links) {
      const ps = points(l.path);
      expect(onBorder(ps[0]!, by.get(l.from)!)).toBe(true);
      expect(onBorder(ps.at(-1)!, by.get(l.to)!)).toBe(true);
    }
  });

  test("a composite key is labelled with all its columns", () => {
    const layout = layoutDiagram({ tables: [table("a"), table("b")], links: [{ from: "a", columns: ["x", "y"], to: "b", referred: [] }] });
    expect(layout.links[0]!.label).toBe("x, y");
  });

  test("two links between one pair of tables bow apart, so their labels do not sit on each other", () => {
    const layout = layoutDiagram({
      tables: [table("a"), table("b")],
      links: [
        { from: "a", columns: ["b1"], to: "b", referred: [] },
        { from: "a", columns: ["b2"], to: "b", referred: [] },
      ],
    });
    const [one, two] = layout.links;
    expect([one!.labelX, one!.labelY]).not.toEqual([two!.labelX, two!.labelY]);
  });

  test("a table that links to itself gets a loop on its right side", () => {
    const layout = layoutDiagram({ tables: [table("staff", [column("id", "INTEGER", true), column("manager_id")])], links: [{ from: "staff", columns: ["manager_id"], to: "staff", referred: ["id"] }] });
    const [e] = layout.entities;
    const [l] = layout.links;
    const ps = points(l!.path);
    expect(ps[0]![0]).toBe(e!.x + e!.w);
    expect(ps.at(-1)![0]).toBe(e!.x + e!.w);
    expect(l!.labelX).toBeGreaterThan(e!.x + e!.w);
    expect(l!.labelX).toBeLessThanOrEqual(layout.width);
  });
});

describe("placement", () => {
  test("linked tables are placed together, the largest group first, and one diagram always gives one order", () => {
    const diagram: Diagram = {
      tables: ["a", "b", "c", "x", "y", "lone"].map((n) => table(n)),
      links: [
        { from: "a", columns: ["b_id"], to: "b", referred: [] },
        { from: "b", columns: ["c_id"], to: "c", referred: [] },
        { from: "x", columns: ["y_id"], to: "y", referred: [] },
      ],
    };
    const order = placementOrder(diagram);
    expect(order).toEqual(["b", "a", "c", "x", "y", "lone"]);
    expect(placementOrder({ ...diagram, tables: [...diagram.tables].reverse() })).toEqual(order);
  });

  test("two hundred tables are each placed once, none overlapping another, all inside the drawing, which grows to hold them", () => {
    const tables = Array.from({ length: 200 }, (_, i) =>
      table(
        `table_${String(i).padStart(3, "0")}${"_wide".repeat(i % 7)}`,
        Array.from({ length: (i % 12) + 1 }, (_, c) => column(`column_${c}${"_long".repeat(c % 4)}`, c % 3 === 0 ? "VARCHAR(255)" : "INTEGER", c === 0, c % 2 === 0)),
        i % 17 === 0 ? [DIAGRAM_MARKS.notDefined] : i % 11 === 0 ? [DIAGRAM_MARKS.reshaped] : [],
      ),
    );
    const links = tables.flatMap((t, i) => (i === 0 ? [] : [{ from: t.name, columns: ["column_1"], to: tables[(i * 7) % i]!.name, referred: ["column_0"] }]));
    const layout = layoutDiagram({ tables, links });
    expect(layout.entities).toHaveLength(200);
    expect(new Set(layout.entities.map((e) => e.name)).size).toBe(200);
    expectNoOverlap(layout.entities);
    for (const e of layout.entities) {
      expect(e.x).toBeGreaterThanOrEqual(0);
      expect(e.y).toBeGreaterThanOrEqual(0);
      expect(e.x + e.w).toBeLessThanOrEqual(layout.width);
      expect(e.y + e.h).toBeLessThanOrEqual(layout.height);
    }
    expect(layout.links).toHaveLength(199);
    // Not one endless row: the drawing is closer to a square than to a line.
    expect(layout.width / layout.height).toBeLessThan(6);
    expect(layout.height / layout.width).toBeLessThan(6);
  });

  test("a link to a table the diagram does not hold is left out, never drawn to nowhere", () => {
    const layout = layoutDiagram({ tables: [table("a")], links: [{ from: "a", columns: ["z_id"], to: "z", referred: [] }] });
    expect(layout.links).toEqual([]);
  });
});
