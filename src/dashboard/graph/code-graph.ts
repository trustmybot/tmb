// The code graph page's data: the project's graph at its base branch, one level at a time.
// Folders, then a folder's files, then a file's classes and functions with the ones inside them,
// and one function with its callers and what it calls. Nothing here draws every function at
// once, and nothing here writes: the page reads the same graph the agents' lookups read.
import type { Database } from "bun:sqlite";
import {
  areasOf,
  CALL_EDGES,
  type CallCounts,
  type CallState,
  countsOf,
  databaseDiagram,
  type DatabaseOverview,
  databaseOverview,
  diagramMermaid,
  FUNCTION_KINDS,
  HandlerError,
  languageCounts,
  listAreas,
  listConcepts,
  NODE_LABELS,
  SEARCHED_KINDS,
  type SearchedKind,
  searchCode,
  similarNames,
  symbolCard,
  UnknownDatabaseError,
  unplacedFiles,
} from "../../engine/index.ts";
import { topicWords } from "../../topic-search.ts";
import { HttpError } from "../http/index.ts";
import { AreaLinks, type FileEdge, weighed } from "./area-links.ts";
import type { AreaMapResult, AreaResult, AreasResult, ConceptResult, ConceptsResult, DiagramResult, FileGraphEdge, FileGraphResult, FileResult, FileSymbol, Found, FunctionResult, GraphPlace, NodeRef, PassingConcept, SearchResult, TreeArea, TreeChild, TreeResult } from "./code-graph-types.ts";
import { codeWord, type DeclaredCode, generalWord, SYMBOL_LANGUAGE, UNKNOWN_CODE } from "./code-words.ts";
import { conceptLinks } from "./concept-links.ts";

// Functions, not constants: a tmb whose code-graph did not load still loads this file, so it reads none of code-graph's values before a call.
const kindList = (): string[] => [...FUNCTION_KINDS];
const functionIn = (): string => kindList().map(() => "?").join(", ");
const callKinds = (): readonly string[] => CALL_EDGES;
/** The edges drawn between folders and files: proven calls and proven imports. */
const edgeKinds = (): string[] => [...callKinds(), "imports"];
/** Kinds drawn on a file's view: the functions and the types that hold them. */
const drawnKinds = (): string[] => [...kindList(), NODE_LABELS.type];

export const SEARCH_MAX = 30;
/** The most concepts, and the most areas, a search lists before its link to the view that shows them all. */
const TOPIC_MAX = 5;
const NOTHING_FOUND = { first: [], mayHaveMore: false };
const foundOf = <T>(first: T[]): Found<T> => ({ first, mayHaveMore: first.length === TOPIC_MAX });

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The child of `dir` that holds `path`, or null when `path` is not under `dir`. */
export function childOf(dir: string, path: string): string | null {
  if (dir === ".") {
    const slash = path.indexOf("/");
    return slash === -1 ? path : path.slice(0, slash);
  }
  if (!path.startsWith(`${dir}/`)) return null;
  const slash = path.indexOf("/", dir.length + 1);
  return slash === -1 ? path : path.slice(0, slash);
}

