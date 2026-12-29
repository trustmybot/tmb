// What the code graph's reads answer: folders, files, functions, searches, databases, areas and concepts.

/** The commit and the base branch that a graph read was made at. */
export type GraphReadAt = { commit: string; baseBranch: string };

/** A read of the graph as its route answers it. */
export type GraphRead<T> = T & GraphReadAt;

/** How many files are in one language; `language` is null for the files with none. */
export type LanguageCount = { language: string | null; files: number };

/**
 * A concept that passes through a file or a function: one of its anchors names it, or a function in
 * the file. `steps` are the places of those anchors among the concept's `of`, in order, from 1.
 */
export type PassingConcept = { name: string; kind: ConceptKind; status: string; steps: number[]; of: number };

/**
 * A child's area is its main area: for a file the first of its areas, for a folder the one main
 * area every file under it shares, else null. The page draws each area as a box around its children.
 */
export type TreeChild =
  | { kind: "dir"; path: string; name: string; files: number; functions: number; area: string | null }
  | { kind: "file"; path: string; name: string; lang: string | null; codeType: string; functions: number; notParsed: string | null; area: string | null; concepts: PassingConcept[] };

/** Proven edges between two children of the folder: calls and imports, counted. */
export type TreeEdge = { from: string; to: string; calls: number; imports: number };

export type TreeArea = { name: string; purpose: string; parent: string | null; status: string };

/**
 * `languages` is the whole layer's files per language, from the engine's `languageCounts`, in its
 * order; it is filled at the top folder only, since it does not change with the folder open, and
 * is empty below it.
 */
export type TreeResult = { path: string; functions: number; children: TreeChild[]; edges: TreeEdge[]; areas: TreeArea[]; languages: LanguageCount[] };

/** The kinds of a proven edge between two files: the code graph package's call edges and imports. */
export type FileEdgeKind = "calls" | "imports" | "runs" | "sources" | "instantiates" | "references";

/** `src` and `dst` index `files`; `weight` counts the proven edges of `kind` from one file to the other. */
export type FileGraphEdge = { src: number; dst: number; kind: FileEdgeKind; weight: number };

/** Every file of the layer, its main area as its purpose ("" when none) and the concepts that pass through it, and the edges between files. */
export type FileGraphResult = { files: { path: string; purpose: string; concepts: PassingConcept[] }[]; edges: FileGraphEdge[] };

/** The calls written in a symbol by state: resolved to the repo's code, external, unresolved. */
export type CallCounts = { resolved: number; external: number; unresolved: number };

export type FileSymbol = {
  id: number;
  kind: string;
  /** Its kind in the words of its own language, as in every type below. */
  word: string;
  name: string;
  qualifiedName: string;
  unnamed: boolean;
  /** The class or function it sits inside; null at the top of the file. */
  parent: number | null;
  startLine: number | null;
  endLine: number | null;
  signature: string;
  /** Calls made inside it that could not be proven to mean one definition; an external call is not one (trustmybot/tmb#477). */
  unresolved: number;
  /** Proven calls made inside it to definitions in other files. */
  callsOut: number;
  /** The calls written in it, not in the unnamed functions inside it, by state (trustmybot/tmb#252). */
  calls: CallCounts;
};

export type FileResult = {
  path: string;
  lang: string | null;
  codeType: string;
  notParsed: string | null;
  /** The file's areas, its main one first; each of its functions is in them too. */
  areas: string[];
  concepts: PassingConcept[];
  functions: number;
  symbols: FileSymbol[];
  /** Proven calls between the symbols of this file. */
  edges: { from: number; to: number; count: number }[];
};

/** One caller or callee, listed once with its lines (the first few, and a count of the rest), and the id to open it by. */
export type NodeRef = { id: number | null; qualifiedName: string; kind: string; word: string; path: string; lines: number[]; moreLines: number };

/**
 * The card the agents' lookup gives of the symbol, which the answer carries whole: here the parts read of it.
 * `callees` are the references made in it, proven or not.
 */
export type FunctionCard = {
  symbol: { kind: string; qualifiedName: string; path: string; startLine: number | null; endLine: number | null; signature: string; doc: string; exported: boolean };
  callees: { name: string }[];
  calls: CallCounts;
  /** Set when some of its calls are unresolved. */
  callsNote?: string;
  /** Its areas, its main one first. */
  areas?: string[];
};

export type FunctionResult = {
  id: number;
  name: string;
  unnamed: boolean;
  parent: number | null;
  /** The container's qualified name, to link it by name; null when it has none or is unnamed. */
  parentName: string | null;
  word: string;
  card: FunctionCard;
  concepts: PassingConcept[];
  /** The concepts that pass through its file. */
  fileConcepts: PassingConcept[];
  /** The card's callers, each with the id to open it by; a caller at the top level of a file has no id. */
  callers: NodeRef[];
  /** The card's proven callees, each with its id. */
  callees: NodeRef[];
  /** How many distinct callers and callees the card left out past its cap. */
  more: { callers: number; callees: number };
  /** References made inside it that could not be proven; an external call is not one (trustmybot/tmb#477). */
  unresolved: number;
};

export type SearchHit = { id: number; name: string; qualifiedName: string; kind: string; word: string; path: string; line: number | null };

/** What a topic finds of one kind: the first few, the best match first; the search counts no more, so `mayHaveMore` is set when the few are as many as it lists. */
export type Found<T> = { first: T[]; mayHaveMore: boolean };

/**
 * What a topic finds: the concepts and the areas about it, and its code. When no concept or area in the area
 * searched matches, `note` says so and `outside` names the closest topics outside it.
 */
