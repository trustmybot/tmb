// The area tools: write, remove and list the project's areas, the named parts files belong to.
import { type Area, listAreas, removeArea, TESTS_AREA, unplacedFiles, upsertArea } from "../../graph/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { type GraphAnswer, REPO, withView } from "./graph-view.ts";

// --- code_graph_area_set --------------------------------------------------------------------

export const graphAreaUpsertSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: `The area's name, such as login or billing; writing a name that exists replaces that area. "${TESTS_AREA}" is built in: its patterns add to and take from the test rule.`, pattern: NOT_BLANK },
    purpose: { type: "string", description: "What this part of the project does, in one line.", pattern: NOT_BLANK },
    include: {
      type: "array",
      description: "Path patterns of the files it holds: a folder (src/billing), or a glob where ** crosses folders and * stays in one (src/**/*.billing.ts). Each must match a file of the base branch.",
      items: { type: "string", pattern: NOT_BLANK },
    },
    exclude: { type: "array", description: "Path patterns of files to leave out of it.", items: { type: "string", pattern: NOT_BLANK } },
    parent: { type: "string", description: "The area it is part of; areas nest one level deep." },
    repo: REPO,
  },
  required: ["name", "purpose", "include"],
  additionalProperties: false,
};

export async function graphAreaUpsert(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<{ area: Area }>> {
  const { name, purpose, include, exclude = [], parent, repo } = validateInput<{ name: string; purpose: string; include: string[]; exclude?: string[]; parent?: string; repo?: string }>(
    "code_graph_area_set",
    graphAreaUpsertSchema,
    input,
  );
  return withView(store, actor, context, { repo }, (view) => {
    const result = upsertArea(view.db, actor, { name: name.trim(), purpose, include, exclude, parent }, view.freshness.commit);
    if ("reason" in result) throw new HandlerError("refused", result.reason);
    return result;
  }, true);
}

// --- code_graph_area_remove --------------------------------------------------------------------

export const graphAreaRemoveSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: `The area to remove, by name or id. "${TESTS_AREA}" is built in and stays.`, pattern: NOT_BLANK },
    repo: REPO,
  },
  required: ["name"],
  additionalProperties: false,
};

export async function graphAreaRemove(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<{ removed: string }>> {
  const { name, repo } = validateInput<{ name: string; repo?: string }>("code_graph_area_remove", graphAreaRemoveSchema, input);
  return withView(store, actor, context, { repo }, (view) => {
    const result = removeArea(view.db, name.trim());
    if ("reason" in result) throw new HandlerError(result.reason.startsWith("no area") ? "not_found" : "refused", result.reason);
    return result;
  }, true);
}

// --- code_graph_areas --------------------------------------------------------------------------

export const graphAreasSchema: InputSchema = {
  type: "object",
  properties: {
    unplaced: { type: "integer", description: "How many of the files in no area to list; 50 when left out, 0 for the count alone.", minimum: 0, maximum: 1000 },
    repo: REPO,
  },
  required: [],
  additionalProperties: false,
};

export async function graphAreas(
  store: Store,
  actor: Actor,
  input: unknown,
  context: OperationContext,
): Promise<GraphAnswer<{ areas: Area[]; unplaced: { count: number; files: string[] } }>> {
  const { unplaced = 50, repo } = validateInput<{ unplaced?: number; repo?: string }>("code_graph_areas", graphAreasSchema, input);
  return withView(store, actor, context, { repo }, (view) => ({ areas: listAreas(view.db), unplaced: unplacedFiles(view.db, view.layer, unplaced) }));
}
