// The door to the code graph. Other engine folders import this folder only through this file.
export { type Area, type AreaFlags, areaFilter, areaFlags, areasOf, listAreas, removeArea, TESTS_AREA, UnknownAreaError, unplacedFiles, upsertArea } from "./areas.ts";
export { EXTRACTOR_VERSION, FUNCTION_KINDS, MINIFIED } from "./build.ts";
export { type Concept, CONCEPT_KINDS, type ConceptKind, getConcept, listConcepts, parseAnchor, upsertConcept } from "./concepts.ts";
export { BASE_LAYER, graphDbPath, layerRow, openGraphDb } from "./db.ts";
export { baseCommit } from "./git-source.ts";
export { SYMBOL_KINDS } from "./languages/contract.ts";
export { languageNamed } from "./languages/registry.ts";
export { type CalleeRow, type CallCounts, countsOf, find, FIND_MAX, type Hit, lookupSymbol, type MapResult, type NearName, nearestNames, type PathFilter, projectMap, recordMiss, type RefRow, scope, type ScopeResult, type SymbolCard, symbolCard } from "./lookups.ts";
export { notReadLines, notReadNote, type NotReadNote, notReadSummary } from "./not-read.ts";
export type { CallState } from "./resolve.ts";
export { UNTRUSTED_NOTE } from "./summary.ts";
export { installsOff, machinePlaces } from "./tool-copy.ts";
export { type InstallOptions, installTool, missingTools } from "./tool-install.ts";
export { baseLanguages, toolLine, type ToolRow, toolRows } from "./tool-report.ts";
export { DEFAULT_LINK_WAY, LINK_WAYS, type LinkWay } from "./ways.ts";
