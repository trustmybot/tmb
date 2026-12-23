// Hand-made rows of a code graph, for the tests of the dashboard's graph reads: no code is indexed.
// The database itself comes from tests/lib/record.ts (openGraph).
import type { Database } from "bun:sqlite";
import type { GraphReads } from "../../../src/dashboard/graph/index.ts";

export const LAYER = "base";

export type HandSymbol = {
  /** The qualified name, such as `Cart.total`; a name starting with `callback` is unnamed. */
  name: string;
  /** `function` unless said otherwise. */
  kind?: string;
  /** The qualified name of the symbol around it, in the same file. */
  parent?: string;
};

export type HandFile = {
  /** The parser's name for the language; the file holds no symbols without one. */
  lang?: string;
  /** The language counted for the file, null for one no language is known for. */
  language?: string | null;
  parseError?: string;
  symbols?: HandSymbol[];
};

export type HandEdge = {
  /** `<path>` for the file's own top level, or `<path>:<qualified name>`. */
  from: string;
  /** The same for a proven edge; a bare name for one that was not resolved. */
  to: string;
  kind?: string;
  /** Never set on an import or a reference, which have no call state. */
  state?: "resolved" | "external" | "unresolved";
};

export type HandGraph = { files: Record<string, HandFile>; edges?: HandEdge[] };

const parentDir = (dir: string) => (dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : ".");

/** Replaces the layer's rows by `graph`, numbering symbols from `firstId`; answers each symbol's id by its `from` form. */
export function insertGraph(db: Database, graph: HandGraph, firstId = 1): (at: string) => number {
  for (const table of ["dirs", "files", "symbols", "edges"]) db.run(`DELETE FROM ${table} WHERE layer = '${LAYER}'`);
  const ids = new Map<string, number>();
  const unnamed = new Set<number>();
  const namedAround = new Map<number, number>();
  let next = firstId;

  const dirs = new Map<string, number>([[".", 0]]);
  for (const path of Object.keys(graph.files)) {
    for (let dir = parentDir(path); ; dir = parentDir(dir)) {
      dirs.set(dir, (dirs.get(dir) ?? 0) + 1);
      if (dir === ".") break;
    }
  }
  for (const [dir, count] of dirs) {
    db.query("INSERT INTO dirs (layer, path, parent, depth, file_count) VALUES (?, ?, ?, ?, ?)").run(LAYER, dir, dir === "." ? null : parentDir(dir), dir === "." ? 0 : dir.split("/").length, count);
  }

  const symbol = db.query("INSERT INTO symbols (id, layer, path, kind, qualified_name, name, start_line, end_line, parent_id, unnamed, named_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const [path, file] of Object.entries(graph.files)) {
    db.query("INSERT INTO files (layer, path, dir, lang, blob, size, lane, parse_error, language) VALUES (?, ?, ?, ?, 'blob', 1, 'product', ?, ?)").run(
      LAYER,
      path,
      parentDir(path),
      file.lang ?? null,
      file.parseError ?? null,
      file.language ?? null,
    );
    if (file.lang === undefined || file.parseError !== undefined) continue;
    const top = next++;
    ids.set(path, top);
    symbol.run(top, LAYER, path, "file", path, path, 1, 99, null, 0, null);
    let line = 1;
    for (const s of file.symbols ?? []) {
      const id = next++;
      const parent = s.parent === undefined ? top : ids.get(`${path}:${s.parent}`)!;
      const anonymous = s.name.startsWith("callback");
      const around = unnamed.has(parent) ? namedAround.get(parent)! : parent;
      if (anonymous) {
        unnamed.add(id);
        namedAround.set(id, around);
      }
      ids.set(`${path}:${s.name}`, id);
      line++;
      symbol.run(id, LAYER, path, s.kind ?? "function", s.name, anonymous ? s.name : s.name.slice(s.name.lastIndexOf(".") + 1), line, line, parent, anonymous ? 1 : 0, anonymous ? around : null);
    }
  }

  const idAt = (at: string): number => {
    const id = ids.get(at);
    if (id === undefined) throw new Error(`no symbol at ${at}`);
    return id;
  };
  for (const edge of graph.edges ?? []) {
    const kind = edge.kind ?? "calls";
    const target = ids.get(edge.to);
    db.query("INSERT INTO edges (layer, src_id, dst_id, dst_name, kind, resolution, line, call_state) VALUES (?, ?, ?, ?, ?, ?, 1, ?)").run(
      LAYER,
      idAt(edge.from),
      target ?? null,
      edge.to.slice(edge.to.lastIndexOf(":") + 1),
      kind,
      target === undefined ? "unresolved" : "exact",
      kind === "imports" || kind === "references" ? null : (edge.state ?? (target === undefined ? "unresolved" : "resolved")),
    );
  }
  return idAt;
}

/** The base layer's own row, as a build at `commit` would leave it for a reader no tmb runs. */
export function insertLayer(db: Database, commit: string): void {
  db.query("INSERT OR REPLACE INTO layers (layer, commit_sha, extractor, built_at, files, symbols, edges, unresolved) VALUES (?, ?, 0, '2026-01-01T00:00:00.000Z', 0, 0, 0, 0)").run(LAYER, commit);
}

type Open = NonNullable<ConstructorParameters<typeof GraphReads>[3]>;

/** An open for `GraphReads` that answers from the database `open` opens, at `commit`, after `before` has run; no graph is built. */
export function handOpen(open: () => Database, commit = "c0ffee", before: () => void | Promise<void> = () => {}): Open {
  return (async () => {
    await before();
    return { db: open(), layer: LAYER, freshness: { commit, baseBranch: "main" } };
  }) as unknown as Open;
}
