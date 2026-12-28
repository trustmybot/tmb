// Which files that commits added need a look for a concept, for `tmb index --commits`: code files that no concept
// covers and that may do something of their own. They are judged by what the graph holds of them, never by name.
import { areaFilter, BASE_LAYER, conceptPage, NODE_LABELS, symbolAreaFilter, TESTS_AREA } from "../graph/index.ts";
import type { GraphDatabase } from "./knowledge-renewal.ts";

/** A TypeScript declaration file: the graph shows its functions like any other, but they have no body. */
const DECLARATION_FILE = /\.d\.[cm]?ts$/;

/** The files of `added`, by their paths at the graph's commit, that are code no concept covers, sorted. */
export function newFilesWithoutConcept(db: GraphDatabase, added: readonly string[]): string[] {
  const isOutsideTests = symbolAreaFilter(db, BASE_LAYER, { skip: [TESTS_AREA] })!;
  const mayAct = actingFileReader(db);
  // No symbol has the empty name, so a product file stays one when the tests area holds a function of it by name.
  const candidates = added.filter((path) => !DECLARATION_FILE.test(path) && isOutsideTests({ path, qualifiedName: "" }) && mayAct(path));
  if (candidates.length === 0) return [];
  const uncovered = filesWithoutConcept(db);
  return candidates.filter((path) => uncovered.has(path)).sort();
}

/** Whether a file is in the area `named` or one nested in it, or in none of `written`. */
export function fileScope(db: GraphDatabase, named: string, written: readonly string[]): (path: string) => boolean {
  const isInside = areaFilter(db, BASE_LAYER, { area: named })!;
  // Null with no area to skip, when everything is in none.
  const isInNone = areaFilter(db, BASE_LAYER, { skip: [...written] }) ?? (() => true);
  return (path) => isInside(path) || isInNone(path);
}

function filesWithoutConcept(db: GraphDatabase): Set<string> {
  const files = new Set<string>();
  for (let offset: number | undefined = 0; offset !== undefined; ) {
    const page: { files: string[]; nextOffset?: number } = conceptPage(db, BASE_LAYER, { gaps: "files", offset });
    for (const file of page.files) files.add(file);
    offset = page.nextOffset;
  }
  return files;
}

/**
 * Tells whether a file is code that does something, or code the graph sees nothing in, which it cannot tell. The rest
 * holds only re-exports, types and constants. Only for TypeScript does the graph tell a class from an interface, whose
 * methods have no body.
 */
function actingFileReader(db: GraphDatabase): (path: string) => boolean {
  const query = db.query(`
    SELECT 1 FROM files f
    WHERE f.layer = $layer AND f.path = $path AND f.language_type = 'programming' AND (
      EXISTS (
        SELECT 1 FROM symbols s LEFT JOIN symbols parent ON parent.id = s.parent_id
        WHERE s.layer = f.layer AND s.path = f.path AND (
          s.kind = '${NODE_LABELS.function}'
          OR s.kind = '${NODE_LABELS.method}' AND NOT coalesce(f.lang IN ('typescript', 'tsx') AND parent.kind = '${NODE_LABELS.type}' AND parent.makes_objects = 0, 0)
        )
      )
      OR EXISTS (
        SELECT 1 FROM symbols s JOIN edges e ON e.src_id = s.id
        WHERE s.layer = f.layer AND s.path = f.path AND s.kind = '${NODE_LABELS.file}' AND e.kind IN ('calls', 'instantiates', 'runs', 'sources')
      )
      OR NOT EXISTS (
        SELECT 1 FROM symbols s
        WHERE s.layer = f.layer AND s.path = f.path AND (s.kind <> '${NODE_LABELS.file}' OR EXISTS (SELECT 1 FROM edges e WHERE e.src_id = s.id))
      )
    )`);
  return (path) => query.get({ $layer: BASE_LAYER, $path: path }) !== null;
}
