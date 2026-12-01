// The Code page's data types: what each graph read returns.
export type Base = { commit: string; baseBranch: string };

export type TreeChild =
  | { kind: 'dir'; path: string; name: string; files: number; functions: number; area: string | null }
  | { kind: 'file'; path: string; name: string; lang: string | null; lane: string; functions: number; notParsed: string | null; area: string | null };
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

export type FileSymbol = {
  id: number;
  kind: string;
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
  lane: string;
  notParsed: string | null;
  areas: string[];
  functions: number;
  symbols: FileSymbol[];
  edges: { from: number; to: number; count: number }[];
};

/** One caller or callee, listed once with its lines: the first few, and a count of the rest. */
export type NodeRef = { id: number | null; qualifiedName: string; kind: string; path: string; lines: number[]; moreLines: number };
export type FunctionData = Base & {
  id: number;
  name: string;
  unnamed: boolean;
  parent: number | null;
  card: {
    symbol: { kind: string; qualifiedName: string; path: string; startLine: number | null; endLine: number | null; signature: string; doc: string };
    calls: CallCounts;
    callsNote?: string;
  };
  callers: NodeRef[];
  callees: NodeRef[];
  /** How many distinct callers and callees were left out past the cap. */
  more: { callers: number; callees: number };
  unresolved: number;
};

export type Hit = { id: number; name: string; qualifiedName: string; kind: string; path: string; line: number | null; unnamed: boolean };
