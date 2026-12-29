// The entry point to the code graph: code-graph bound to the running program's name (tmb or tmb-dev) and
// tmb's machine places. A compiled tmb loads the code-graph it downloaded (copy.ts), a run from source
// the package in node_modules; nothing else differs. A repo's graph is the file the `code-graph`
// command uses, the repo's own .code-graph/graph.db. Other engine
// folders import the graph only through this file, code-graph's MCP layer included.
//
// There may be none to load, or loading it can fail, as with no addon for this machine. The failure is
// kept in codeGraphLoadFailure for the program's entry (cli/index.ts), which brings one first for a call
// that needs it, so nothing below runs without code-graph.
//
// Top-level await, not a lazy accessor: importers keep plain named imports, and nothing in tmb imports
// this file with require() or in a cycle that a top-level await would stall.
import { Database } from "bun:sqlite";
import path from "node:path";
import type * as CodeGraph from "@trustmybot/code-graph";
import type * as CodeGraphMcp from "@trustmybot/code-graph/mcp";
import { splitAskedAs } from "../../topic-search.ts";
import { isCompiledEntry, PROJECT_DIR_NAME, programStateDir, runningName } from "../platform/index.ts";
import { codeGraphInUse, type CodeGraphInUse, loadCodeGraphInUse, loadedCodeGraph } from "./copy.ts";
import { readsInNewNames } from "./former-field-names.ts";
import { type RuntimeOptions, withBuiltinRuntime } from "./typescript-runtime.ts";

export { checkCodeGraph, makeCodeGraphSample } from "./check-copy.ts";
export { CODE_GRAPH_RANGE, codeGraphAddonFile, codeGraphBinaryFile, codeGraphDir, codeGraphInUse, type CodeGraphInUse, codeGraphRangeOf, codeGraphTarget, damagedCodeGraphFiles, forgetLoadFailure, loadedCodeGraph, putCodeGraphInUse, takesCodeGraph, whyNotLoaded } from "./copy.ts";
export { hasJsRuntime } from "./typescript-runtime.ts";
export type * from "@trustmybot/code-graph";
export type { JsonValue, Tool, ToolGroup, ToolName } from "@trustmybot/code-graph/mcp";

/** Why code-graph did not load, or null when it did. */
export let codeGraphLoadFailure: Error | null = null;
// After a failed load the exports are undefined, except TOOLS: tmb's tool schemas list its names as they load.
let cg = {} as typeof CodeGraph;
let mcp = { TOOLS: {} } as typeof CodeGraphMcp;
try {
  if (isCompiledEntry(Bun.main)) ({ cg, mcp } = await loadCodeGraphInUse());
  else {
    cg = await import("@trustmybot/code-graph");
    mcp = await import("@trustmybot/code-graph/mcp");
  }
} catch (error) {
  codeGraphLoadFailure = error instanceof Error ? error : new Error(String(error));
}

export const {
  BASE_LAYER,
  CALL_EDGES,
  CONCEPT_KINDS,
  DEFAULT_RESOLUTION_STRATEGY,
  EXTRACTOR_VERSION,
  FUNCTION_KINDS,
  GRAPH_SCHEMA_VERSION,
  LANGUAGES,
  MINIFIED,
  NODE_LABELS,
  PROGRAM_NAME,
  READ_ONLY_BUSY_TIMEOUT_MS,
  RESOLUTION_STRATEGIES,
  TESTS_AREA,
  TOO_LARGE,
  TYPE_BASED,
  UNTRUSTED_NOTE,
  UnknownAreaError,
  UnknownDatabaseError,
  areaFilter,
  areaFlags,
  areasOf,
  baseLanguages,
  callerFilesOf,
  conceptPage,
  countsOf,
  databaseDiagram,
  databaseOverview,
  diagramMermaid,
  dropLayer,
  featureLayer,
  getConcept,
  getDatabase,
  installTool,
  installsOff,
  laneOf,
  languageCounts,
  languageNamed,
  layerNotRead,
  layerNoteParts,
  layerNoteText,
  layerRow,
  listConcepts,
  listDatabases,
  mainAreasOfPaths,
  missingTools,
  notReadNote,
  notReadSummary,
  parseAnchor,
  recordMiss,
  removeArea,
  removeConcept,
  removeDatabase,
  symbolAreaFilter,
  symbolsInFile,
  taskLayer,
  testFilesOf,
  toolLine,
  unplacedFiles,
  upsertConcept,
  upsertDatabase,
} = cg;

