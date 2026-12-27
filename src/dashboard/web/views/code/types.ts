// The Code page's data types: what each graph read returns.
export type Base = { commit: string; baseBranch: string };

/** A concept that passes through a file or a function: `steps` are the places of its anchors there among the concept's `of`, from 1. */
export type PassingConcept = { name: string; kind: ConceptKind; status: string; steps: number[]; of: number };
export type TreeChild =
  | { kind: 'dir'; path: string; name: string; files: number; functions: number; area: string | null }
  | { kind: 'file'; path: string; name: string; lang: string | null; codeType: string; functions: number; notParsed: string | null; area: string | null; concepts: PassingConcept[] };
export type TreeArea = { name: string; purpose: string; parent: string | null; status: string };
export type TreeData = Base & {
  path: string;
  functions: number;
  children: TreeChild[];
  edges: { from: string; to: string; calls: number; imports: number }[];
  areas: TreeArea[];
  /** The whole repo's files per language, most first, no language (null) last; filled at the top folder only. */
  languages: LanguageCount[];
};
export type LanguageCount = { language: string | null; files: number };

/** GET /api/graph/repo-cards: each working repo of the workspace with its graph as last indexed; `old_place` when its only graph is an earlier tmb's, at `file`. */
export type RepoCard =
  | { repo: string; state: 'indexed'; commit: string; indexedAt: string; files: number; symbols: number; languages: LanguageCount[] }
  | { repo: string; state: 'not_indexed' }
  | { repo: string; state: 'old_place'; file: string }
  | { repo: string; state: 'no_commit' }
  | { repo: string; state: 'unreadable'; reason: string };

export type FileSymbol = {
  id: number;
  kind: string;
  /** What its own language calls it, as in every type below. */
  word: string;
  name: string;
  qualifiedName: string;
  unnamed: boolean;
  parent: number | null;
  startLine: number | null;
  endLine: number | null;
  signature: string;
  unresolved: number;
  callsOut: number;
  calls: CallCounts;
};
/** The calls written in a function by state: resolved to the repo's code, external, unresolved. */
export type CallCounts = { resolved: number; external: number; unresolved: number };
export type FileData = Base & {
  path: string;
  lang: string | null;
  codeType: string;
  notParsed: string | null;
  areas: string[];
  concepts: PassingConcept[];
  functions: number;
  symbols: FileSymbol[];
  edges: { from: number; to: number; count: number }[];
};

/** The kinds of a proven edge between two files: the code graph package's call edges and imports, which file-graph.test.ts holds this list to. */
export const FILE_EDGE_KINDS = ['calls', 'imports', 'runs', 'sources', 'instantiates', 'references'] as const;
export type FileEdgeKind = (typeof FILE_EDGE_KINDS)[number];
/** Every file of the repo with its main area as its purpose ('' when none) and the concepts that pass through it, and the edges between files; `src` and `dst` index `files`. */
export type FileGraph = Base & {
  files: { path: string; purpose: string; concepts: PassingConcept[] }[];
  edges: { src: number; dst: number; kind: FileEdgeKind; weight: number }[];
};

/** One caller or callee, listed once with its lines: the first few, and a count of the rest. */
export type NodeRef = { id: number | null; qualifiedName: string; kind: string; word: string; path: string; lines: number[]; moreLines: number };
export type FunctionData = Base & {
  id: number;
  name: string;
  unnamed: boolean;
  parent: number | null;
  /** The container's qualified name, to link it by name; null when it has none or is unnamed. */
  parentName: string | null;
  word: string;
  card: {
    symbol: { kind: string; qualifiedName: string; path: string; startLine: number | null; endLine: number | null; signature: string; doc: string };
    calls: CallCounts;
    callsNote?: string;
    /** Its areas, its main one first. */
    areas?: string[];
  };
  concepts: PassingConcept[];
  /** The concepts that pass through its file. */
  fileConcepts: PassingConcept[];
  callers: NodeRef[];
  callees: NodeRef[];
  /** How many distinct callers and callees were left out past the cap. */
  more: { callers: number; callees: number };
  unresolved: number;
};

export type Hit = { id: number; name: string; qualifiedName: string; kind: string; word: string; path: string; line: number | null };

/** What a topic finds of one kind: the first few, the best match first; `mayHaveMore` when they are as many as the search lists. */
export type Found<T> = { first: T[]; mayHaveMore: boolean };
/**
 * GET /api/graph/search: the concepts and the areas about a topic, and its code; `note` says that no
 * concept or area in the area searched matches, and `outside` names the closest outside it.
 */
export type SearchData = Base & { concepts: Found<Pick<Concept, 'name' | 'kind' | 'body'>>; areas: Found<Pick<Area, 'name' | 'purpose'>>; hits: Hit[]; note?: string; outside?: { kind: 'concept' | 'area'; name: string }[] };

