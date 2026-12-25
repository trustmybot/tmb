// The misses agents report on the code graph's lookups. The lookups themselves are code-graph's
// tools, served through code-graph-passthrough.ts, and tmb's own code_search (code-search.ts); each
// records the misses it finds itself.
import { recordMiss } from "../../graph/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { openUsableGraph, readFault, resolveRepo } from "../../workspace/index.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { graphActor, REPO } from "./graph-view.ts";
import { servedCodeGraphToolNames, WRITING_CODE_GRAPH_TOOLS } from "./code-graph-passthrough.ts";

// --- code_graph_feedback ---------------------------------------------------------------------------

/**
 * The lookups a miss may name: every code-graph read tool tmb serves through the passthrough, so a lookup
 * added there (code_graph_diff among them, which writes only a cache) is reportable with no second edit, and tmb's own code_search. The write tools (code_graph_*_set, *_remove) and
 * code_graph_feedback are not lookups.
 */
export const GRAPH_LOOKUPS: readonly string[] = [...new Set([...servedCodeGraphToolNames(), ...Object.keys(WRITING_CODE_GRAPH_TOOLS), "code_search"])].filter((name) => !/_(set|remove)$/.test(name) && name !== "code_graph_feedback");

export const graphMissSchema: InputSchema = {
  type: "object",
  properties: {
    lookup: { type: "string", description: "The lookup that failed.", enum: GRAPH_LOOKUPS },
    query: { type: "string", description: "What you asked it.", pattern: NOT_BLANK },
    detail: { type: "string", description: "What was wrong or missing, and where the answer was.", pattern: NOT_BLANK },
    repo: REPO,
  },
  required: ["lookup", "query", "detail"],
  additionalProperties: false,
};

export function graphMiss(store: Store, actor: Actor, input: unknown, context: OperationContext): { recorded: true } {
  const { lookup, query, detail, repo } = validateInput<{ lookup: string; query: string; detail: string; repo?: string }>("code_graph_feedback", graphMissSchema, input);
  const { name } = resolveRepo(store, context.projectDir, repo);
  const db = openUsableGraph(context.projectDir, name);
  try {
    recordMiss(db, graphActor(actor), lookup, query, detail);
  } catch (error) {
    throw readFault(context.projectDir, name, error) ?? error;
  } finally {
    db.close();
  }
  return { recorded: true };
}
