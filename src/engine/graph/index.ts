// The entry point to the code graph: code-graph, loaded at run time from its one copy in tmb's state
// folder (load.ts), bound to tmb's data folder (.tmb), the running program's name (tmb or tmb-dev) and
// tmb's machine places. Other engine folders import the graph only through this file, code-graph's MCP
// layer included. With code-graph unavailable, every function here throws the reason, which names the
// fix, and codeGraphUnavailable holds it; tmb's own code keeps working.
//
// Top-level await, not a lazy accessor: importers keep plain named imports, and nothing in tmb imports
// this file with require() or in a cycle that a top-level await would stall.
import type { Database } from "bun:sqlite";
import path from "node:path";
import type * as CodeGraph from "@trustmybot/code-graph";
import { PROJECT_DIR_NAME, programStateDir, runningName } from "../platform/index.ts";
import { loadCodeGraph } from "./load.ts";
import { provideTypescriptScript } from "./typescript-script.ts";
import { unavailableCodeGraph } from "./unavailable.ts";

export type * from "@trustmybot/code-graph";
export type { JsonValue, Tool, ToolGroup, ToolName } from "@trustmybot/code-graph/mcp";
export { CODE_GRAPH_DIR_ENV, CODE_GRAPH_RANGE, type CodeGraphLoad, type CodeGraphUnavailableCode, codeGraphHome, loadCodeGraph } from "./load.ts";
export { CodeGraphUnavailableError } from "./unavailable.ts";

const loaded = await loadCodeGraph();
const { main: cg, mcp } = loaded.ok ? loaded.modules : unavailableCodeGraph(loaded.code, loaded.message);

/** Why code-graph is unavailable, naming the fix; null when it loaded. */
export const codeGraphUnavailable: string | null = loaded.ok ? null : loaded.message;

/** codeGraphUnavailable in its two parts: why code-graph did not load, and the one step that makes it load; null when it loaded. */
export const codeGraphUnavailableParts: { reason: string; fix: string } | null = loaded.ok ? null : { reason: loaded.reason, fix: loaded.fix };

/** The folder code-graph loaded from; null for the code-graph tmb is built with, or none. */
export const codeGraphFrom: string | null = loaded.ok ? loaded.modules.from : null;

export const {
  BASE_LAYER,
  CALL_EDGES,
  CONCEPT_KINDS,
  DEAD_CODE_CATEGORIES,
  DEFAULT_RESOLUTION_STRATEGY,
  EXTRACTOR_VERSION,
  FUNCTION_KINDS,
  GRAPH_SCHEMA_VERSION,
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
  countsOf,
  databaseDiagram,
  databaseOverview,
  diagramMermaid,
  dropLayer,
  featureLayer,
  find,
  getConcept,
  getDatabase,
  installTool,
  installsOff,
  laneOf,
  languageCounts,
  languageNamed,
  layerNotRead,
  layerNoteText,
  layerRow,
  listAreas,
  listConcepts,
  lookupSymbol,
  mainAreasOfPaths,
  missingTools,
  notReadLines,
  notReadNote,
  notReadSummary,
  parseAnchor,
  projectMap,
  recordMiss,
  removeArea,
  removeDatabase,
  scope,
  symbolAreaFilter,
  symbolCard,
  symbolsInFile,
  taskLayer,
  testFilesOf,
  toolLine,
  unplacedFiles,
  upsertArea,
  upsertConcept,
  upsertDatabase,
} = cg;

export const { GraphSession, TOOLS, TOOL_GROUP_KEY, TOOL_GROUPS } = mcp;

/** What the package needs to speak as tmb: its data folder, and the running program's name for the commands its messages name. */
const graphFiles = (): CodeGraph.GraphFiles => ({ dataDir: PROJECT_DIR_NAME, program: runningName() });

/** tmb's places: the PATH, and the running program's state folder (TMB_STATE_DIR when set). */
export function machinePlaces(env: NodeJS.ProcessEnv = process.env): CodeGraph.CopyPlaces {
  const program = runningName();
  return { ...cg.machinePlaces(env, program), stateDir: programStateDir(program, env) };
}

/**
 * With code-graph unavailable, the graph file's name: never a file (a NUL byte is in no file name), so
 * a caller that reads the graph only when its file is there reads none, as before the first index, and
 * tmb's own tools work; opening it throws the reason.
 */
const NO_GRAPH_FILE = "\0code-graph unavailable";

export const graphDbPath = (projectDir: string, repo: string | null = null): string =>
  codeGraphUnavailable === null ? cg.graphDbPath(projectDir, repo, PROJECT_DIR_NAME) : path.join(projectDir, PROJECT_DIR_NAME, NO_GRAPH_FILE);
export const openGraphDb = (projectDir: string, repo: string | null = null): Database => cg.openGraphDb(projectDir, repo, graphFiles());
export const openGraphDbReadOnly = (projectDir: string, repo: string | null = null): Database => cg.openGraphDbReadOnly(projectDir, repo, graphFiles());
export const newerGraphRefusal = (file: string, version: number): string => cg.newerGraphRefusal(file, version, runningName());
export async function buildLayer(db: Database, repoDir: string, commit: string, layer: string, options: CodeGraph.BuildOptions = {}): Promise<CodeGraph.BuildStats> {
  // The built-in code-graph of a compiled tmb has no platform package folder to find its TypeScript script
  // in. Extracted here, at a build, so loading code-graph (--version, update) writes no state; code-graph
  // reads the variable at each build.
  if (codeGraphFrom === null) await provideTypescriptScript();
  return cg.buildLayer(db, repoDir, commit, layer, { ...options, places: options.places ?? machinePlaces() });
}
export const stillBuiltWith = (repoDir: string, recorded: string | null, places: CodeGraph.CopyPlaces = machinePlaces()): boolean => cg.stillBuiltWith(repoDir, recorded, places);
export const toolRows = (languages: readonly string[], places: CodeGraph.CopyPlaces = machinePlaces()): CodeGraph.ToolRow[] => cg.toolRows(languages, places);