/** A database the planner named: its purpose, how many tables its statements create, and whether its patterns hold no creating statement. */
export type DatabaseSummary = { id: string; name: string; purpose: string; include: string[]; exclude: string[]; tables: number; noCreatingStatement: boolean };
export type DatabasesData = Base & { databases: DatabaseSummary[]; tablesInNoDatabase: number };

/** The marks a table of a diagram may carry, as the engine names them. */
export const DIAGRAM_MARKS = { notDefined: 'not_defined_in_repo', reshaped: 'reshaped', statedDifferently: 'stated_differently' } as const;
export type DiagramMark = (typeof DIAGRAM_MARKS)[keyof typeof DIAGRAM_MARKS];
export type DiagramColumn = { name: string; type: string; notNull: boolean; primaryKey: boolean };
export type DiagramTable = { name: string; defined: boolean; columns: DiagramColumn[]; marks: DiagramMark[] };
/** A foreign key: the table that holds it and its columns, the table it references and the columns there ([] when none are written). */
export type DiagramLink = { from: string; columns: string[]; to: string; referred: string[] };
export type Diagram = { tables: DiagramTable[]; links: DiagramLink[] };
/** One database's diagram; `database` is null for the tables in no named database. */
export type DiagramData = Base & { database: string | null; diagram: Diagram; mermaid: string };

/** Where the page opens a pattern: a folder or a file. */
export type GraphPlace = { dir: string } | { file: string };
/** A function, or a whole file when `qualifiedName` is empty, that an area or a concept names. */
export type CodeAnchor = { path: string; qualifiedName: string; present: boolean };
/** A named part of the code; `status` is ok, broken or review. */
export type Area = {
  name: string;
  purpose: string;
  /** The everyday words it is searched by, never shown. */
  searchTerms: string;
  parent: string | null;
  include: { pattern: string; place: GraphPlace | null }[];
  exclude: string[];
  symbols: CodeAnchor[];
  builtin: boolean;
  status: string;
  statusReason: string | null;
  files: number;
  concepts: { name: string; kind: ConceptKind }[];
};
export type AreasData = Base & { files: number; unplaced: number; areas: Area[] };
export type ConceptKind = 'flow' | 'rule';
/** A flow or a rule that spans files; `status` is verified or broken. */
export type Concept = {
  name: string;
  kind: ConceptKind;
  body: string;
  designPage: { path: string; heading: string | null; present: boolean } | null;
  status: string;
  statusReason: string | null;
  steps: CodeAnchor[];
  areas: string[];
};
/** One area on the map: `files` counts its product files and those of the areas nested in it, `concepts` the concepts with a step in them. */
export type AreaNode = { name: string; purpose: string; files: number; status: string; concepts: number };
/** GET /api/graph/area-map: the top areas and the links between them; `testFiles` were left out, `unplaced` product files are in no area. */
export type AreaMapData = Base & {
  areas: AreaNode[];
  links: { from: string; to: string; calls: number; imports: number }[];
  testFiles: number;
  unplaced: number;
  /** The names of the areas that are not ok and of the broken concepts. */
  toUpdate: { areas: string[]; concepts: string[] };
};
/** The links between an area and the files outside it that count under `area`; null for those in no area. `files` are the area's own files at the inner end, as places in its `files`. */
export type AreaLink = { area: string | null; calls: number; imports: number; files: number[] };
/** GET /api/graph/area: one area with what uses it, what it uses, the most links first, and what it holds; an unknown name is a 404 with the closest `areas`. */
export type AreaData = Base & {
  name: string;
  purpose: string;
  parent: string | null;
  status: string;
  statusReason: string | null;
  /** `files` are those the concept has a step in, as places in `files`. */
  concepts: (Pick<Concept, 'name' | 'kind' | 'body' | 'status'> & { files: number[] })[];
  areas: { name: string; purpose: string }[];
  /** `areas` are the smaller areas that hold the file. */
  files: { path: string; areas: string[] }[];
  usedBy: AreaLink[];
  uses: AreaLink[];
};
/** A step with its symbol; all three are null for a whole file and for code that is gone. */
export type ConceptStep = CodeAnchor & { id: number | null; kind: string | null; word: string | null };
/** GET /api/graph/concept: one concept, the calls among its steps by symbol id, and the product functions, methods and types outside it; an unknown name is a 404 with the closest `concepts`. */
export type ConceptData = Base &
  Omit<Concept, 'steps'> & {
    steps: ConceptStep[];
    calls: { from: number; to: number; count: number }[];
    usedBy: NodeRef[];
    uses: NodeRef[];
    /** How many functions were left out past the cap. */
    more: { usedBy: number; uses: number };
    /** How many files, variables and CSS selectors at the other end of a call are not listed. */
    others: { usedBy: number; uses: number };
    /** How many test functions call its steps, none of them in `usedBy`. */
    testCallers: number;
  };
