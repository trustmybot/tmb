// What a repo's code graph marks outdated since its last index: the session start's project map tells it, and
// `tmb index` counts it.
import { type AreaFlags, areaFlags, BASE_LAYER, listConcepts, type openGraphDbReadOnly } from "../graph/index.ts";

export type GraphDatabase = ReturnType<typeof openGraphDbReadOnly>;

/** What the base layer's last index marked: the areas' flags and the broken concepts. */
export function knowledgeFlags(db: GraphDatabase): { areas: AreaFlags; brokenConcepts: string[] } {
  return {
    areas: areaFlags(db, BASE_LAYER),
    brokenConcepts: listConcepts(db)
      .filter((concept) => concept.status === "broken")
      .map((concept) => concept.name),
  };
}