/** The folder a pattern starts at: its folders before the first one with a wildcard, or the whole of a pattern without one. */
export function literalStart(pattern: string): string {
  const parts = pattern.replace(/^\.?\//, "").replace(/\/+$/, "").split("/");
  const wild = parts.findIndex((part) => /[*?[\]{}]/.test(part));
  return (wild === -1 ? parts : parts.slice(0, wild)).join("/") || ".";
}

type Anchor = { path: string; qualifiedName: string };

type Concept = ReturnType<typeof listConcepts>[number];

/** The concepts by the place `placeOf` gives each of their anchors, a file or one function of it, each concept once a place. */
function conceptsBy(concepts: Concept[], placeOf: (anchor: Anchor) => string): Map<string, PassingConcept[]> {
  const passing = new Map<string, PassingConcept[]>();
  for (const { name, kind, status, anchors } of concepts) {
    const here = new Map<string, number[]>();
    anchors.forEach((anchor, i) => {
      const place = placeOf(anchor);
      here.set(place, [...(here.get(place) ?? []), i + 1]);
    });
    for (const [place, steps] of here) passing.set(place, [...(passing.get(place) ?? []), { name, kind, status, steps, of: anchors.length }]);
  }
  return passing;
}

/** The names closest to a mistyped one, or every name when none is close. */
function closestNames(typed: string, entries: readonly { name: string }[]): string[] {
  const names = entries.map(({ name }) => name);
  const similar = similarNames(typed, names);
  return similar.length > 0 ? similar : names;
}

/** The entry of that name; an unknown one is a 404 with the closest names, under `list`. */
function namedEntry<T extends { name: string }>(entries: readonly T[], name: string, kind: "area" | "concept", list: "areas" | "concepts"): T {
  const entry = entries.find((e) => e.name === name);
  if (entry === undefined) throw new HttpError(404, "not_found", `no ${kind} ${JSON.stringify(name)} in the code graph`, { [list]: closestNames(name, entries) });
  return entry;
}

/** Whether a concept has a step, still there, in the area `name`, by the areas `areasAt` gives a file. */
const hasStepIn = (concept: Concept, name: string, areasAt: (path: string) => Iterable<string>): boolean =>
  concept.anchors.some((anchor) => anchor.present && [...areasAt(anchor.path)].includes(name));

const filePlace = ({ path }: Anchor): string => path;
const functionPlace = ({ path, qualifiedName }: Anchor): string => `${path}#${qualifiedName}`;

type SymbolRow = {
  id: number;
  path: string;
  kind: string;
  qualified_name: string;
  name: string;
  signature: string;
  doc: string;
  start_line: number | null;
  end_line: number | null;
  exported: number;
  parent_id: number | null;
  unnamed: number;
  lang: string | null;
};

type FileRow = { path: string; lang: string | null; lane: string; parse_error: string | null; parsed: number };

/** `parsed` is 1 for a file that holds its own symbol, which every parsed file does. */
const fileColumns = (): string =>
  `f.path, f.lang, f.lane, f.parse_error, EXISTS (SELECT 1 FROM symbols m WHERE m.layer = f.layer AND m.path = f.path AND m.kind = '${NODE_LABELS.file}') AS parsed`;

const SYMBOL_COLUMNS = `s.id, s.path, s.kind, s.qualified_name, s.name, s.signature, s.doc, s.start_line, s.end_line, s.exported, s.parent_id, s.unnamed, ${SYMBOL_LANGUAGE}`;

/** The code graph page's reads over one graph layer, on the connection the read opened. */
export class CodeGraphView {
  constructor(
    private readonly db: Database,
    private readonly layer: string,
  ) {}

  private functionCounts(): Map<string, number> {
    const { db, layer } = this;
    const rows = db.query(`SELECT path, count(*) AS n FROM symbols WHERE layer = ? AND kind IN (${functionIn()}) GROUP BY path`).all(layer, ...kindList()) as { path: string; n: number }[];
    return new Map(rows.map((r) => [r.path, r.n]));
  }

  /** Why a file of a known language holds no symbols, or null when it was parsed. */
  private notParsedReason(file: FileRow): string | null {
    return file.lang === null || file.parsed === 1 ? null : (file.parse_error ?? "not parsed");
  }

  /** The proven edges between two files, one row per source file, target file and kind. */
  private fileEdges(): FileEdge[] {
    const { db, layer } = this;
    return db
      .query(
        `SELECT s.path AS src, d.path AS dst, e.kind, count(*) AS n FROM edges e
           JOIN symbols s ON s.id = e.src_id JOIN symbols d ON d.id = e.dst_id
          WHERE e.layer = ? AND e.dst_id IS NOT NULL AND e.kind IN (${edgeKinds().map(() => "?").join(", ")}) AND s.path <> d.path
          GROUP BY s.path, d.path, e.kind ORDER BY s.path, d.path, e.kind`,
      )
      .all(layer, ...edgeKinds()) as FileEdge[];
  }

  /** One folder: its subfolders and files, how many functions each holds, and the proven edges between them; at the top folder, the files per language too. */
  tree(dir: string): TreeResult | null {
    const { db, layer } = this;
    const path = dir === "" ? "." : dir.replace(/^\.\//, "").replace(/\/+$/, "");
    if (!db.query("SELECT 1 FROM dirs WHERE layer = ? AND path = ?").get(layer, path)) return null;
    const counts = this.functionCounts();
    const byChild = new Map<string, number>();
    let total = 0;
    for (const [file, n] of counts) {
      const child = childOf(path, file);
      if (child === null) continue;
      byChild.set(child, (byChild.get(child) ?? 0) + n);
      total += n;
    }
    const dirs = db.query("SELECT path, file_count FROM dirs WHERE layer = ? AND parent = ? ORDER BY path").all(layer, path) as { path: string; file_count: number }[];
    const files = db.query(`SELECT ${fileColumns()} FROM files f WHERE f.layer = ? AND f.dir = ? ORDER BY f.path`).all(layer, path) as FileRow[];
    // Every file under the folder, by the child it is under, to name each child's main area.
    const under = db.query(path === "." ? "SELECT path FROM files WHERE layer = ?" : "SELECT path FROM files WHERE layer = ? AND substr(path, 1, ?) = ?");
    const below = (path === "." ? under.all(layer) : under.all(layer, path.length + 1, `${path}/`)) as { path: string }[];
    const mainArea = new Map([...areasOf(db, below.map((r) => r.path))].map(([file, areas]) => [file, areas[0] ?? null]));
    const concepts = conceptsBy(listConcepts(db), filePlace);
    const childArea = new Map<string, string | null>();
    for (const { path: file } of below) {
      const child = childOf(path, file);
      if (child === null) continue;
      const area = mainArea.get(file) ?? null;
      childArea.set(child, childArea.has(child) && childArea.get(child) !== area ? null : area);
    }
    const children: TreeChild[] = [
      ...dirs.map((d): TreeChild => ({ kind: "dir", path: d.path, name: baseName(d.path), files: d.file_count, functions: byChild.get(d.path) ?? 0, area: childArea.get(d.path) ?? null })),
      ...files.map(
        (f): TreeChild => ({
          kind: "file",
          path: f.path,
          name: baseName(f.path),
          lang: f.lang,
          codeType: f.lane,
          functions: byChild.get(f.path) ?? 0,
          notParsed: this.notParsedReason(f),
          area: childArea.get(f.path) ?? null,
          concepts: concepts.get(f.path) ?? [],
        }),
      ),
    ];
    const shown = new Set(children.map((c) => c.area));
    const areas = listAreas(db)
      .filter((a) => shown.has(a.name))
      .map((a): TreeArea => ({ name: a.name, purpose: a.purpose, parent: a.parent, status: a.status }));

    const edges = weighed(this.fileEdges(), ({ src, dst }) => {
      const [from, to] = [childOf(path, src), childOf(path, dst)];
      return from === null || to === null || from === to ? [] : [[from, to]];
    });
    return { path, functions: total, children, edges, areas, languages: path === "." ? languageCounts(db, layer) : [] };
  }

  /**
   * Every file of the layer with its main area as its purpose, and the proven edges between files:
   * one per source file, target file and kind, weighed by how many edges of that kind join them.
   */
  files(): FileGraphResult {
    const { db, layer } = this;
    const paths = (db.query("SELECT path FROM files WHERE layer = ? ORDER BY path").all(layer) as { path: string }[]).map((r) => r.path);
    const areas = areasOf(db, paths);
    const concepts = conceptsBy(listConcepts(db), filePlace);
    const index = new Map(paths.map((p, i) => [p, i]));
    const edges: FileGraphEdge[] = [];
    for (const r of this.fileEdges()) {
      const src = index.get(r.src);
      const dst = index.get(r.dst);
      if (src !== undefined && dst !== undefined) edges.push({ src, dst, kind: r.kind, weight: r.n });
    }
    return { files: paths.map((path) => ({ path, purpose: areas.get(path)?.[0] ?? "", concepts: concepts.get(path) ?? [] })), edges };
  }

  /** One file: its types and functions, each inside its container, with the proven calls between them. */
  file(filePath: string): FileResult | null {
    const { db, layer } = this;
    const path = filePath.replace(/^\.\//, "");
    const row = db.query(`SELECT ${fileColumns()} FROM files f WHERE f.layer = ? AND f.path = ?`).get(layer, path) as FileRow | null;
    if (!row) return null;
    const rows = db
      .query(`SELECT ${SYMBOL_COLUMNS} FROM symbols s WHERE s.layer = ? AND s.path = ? AND s.kind IN (${drawnKinds().map(() => "?").join(", ")}) ORDER BY s.start_line, s.id`)
      .all(layer, path, ...drawnKinds()) as SymbolRow[];
    const drawn = new Set(rows.map((r) => r.id));
    const counts = new Map<number, { unresolved: number; callsOut: number }>();
    const tallies = db
      .query(
        `SELECT e.src_id AS id,
                sum(e.resolution = 'unresolved' AND e.kind NOT IN ('imports', 'references') AND e.call_state IS NOT 'external') AS unresolved,
                sum(e.dst_id IS NOT NULL AND e.kind IN (${callKinds().map(() => "?").join(", ")}) AND d.path <> ?) AS calls_out
           FROM edges e JOIN symbols s ON s.id = e.src_id LEFT JOIN symbols d ON d.id = e.dst_id
          WHERE s.layer = ? AND s.path = ? GROUP BY e.src_id`,
      )
      .all(...callKinds(), path, layer, path) as { id: number; unresolved: number; calls_out: number }[];
    for (const t of tallies) counts.set(t.id, { unresolved: t.unresolved ?? 0, callsOut: t.calls_out ?? 0 });
    const states = db
      .query(
        `SELECT e.src_id AS id, e.call_state AS state, count(*) AS n FROM edges e JOIN symbols s ON s.id = e.src_id
          WHERE s.layer = ? AND s.path = ? AND e.call_state IS NOT NULL GROUP BY e.src_id, e.call_state`,
      )
      .all(layer, path) as { id: number; state: CallState; n: number }[];
    const callsOf = (id: number): CallCounts => countsOf(states.filter((r) => r.id === id));
    const symbols = rows.map(
      (r): FileSymbol => ({
        id: r.id,
        kind: r.kind,
        word: codeWord(r),
        name: r.unnamed === 1 ? r.qualified_name : r.name,
        qualifiedName: r.qualified_name,
        unnamed: r.unnamed === 1,
        parent: r.parent_id !== null && drawn.has(r.parent_id) ? r.parent_id : null,
        startLine: r.start_line,
        endLine: r.end_line,
        signature: r.signature,
        unresolved: counts.get(r.id)?.unresolved ?? 0,
        callsOut: counts.get(r.id)?.callsOut ?? 0,
        calls: callsOf(r.id),
      }),
    );
    const internal = db
      .query(
        `SELECT e.src_id AS src, e.dst_id AS dst, count(*) AS n FROM edges e JOIN symbols s ON s.id = e.src_id JOIN symbols d ON d.id = e.dst_id
          WHERE s.layer = ? AND s.path = ? AND d.path = ? AND e.kind IN (${callKinds().map(() => "?").join(", ")}) GROUP BY e.src_id, e.dst_id`,
      )
      .all(layer, path, path, ...callKinds()) as { src: number; dst: number; n: number }[];
    return {
      path,
      lang: row.lang,
      codeType: row.lane,
      notParsed: this.notParsedReason(row),
      areas: areasOf(db, [path]).get(path) ?? [],
      concepts: conceptsBy(listConcepts(db), filePlace).get(path) ?? [],
      functions: symbols.filter((s) => FUNCTION_KINDS.has(s.kind)).length,
      symbols,
      edges: internal.filter((l) => drawn.has(l.src) && drawn.has(l.dst) && l.src !== l.dst).map((l) => ({ from: l.src, to: l.dst, count: l.n })),
    };
  }

  private idOf(path: string, qualifiedName: string, kind?: string): number | null {
    const { db, layer } = this;
    const row = db
      .query(
        `SELECT id FROM symbols WHERE layer = ? AND path = ? AND qualified_name = ? AND unnamed = 0 ${kind === undefined ? "" : "AND kind = ?"} ORDER BY id LIMIT 1`,
      )
      .get(...([layer, path, qualifiedName, ...(kind === undefined ? [] : [kind])] as string[])) as { id: number } | null;
    return row?.id ?? null;
  }

  /** The same entries, each with the word for the symbol its id opens; one with no id is a file's top level, or code the graph holds no symbol of. */
  private worded<T extends { id: number | null; kind: string }>(entries: readonly T[]): (T & { word: string })[] {
    const ids = JSON.stringify(entries.flatMap(({ id }) => id ?? []));
    const rows = this.db.query(`SELECT s.id, s.kind, s.signature, ${SYMBOL_LANGUAGE} FROM json_each(?) a JOIN symbols s ON s.id = a.value`).all(ids) as (DeclaredCode & { id: number })[];
    const words = new Map(rows.map((row) => [row.id, codeWord(row)]));
    return entries.map((entry) => ({ ...entry, word: (entry.id === null ? undefined : words.get(entry.id)) ?? (entry.kind === NODE_LABELS.file ? generalWord(entry.kind) : UNKNOWN_CODE) }));
  }

  /**
   * One symbol found by its file and qualified name, the address that outlives a rebuild of the
   * graph: the first named one by id, as `idOf` picks, or null when the file holds none by that name.
   */
  functionByName(path: string, qualifiedName: string): FunctionResult | null {
    const { db, layer } = this;
    const row = db
      .query(`SELECT id FROM symbols WHERE layer = ? AND path = ? AND qualified_name = ? AND unnamed = 0 AND kind <> '${NODE_LABELS.file}' ORDER BY id LIMIT 1`)
      .get(layer, path, qualifiedName) as { id: number } | null;
    return row === null ? null : this.functionView(row.id);
  }

  /** One symbol with its callers and what it calls: the same card the agents' lookup gives, with ids to open each. */
  functionView(id: number): FunctionResult | null {
    const { db, layer } = this;
    const row = db.query(`SELECT ${SYMBOL_COLUMNS} FROM symbols s WHERE s.layer = ? AND s.id = ? AND s.kind <> '${NODE_LABELS.file}'`).get(layer, id) as SymbolRow | null;
    if (!row) return null;
    const card = symbolCard(db, layer, row);
    const concepts = listConcepts(db);
    const callers: NodeRef[] = this.worded(card.callers.map((c) => ({ ...c, id: c.kind === NODE_LABELS.file ? null : this.idOf(c.path, c.qualifiedName, c.kind) })));
    // A call of the symbol's own code has no edge, so it draws none from the symbol to itself.
    const targets = card.callees
      .filter((c) => c.target !== null && c.own !== 1)
      .map((c) => ({
        id: this.idOf(c.target!.path, c.target!.qualifiedName),
        qualifiedName: c.target!.qualifiedName,
        kind: c.edge,
        path: c.target!.path,
        lines: c.lines,
        moreLines: c.moreLines,
      }));
    const callees: NodeRef[] = this.worded(targets);
    const parentRow = row.parent_id === null ? null : (db.query("SELECT kind, qualified_name, unnamed FROM symbols WHERE id = ?").get(row.parent_id) as { kind: string; qualified_name: string; unnamed: number } | null);
    const hasParent = parentRow !== null && parentRow.kind !== NODE_LABELS.file;
    return {
      id: row.id,
      name: row.unnamed === 1 ? row.qualified_name : row.name,
      unnamed: row.unnamed === 1,
      parent: hasParent ? row.parent_id : null,
      parentName: hasParent && parentRow.unnamed === 0 ? parentRow.qualified_name : null,
      word: codeWord(row),
      card,
      concepts: row.unnamed === 1 ? [] : (conceptsBy(concepts, functionPlace).get(functionPlace({ path: row.path, qualifiedName: row.qualified_name })) ?? []),
      fileConcepts: conceptsBy(concepts, filePlace).get(row.path) ?? [],
      callers,
      callees,
      more: { callers: card.more.callers, callees: card.more.callees },
      // A member read as a value on no proof is kept as an unresolved reference, which is no call.
      unresolved: card.callees.filter((c) => c.resolution === "unresolved" && c.edge !== "imports" && c.edge !== "references" && c.state !== "external").length,
    };
  }

  /** What `words`, a topic or a name, finds by tmb's own search, in the whole project or in one area; an unknown area is a 404 with the closest names. */
  search(words: string, area?: string): SearchResult {
    try {
      return this.found(words, area);
    } catch (error) {
      if (area === undefined || !(error instanceof HandlerError) || error.code !== "not_found") throw error;
      throw new HttpError(404, error.code, error.message, { areas: closestNames(area, listAreas(this.db)) });
    }
  }

  private found(words: string, area: string | undefined): SearchResult {
    const { db, layer } = this;
    if (topicWords(words).length === 0) {
      // The engine refuses a search of no words before it looks at the area, so the area is asked for by its name.
      if (area !== undefined) searchCode(db, layer, { words: area, area, types: ["area"] });
      return { concepts: NOTHING_FOUND, areas: NOTHING_FOUND, hits: [] };
    }
    const topics = (type: SearchedKind) => searchCode(db, layer, { words, area, types: [type], limit: TOPIC_MAX }).topics ?? [];
    const concepts = topics("concept").flatMap((topic) => (topic.kind === "concept" ? [{ name: topic.name, kind: topic.conceptKind, body: topic.text }] : []));
    const areas = topics("area").flatMap((topic) => (topic.kind === "area" ? [{ name: topic.name, purpose: topic.purpose }] : []));
    // With no topic in the area, one question for every kind makes the engine say so and name the topics outside it.
    const isTopicless = area !== undefined && concepts.length === 0 && areas.length === 0;
    const { code = [], note, outside } = searchCode(db, layer, { words, area, types: isTopicless ? SEARCHED_KINDS : ["code"], limit: SEARCH_MAX, symbolsOnly: true, productFirst: true });
    return {
      concepts: foundOf(concepts),
      areas: foundOf(areas),
      hits: this.worded(code.flatMap((hit) => {
        if (hit.kind !== "symbol") return [];
        const { name, qualifiedName, symbolKind: kind, path, line } = hit;
        const id = this.idOf(path, qualifiedName, kind);
        return id === null ? [] : [{ id, name, qualifiedName, kind, path, line }];
      })),
      ...(isTopicless && note !== undefined ? { note, outside: outside ?? [] } : {}),
    };
  }

  /** Those of `paths` that the graph holds as a file or as a folder, in one query. */
  private held(table: "files" | "dirs", paths: readonly string[]): Set<string> {
    const rows = this.db.query(`SELECT path FROM ${table} WHERE layer = ? AND path IN (SELECT value FROM json_each(?))`).all(this.layer, JSON.stringify(paths)) as { path: string }[];
    return new Set(rows.map(({ path }) => path));
  }

  /** Where each pattern opens: the file it names, or the folder it starts at; null when the graph holds neither. */
  private placesOf(patterns: readonly string[]): (pattern: string) => GraphPlace | null {
    const starts = patterns.map(literalStart);
    const [dirs, files] = [this.held("dirs", starts), this.held("files", starts)];
    return (pattern) => {
      const path = literalStart(pattern);
      if (dirs.has(path)) return { dir: path };
      return files.has(path) ? { file: path } : null;
    };
  }

  /** The project's areas with where each pattern opens and the concepts that have a step in it, the built-in one last. */
  areas(): AreasResult {
    const { db, layer } = this;
    const concepts = listConcepts(db);
    const areasByPath = areasOf(db, concepts.flatMap((c) => c.anchors.map((a) => a.path)));
    const { n: files } = db.query("SELECT count(*) AS n FROM files WHERE layer = ?").get(layer) as { n: number };
    const areas = listAreas(db);
    const placeOf = this.placesOf(areas.flatMap((a) => a.include));
    return {
      files,
      unplaced: unplacedFiles(db, layer, 1).count,
      areas: areas
        .sort((a, b) => Number(a.builtin) - Number(b.builtin))
        .map((a) => ({
          name: a.name,
          purpose: a.purpose,
          searchTerms: a.searchTerms,
          parent: a.parent,
          include: a.include.map((pattern) => ({ pattern, place: placeOf(pattern) })),
          exclude: a.exclude,
          symbols: a.symbols.map(({ path, qualifiedName, present }) => ({ path, qualifiedName, present })),
          builtin: a.builtin,
          status: a.status,
          statusReason: a.statusReason,
          files: a.files,
          concepts: concepts.filter((c) => hasStepIn(c, a.name, (path) => areasByPath.get(path) ?? [])).map(({ name, kind }) => ({ name, kind })),
        })),
    };
  }

  /** The areas with their concepts and the areas of every file, which the area map and one area read alike. */
  private areaLinks() {
    const { db, layer } = this;
    const files = db.query("SELECT path, lane FROM files WHERE layer = ? ORDER BY path").all(layer) as { path: string; lane: string }[];
    const productFiles = files.filter(({ lane }) => lane !== "test").map(({ path }) => path);
    const areas = listAreas(db);
    return { areas, concepts: listConcepts(db), testFiles: files.length - productFiles.length, links: new AreaLinks(areas, productFiles, areasOf(db, files.map(({ path }) => path))) };
  }

  /** The top areas and the links between them, over product files only. */
  areaMap(): AreaMapResult {
    const { areas, concepts, testFiles, links } = this.areaLinks();
    return {
      areas: areas
        .filter(({ name }) => links.isTop(name))
        .map(({ name, purpose, status }) => ({
          name,
          purpose,
          files: links.filesIn(name).length,
          status,
          concepts: concepts.filter((c) => hasStepIn(c, name, (path) => links.areasAt(path))).length,
        })),
      links: links.betweenTops(this.fileEdges()),
      testFiles,
      unplaced: links.unplaced(),
      toUpdate: {
        areas: areas.filter(({ status }) => status !== "ok").map(({ name }) => name),
        concepts: concepts.filter(({ status }) => status !== "verified").map(({ name }) => name),
      },
    };
  }

  /** One area: what uses it, what it uses, and the concepts, areas and product files it holds. */
  area(name: string): AreaResult {
    const { areas, concepts, links } = this.areaLinks();
    const { purpose, parent, status, statusReason } = namedEntry(areas, name, "area", "areas");
    const paths = links.filesIn(name);
    const placeOf = new Map(paths.map((path, i) => [path, i]));
    const placesOf = (held: Iterable<string>) => [...new Set(held)].flatMap((path) => placeOf.get(path) ?? []).sort((a, b) => a - b);
    const smaller = areas.filter((a) => a.parent === name);
    const { usedBy, uses } = links.around(name, this.fileEdges());
    const withPlaces = (link: (typeof uses)[number]) => ({ ...link, files: placesOf(link.files) });
    return {
      name,
      purpose,
      parent,
      status,
      statusReason,
      concepts: concepts.filter((c) => hasStepIn(c, name, (path) => links.areasAt(path))).map((c) => ({ name: c.name, kind: c.kind, body: c.body, status: c.status, files: placesOf(c.anchors.flatMap(({ path, present }) => (present ? [path] : []))) })),
      areas: smaller.map((a) => ({ name: a.name, purpose: a.purpose })),
      files: paths.map((path) => {
        const holding = links.areasAt(path);
        return { path, areas: smaller.flatMap((a) => (holding.has(a.name) ? [a.name] : [])) };
      }),
      usedBy: usedBy.map(withPlaces),
      uses: uses.map(withPlaces),
    };
  }

  /** One concept as `concepts` gives it, with its steps' symbols, the calls among them and the product functions around it. */
  concept(name: string): ConceptResult {
    const entry = namedEntry(this.concepts().concepts, name, "concept", "concepts");
    return { ...entry, ...conceptLinks(this.db, this.layer, entry.steps) };
  }

  /** The project's flows and rules, each with its steps in the order stored and the main areas they touch, and whether the graph holds its design page. */
  concepts(): ConceptsResult {
    const concepts = listConcepts(this.db);
    const areasByPath = areasOf(this.db, concepts.flatMap((c) => c.anchors.map((a) => a.path)));
    const pages = this.held("files", concepts.flatMap(({ designPage }) => (designPage === null ? [] : [designPage.split("#", 1)[0]!])));
    const entries = concepts.map((c) => {
      const [page, heading] = c.designPage?.split("#", 2) ?? [];
      return {
        name: c.name,
        kind: c.kind,
        body: c.body,
        designPage: page === undefined ? null : { path: page, heading: heading ?? null, present: pages.has(page) },
        status: c.status,
        statusReason: c.statusReason,
        steps: c.anchors.map(({ path, qualifiedName, present }) => ({ path, qualifiedName, present })),
        areas: [...new Set(c.anchors.flatMap((a) => (a.present ? (areasByPath.get(a.path)?.slice(0, 1) ?? []) : [])))],
      };
    });
    return { concepts: entries };
  }

  /** The project's named databases with their table counts, and how many tables are in no named database. */
  databases(): DatabaseOverview {
    return databaseOverview(this.db, this.layer);
  }

  /**
   * One database's entity-relationship diagram with its Mermaid text; with no name, that of the
   * tables in no named database, which is every table while none is named. An unknown name is a 404.
   */
  diagram(name: string | undefined): DiagramResult {
    try {
      const diagram = databaseDiagram(this.db, this.layer, name);
      return { database: name ?? null, diagram, mermaid: diagramMermaid(diagram) };
    } catch (error) {
      if (error instanceof UnknownDatabaseError) throw new HttpError(404, "not_found", error.message);
      throw error;
    }
  }
}
