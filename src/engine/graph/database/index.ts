// The door to the code graph's database: its SQLite schema and layers, opening it, and the link
// ways it stores. Files outside database/ import it only through this file.
export { BASE_LAYER, dropLayer, ensureTestsArea, featureLayer, graphDbPath, type LayerRow, layerRow, openGraphDb, TESTS_AREA, taskLayer } from "./db.ts";
export { BUILT_IN, DEFAULT_LINK_WAY, LANGUAGE_TOOL, LINK_WAYS, type LinkWay } from "./ways.ts";
