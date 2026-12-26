// What `tmb index` renews: the areas and concepts of a repo's code graph that its last index marked out of date,
// what a renewal changed of them, and the lines the command prints of it for another program. The session start's
// project map reads the same marks.
import { existsSync } from "node:fs";
import { type AreaFlags, areaFlags, BASE_LAYER, graphDbPath, layerRow, listAreas, listConcepts, openGraphDbReadOnly } from "../graph/index.ts";

/** Names of areas and of concepts, apart, as the graph holds them. */
export type KnowledgeNames = { readonly areas: readonly string[]; readonly concepts: readonly string[] };
/** The entries a repo's graph holds now, and those of them that are out of date: a broken area or concept, or an area for review. */
export type KnowledgeNow = { readonly held: KnowledgeNames; readonly outOfDate: KnowledgeNames };
/** What became of the entries a renewal was given. */
export type Renewal = { readonly renewed: number; readonly removed: number; readonly left: KnowledgeNames };

/** The steps of `tmb index`: building the graph, then one agent writing the entries that are out of date. */
export type IndexStep = "building" | "writing";

/** How a `tmb index` ended: the last line of `--json`. */
export type IndexOutcome = {
  readonly event: "outcome";
  /** `done` only when the agent ended well or there was nothing to renew; `stopped` after SIGINT or SIGTERM. */
  readonly state: "done" | "failed" | "stopped";
  /** Whether the graph was read and held nothing out of date, so no agent was started. */
  readonly nothingOutOfDate: boolean;
  /** How many of the entries given to the agent are no longer out of date, are gone, and are still out of date. */
  readonly renewed: number;
  readonly removed: number;
  readonly left: number;
  /** The names `left` counts. */
  readonly leftNames: KnowledgeNames;
  /** The step that failed; null unless `state` is `failed`, and for a call refused before its first step. */
  readonly failedStep: IndexStep | null;
  /** Why it failed, in one line; null unless `state` is `failed`. */
  readonly reason: string | null;
};

/** One line of `tmb index --json`, in the order they come; the outcome is always the last. */
export type IndexLine =
  | { readonly event: "step"; readonly step: "building" }
  /** The areas and concepts out of date, counted. */
  | { readonly event: "step"; readonly step: "writing"; readonly areas: number; readonly concepts: number }
  /** The agent's run in the record, once its session claimed it. */
  | { readonly event: "run"; readonly runId: string }
  | IndexOutcome;

type GraphDatabase = ReturnType<typeof openGraphDbReadOnly>;

/** What the base layer's last index marked: the areas' flags and the broken concepts. */
export function knowledgeFlags(db: GraphDatabase): { areas: AreaFlags; brokenConcepts: string[] } {
  return {
    areas: areaFlags(db, BASE_LAYER),
    brokenConcepts: listConcepts(db)
      .filter((concept) => concept.status === "broken")
      .map((concept) => concept.name),
  };
}

/** The entries of the graph of `repo`, null in a project of one repo, as it stands; null when it has no base layer yet. */
export function readKnowledge(projectDir: string, repo: string | null): KnowledgeNow | null {
  if (!existsSync(graphDbPath(projectDir, repo))) return null;
  const db = openGraphDbReadOnly(projectDir, repo);
  try {
    if (layerRow(db, BASE_LAYER) === null) return null;
    const { areas, brokenConcepts } = knowledgeFlags(db);
    return {
      held: { areas: listAreas(db).map(({ name }) => name), concepts: listConcepts(db).map(({ name }) => name) },
      outOfDate: { areas: [...areas.broken, ...areas.review], concepts: brokenConcepts },
    };
  } finally {
    db.close();
  }
}

/** What became of the entries `named`, by the graph as it is `now`; one out of date since that was not named is not counted. */
export function renewalOf(named: KnowledgeNames, now: KnowledgeNow): Renewal {
  const kinds = ["areas", "concepts"] as const;
  const stillHeld = (kind: (typeof kinds)[number]) => named[kind].filter((name) => now.held[kind].includes(name));
  const left = (kind: (typeof kinds)[number]) => stillHeld(kind).filter((name) => now.outOfDate[kind].includes(name));
  const count = (of: (kind: (typeof kinds)[number]) => readonly string[]) => kinds.reduce((sum, kind) => sum + of(kind).length, 0);
  return {
    renewed: count(stillHeld) - count(left),
    removed: count((kind) => named[kind]) - count(stillHeld),
    left: { areas: left("areas"), concepts: left("concepts") },
  };
}
