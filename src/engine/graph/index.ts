// The door to the code graph. Other engine folders import this folder only through this file.
export { type Area, areaFilter, listAreas, removeArea, TESTS_AREA, UnknownAreaError, unplacedFiles, upsertArea } from "./areas.ts";
export { type Concept, CONCEPT_KINDS, type ConceptKind, getConcept, listConcepts, parseAnchor, upsertConcept } from "./concepts.ts";
export { BASE_LAYER, graphDbPath, layerRow, openGraphDb } from "./db.ts";
export { type Freshness, type GraphView, openView, type ViewTarget } from "./fresh.ts";
export { find, FIND_MAX, type Hit, lookupSymbol, type MapResult, type PathFilter, projectMap, recordMiss, scope, type ScopeResult, type SymbolCard } from "./lookups.ts";
export { notReadNote, type NotReadNote } from "./not-read.ts";
export { UNTRUSTED_NOTE } from "./summary.ts";
export { DEFAULT_LINK_WAY, LINK_WAYS, type LinkWay } from "./ways.ts";