export type SearchResult = {
  concepts: Found<Pick<ConceptEntry, "name" | "kind" | "body">>;
  areas: Found<Pick<AreaEntry, "name" | "purpose">>;
  hits: SearchHit[];
  note?: string;
  outside?: { kind: "concept" | "area"; name: string }[];
};

/** A named database as the planner wrote it, with how many tables its statements create and whether its patterns hold no creating statement. */
export type DatabaseSummary = { id: string; name: string; purpose: string; include: string[]; exclude: string[]; updatedAt: string; tables: number; noCreatingStatement: boolean };

/** GET /api/graph/databases: the named databases, and how many tables are in none of them. */
export type DatabasesResult = { databases: DatabaseSummary[]; tablesInNoDatabase: number };

export type DiagramMark = "not_defined_in_repo" | "reshaped" | "stated_differently";
export type DiagramColumn = { name: string; type: string; notNull: boolean; primaryKey: boolean };
/** A table of a diagram; `defined` when a statement of the repo creates it. */
export type DiagramTable = { name: string; defined: boolean; columns: DiagramColumn[]; marks: DiagramMark[] };
/** A foreign key: the table that holds it and its columns, the table it references and the columns there ([] when none are written). */
export type DiagramLink = { from: string; columns: string[]; to: string; referred: string[] };
export type Diagram = { tables: DiagramTable[]; links: DiagramLink[] };

/** GET /api/graph/database: one database's diagram, the database asked for (null for the tables in none), its tables and links, and its Mermaid erDiagram text. */
export type DiagramResult = { database: string | null; diagram: Diagram; mermaid: string };

/** A folder or a file of the graph, as the page opens it. */
export type GraphPlace = { dir: string } | { file: string };

/** A function, or a whole file when `qualifiedName` is empty, that an area or a concept names; `present` is false once the code is gone. */
export type CodeAnchor = { path: string; qualifiedName: string; present: boolean };

/** One area: `files` it holds, where each include pattern opens (`place` null when the graph holds nothing there), and the concepts that have a step in it. */
export type AreaEntry = {
  name: string;
  purpose: string;
  /** The everyday words it is searched by, "" when it has none; never shown. */
  searchTerms: string;
  parent: string | null;
  include: { pattern: string; place: GraphPlace | null }[];
  exclude: string[];
  /** The functions and classes it holds by name. */
  symbols: CodeAnchor[];
  builtin: boolean;
  status: string;
  statusReason: string | null;
  files: number;
  concepts: { name: string; kind: ConceptKind }[];
};

/** The areas, the built-in one last; `files` counts the whole repo's and `unplaced` those in no area. */
export type AreasResult = { files: number; unplaced: number; areas: AreaEntry[] };

export type ConceptKind = "flow" | "rule";

/** One flow or rule: its steps in the order stored, and the main area of each step still there, each once. */
export type ConceptEntry = {
  name: string;
  kind: ConceptKind;
  body: string;
  /** `present` is false when the graph holds no such file. */
  designPage: { path: string; heading: string | null; present: boolean } | null;
  status: string;
  statusReason: string | null;
  steps: CodeAnchor[];
  areas: string[];
};

/** One area on the map: `files` counts its product files and those of the areas nested in it, `concepts` the concepts with a step in them. */
export type AreaNode = { name: string; purpose: string; files: number; status: string; concepts: number };

/**
 * The top areas and the proven edges between them, product files only: an edge counts from one area to
 * another when each holds its own end of it and not the other. `testFiles` counts the test files left
 * out, `unplaced` the product files in no area, and `toUpdate` names the areas that are not ok and the broken concepts.
 */
export type AreaMapResult = { areas: AreaNode[]; links: TreeEdge[]; testFiles: number; unplaced: number; toUpdate: { areas: string[]; concepts: string[] } };

/** The proven edges between an area and the files outside it that count under `area`; null for those in no area. `files` are the area's own files at the inner end, as places in its `files`. */
export type AreaLink = { area: string | null; calls: number; imports: number; files: number[] };

/**
 * One area with the product files in it or in an area nested in it. Each file outside counts under one
 * entry of `usedBy` and `uses`: the first area beside this one that holds it, else its first top area,
 * which may be this area's own parent, else null. The most links come first. A file names the smaller
 * areas that hold it, and a concept the files it has a step in, as places in `files`.
 */
export type AreaResult = {
  name: string;
  purpose: string;
  parent: string | null;
  status: string;
  statusReason: string | null;
  concepts: (Pick<ConceptEntry, "name" | "kind" | "body" | "status"> & { files: number[] })[];
  areas: { name: string; purpose: string }[];
  files: { path: string; areas: string[] }[];
  usedBy: AreaLink[];
  uses: AreaLink[];
};

/** A step with its symbol; all three are null for a whole file and for code that is gone, which have no links. */
export type ConceptStep = CodeAnchor & { id: number | null; kind: string | null; word: string | null };

/**
 * A concept's links. `calls` joins its steps by symbol id. `usedBy` and `uses` are the product functions,
 * methods and types outside it that call its steps and that its steps call. `more` counts those past the cap,
 * `others` the files, variables and CSS selectors at the other end of a proven call edge, which take no place
 * under the cap, and `testCallers` the test code that calls its steps.
 */
export type ConceptLinks = {
  steps: ConceptStep[];
  calls: { from: number; to: number; count: number }[];
  usedBy: NodeRef[];
  uses: NodeRef[];
  more: { usedBy: number; uses: number };
  others: { usedBy: number; uses: number };
  testCallers: number;
};

export type ConceptResult = Omit<ConceptEntry, "steps"> & ConceptLinks;