const named = readsInNewNames(() => cg);
export const { find, lookupSymbol, projectMap, scope, symbolCard } = named;

export const { GraphSession, TOOLS, TOOL_GROUP_KEY, TOOL_GROUPS } = mcp;

/** An area with its purpose as a person reads it, and apart from it the everyday words it is searched by, "" when it has none. */
export type Area = CodeGraph.Area & { searchTerms: string };

// code-graph has no field for an area's search words, so they are stored at the end of its purpose.
function withWordsApart(area: CodeGraph.Area): Area {
  const { shown, searchTerms } = splitAskedAs(area.purpose);
  return { ...area, purpose: shown, searchTerms };
}

export const listAreas = (db: Database): Area[] => named.listAreas(db).map(withWordsApart);
/** The areas with each purpose as stored, its search words in it: only for copying areas to another graph. */
export const listStoredAreas = (db: Database): CodeGraph.Area[] => named.listAreas(db);
/** Writes an area; the purpose given is stored as it is, so joinAskedAs puts the search words into it first. */
export function upsertArea(...given: Parameters<typeof named.upsertArea>): { area: Area } | { reason: string } {
  const result = named.upsertArea(...given);
  return "reason" in result ? result : { area: withWordsApart(result.area) };
}

/** What the package needs to speak as tmb: the running program's name, which also marks a graph file as a host's. */
const graphFiles = (): CodeGraph.GraphFiles => ({ program: runningName() });

/** tmb's places: the PATH, and the running program's state folder (TMB_STATE_DIR when set). */
export function machinePlaces(env: NodeJS.ProcessEnv = process.env): CodeGraph.CopyPlaces {
  const program = runningName();
  return { ...cg.machinePlaces(env, program), stateDir: programStateDir(program, env) };
}

// Each call gives code-graph the repo's own folder, with no repo name and no data folder: only that form
// names <repo>/.code-graph/graph.db, and a linked worktree's main checkout's file.
const folderOf = (projectDir: string, repo: string | null): string => (repo === null ? projectDir : path.join(projectDir, repo));
export const graphDbPath = (projectDir: string, repo: string | null = null): string => cg.graphDbPath(folderOf(projectDir, repo));
export const openGraphDb = (projectDir: string, repo: string | null = null): Database => cg.openGraphDb(folderOf(projectDir, repo), null, graphFiles());
export const openGraphDbReadOnly = (projectDir: string, repo: string | null = null): Database => cg.openGraphDbReadOnly(folderOf(projectDir, repo), null, graphFiles());

/** Where an earlier tmb kept a repo's graph: in the project's .tmb folder. */
export const oldGraphDbPath = (projectDir: string, repo: string | null): string => cg.graphDbPath(projectDir, repo, PROJECT_DIR_NAME);
const oldGraphFiles = (): CodeGraph.GraphFiles => ({ ...graphFiles(), dataDir: PROJECT_DIR_NAME });
/** Opens an old graph to read it, never changing it; one of an older schema cannot be opened this way. */
export const openOldGraphDbReadOnly = (projectDir: string, repo: string | null): Database => cg.openGraphDbReadOnly(projectDir, repo, oldGraphFiles());
/**
 * Opens a graph file as it is, whatever its schema, only to read it. For one code-graph's read-only open
 * refused: that open makes the WAL side files, without which this one fails.
 */
