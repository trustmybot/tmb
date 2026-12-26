// The areas and concepts of a repo's graph as they stand, for a test that reads what a command left of them.
import { BASE_LAYER, layerRow, listAreas, listConcepts } from "../../src/engine/graph/index.ts";
import type { TestRecord } from "./record.ts";

/** The commit the graph was built at, and each area and concept with its state. */
export function knowledgeOf(record: TestRecord, repo?: string) {
  const db = record.openGraph(repo);
  try {
    const states = (entries: readonly { name: string; status: string }[]) => Object.fromEntries(entries.map(({ name, status }) => [name, status]));
    return { commit: layerRow(db, BASE_LAYER)?.commit_sha, areas: states(listAreas(db)), concepts: states(listConcepts(db)) };
  } finally {
    db.close();
  }
}
