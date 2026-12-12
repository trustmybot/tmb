// The misses agents report on the code graph's lookups. The lookups themselves are code-graph's
// tools, served through code-graph-passthrough.ts, which records the misses a lookup finds itself.
import { openGraphDb, recordMiss } from "../../graph/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { graphActor, REPO } from "./graph-view.ts";

// --- code_graph_feedback ---------------------------------------------------------------------------

export const GRAPH_LOOKUPS = ["code_graph_map", "code_graph_find", "code_graph_symbol", "code_graph_scope"] as const;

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
  const db = openGraphDb(context.projectDir, resolveRepo(store, context.projectDir, repo).name);
  try {
    recordMiss(db, graphActor(actor), lookup, query, detail);
  } finally {
    db.close();
  }
  return { recorded: true };
}