function withGraphFile<T>(file: string, read: (db: Database) => T): T {
  const db = new Database(file, { readonly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}
/** Whether `file` is of an older schema than this build's, which an ordinary open upgrades. Reads the version only, so a damaged file can pass. */
export const hasOlderSchema = (file: string): boolean =>
  withGraphFile(file, (db) => {
    const { user_version: version } = db.query("PRAGMA user_version").get() as { user_version: number };
    // Another program's database mostly has no version set.
    return version !== 0 && version < cg.GRAPH_SCHEMA_VERSION;
  });
/** Throws what SQLite says of a file it finds damaged. Reads the whole file: seconds for one of a GB. */
export const checkUndamaged = (file: string): void =>
  withGraphFile(file, (db) => {
    const { quick_check: found } = db.query("PRAGMA quick_check(1)").get() as { quick_check: string };
    if (found !== "ok") throw new Error(`it is damaged: ${found}`);
  });
/** The built-in tests area's id in a graph file of an older schema, which code-graph's own reads refuse; null when it has none. */
export const olderTestsAreaId = (file: string): string | null =>
  withGraphFile(file, (db) => (db.query("SELECT id FROM areas WHERE name = ? AND builtin = 1").get(cg.TESTS_AREA) as { id: string } | null)?.id ?? null);
/** Opens an old graph that is there, to copy from it; one of an older schema is upgraded first. */
export function openOldGraphDb(projectDir: string, repo: string | null): Database {
  try {
    return openOldGraphDbReadOnly(projectDir, repo);
  } catch {
    return cg.openGraphDb(projectDir, repo, oldGraphFiles());
  }
}
export const newerGraphRefusal = (file: string, version: number): string => cg.newerGraphRefusal(file, version, runningName());
/** The code-graph in use when this process loaded that very one, else null: a process that loaded another is not to act on how that one came into use. */
function codeGraphInUseHere(): CodeGraphInUse | null {
  const inUse = codeGraphInUse();
  return inUse !== null && inUse.version === loadedCodeGraph() ? inUse : null;
}
/** Whether the code-graph this process loaded is the one in use and was chosen by name. */
export const runsChosenCodeGraph = (): boolean => codeGraphInUseHere()?.newestWhenChosen !== undefined;
/** Whether it rebuilds what a newer reader wrote: it is the one in use, and was chosen by name or took the place of a newer one. */
function replacesNewerReader(): boolean {
  const inUse = codeGraphInUseHere();
  return inUse?.newestWhenChosen !== undefined || inUse?.replacedNewer !== undefined;
}
/**
 * Whether a layer is left as it is, stale or not, because a newer reader than this build's wrote it: two builds
 * would else rebuild it in turns. Not when the code-graph loaded was chosen by name or took the place of a newer one: this
 * program then has no newer one that would bring the layer up to date. code-graph only raises the number, so comparing it is enough.
 */
export const isLeftToNewerReader = (layer: Pick<CodeGraph.LayerRow, "extractor">): boolean => layer.extractor > EXTRACTOR_VERSION && !replacesNewerReader();
export async function buildLayer(db: Database, repoDir: string, commit: string, layer: string, options: CodeGraph.BuildOptions = {}): Promise<CodeGraph.BuildStats> {
  return cg.buildLayer(db, repoDir, commit, layer, { ...options, places: withBuiltinRuntime(options.places ?? machinePlaces()) });
}
/** Whether a build now would use the tools and packages `recorded` names: checked with the places buildLayer builds with, tmb's own runtime included. */
export const stillBuiltWith = (repoDir: string, recorded: string | null, places: CodeGraph.CopyPlaces = machinePlaces(), runtime: RuntimeOptions = {}): boolean => cg.stillBuiltWith(repoDir, recorded, withBuiltinRuntime(places, runtime));
export const toolRows = (languages: readonly string[], places: CodeGraph.CopyPlaces = machinePlaces(), repoDir?: string): CodeGraph.ToolRow[] => cg.toolRows(languages, places, repoDir);
