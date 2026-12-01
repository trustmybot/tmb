// The code graph's lookups: the project map, where X lives, what depends on X, the scope of
// a task, and the misses agents report. Each read first brings the graph forward to the base
// branch; with a task_id it reads that task's commit, and with a feature that feature branch's tip.
import { openGraphDb } from "../../graph/index.ts";
import { FIND_MAX, find, type Hit, lookupSymbol, type MapResult, type NearName, nearestNames, projectMap, recordMiss, scope, type ScopeResult, type SymbolCard } from "../../graph/index.ts";
import { type NotReadNote, notReadNote } from "../../graph/index.ts";
import { TESTS_AREA } from "../../graph/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { AREA, FEATURE, filterFor, type GraphAnswer, REPO, SKIP_AREAS, TASK_ID, withView } from "./graph-view.ts";

// --- code_graph_map ----------------------------------------------------------------------------

export const graphMapSchema: InputSchema = {
  type: "object",
  properties: {
    path: { type: "string", description: "The directory to start from, relative to the project; the whole project when left out." },
    depth: { type: "integer", description: "How many directory levels to show, the start included; 2 when left out.", minimum: 1, maximum: 20 },
    task_id: TASK_ID,
    feature: FEATURE,
    repo: REPO,
  },
  required: [],
  additionalProperties: false,
};

export async function graphMap(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<MapResult>> {
  const { path, depth, task_id, feature, repo } = validateInput<{ path?: string; depth?: number; task_id?: string; feature?: string; repo?: string }>("code_graph_map", graphMapSchema, input);
  return withView(store, actor, context, { taskId: task_id, feature, repo }, (view) => projectMap(view.db, view.layer, { path, depth }));
}

// --- code_graph_find ---------------------------------------------------------------------------

export const graphFindSchema: InputSchema = {
  type: "object",
  properties: {
    query: { type: "string", description: "A symbol's name, a path, or words that describe what you look for.", pattern: NOT_BLANK },
    k: { type: "integer", description: `How many hits to return; 10 when left out.`, minimum: 1, maximum: FIND_MAX },
    area: AREA,
    skip_areas: SKIP_AREAS,
    task_id: TASK_ID,
    feature: FEATURE,
    repo: REPO,
  },
  required: ["query"],
  additionalProperties: false,
};

export async function graphFind(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<{ hits: Hit[]; nearest?: NearName[] } & NotReadNote>> {
  const { query, k, area, skip_areas, task_id, feature, repo } = validateInput<{
    query: string;
    k?: number;
    area?: string;
    skip_areas?: string[];
    task_id?: string;
    feature?: string;
    repo?: string;
  }>("code_graph_find", graphFindSchema, input);
  return withView(store, actor, context, { taskId: task_id, feature, repo }, (view, miss) => {
    const filter = filterFor(view, area, skip_areas);
    const hits = find(view.db, view.layer, query, k, filter);
    if (hits.length === 0) {
      miss("code_graph_find", query);
      const nearest = nearestNames(view.db, view.layer, query, filter);
      return { hits, ...(nearest.length === 0 ? {} : { nearest }), ...notReadNote(view.db, view.layer) };
    }
    return { hits };
  });
}

// --- code_graph_symbol -------------------------------------------------------------------------

export const graphSymbolSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "A symbol's name or qualified name (Class.method), or a file's path for what depends on the file.", pattern: NOT_BLANK },
    path: { type: "string", description: "Only the symbol defined in this file, when several share the name." },
    task_id: TASK_ID,
    feature: FEATURE,
    repo: REPO,
  },
  required: ["name"],
  additionalProperties: false,
};

export async function graphSymbol(
  store: Store,
  actor: Actor,
  input: unknown,
  context: OperationContext,
): Promise<GraphAnswer<{ cards: SymbolCard[]; more: number; nearest?: NearName[] } & NotReadNote>> {
  const { name, path, task_id, feature, repo } = validateInput<{ name: string; path?: string; task_id?: string; feature?: string; repo?: string }>("code_graph_symbol", graphSymbolSchema, input);
  return withView(store, actor, context, { taskId: task_id, feature, repo }, (view, miss) => {
    const result = lookupSymbol(view.db, view.layer, name, path);
    if (result.cards.length === 0) {
      miss("code_graph_symbol", path === undefined ? name : `${path}#${name}`);
      return { ...result, ...notReadNote(view.db, view.layer, path ?? name) };
    }
    return result;
  });
}

// --- code_graph_scope --------------------------------------------------------------------------

export const graphScopeSchema: InputSchema = {
  type: "object",
  properties: {
    objective: { type: "string", description: "What the task should achieve, in a few words; seeds the search. May be empty when anchors are given." },
    anchors: {
      type: "array",
      description: "Symbols (name, Class.method or path#name) or file paths the task is about. Each adds its callers, importers and tests.",
      items: { type: "string", pattern: NOT_BLANK },
    },
    k: { type: "integer", description: "How many search hits to seed from; 8 when left out.", minimum: 1, maximum: FIND_MAX },
    area: { ...AREA, description: "Keep the scope to this area and the areas nested in it; anchors you name stay in scope wherever they are." },
    skip_areas: { ...SKIP_AREAS, description: `Leave the files in these areas out of the scope, such as ["${TESTS_AREA}"]; anchors you name stay.` },
    task_id: TASK_ID,
    feature: FEATURE,
    repo: REPO,
  },
  required: [],
  additionalProperties: false,
};

export async function graphScope(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<ScopeResult & NotReadNote>> {
  const {
    objective = "",
    anchors = [],
    k,
    area,
    skip_areas,
    task_id,
    feature,
    repo,
  } = validateInput<{ objective?: string; anchors?: string[]; k?: number; area?: string; skip_areas?: string[]; task_id?: string; feature?: string; repo?: string }>(
    "code_graph_scope",
    graphScopeSchema,
    input,
  );
  if (objective.trim() === "" && anchors.length === 0) throw new HandlerError("invalid_input", "code_graph_scope needs an objective or at least one anchor");
  return withView(store, actor, context, { taskId: task_id, feature, repo, defaultToFeature: true }, (view, miss) => {
    const result = scope(view.db, view.layer, { objective, anchors, k, filter: filterFor(view, area, skip_areas) });
    for (const anchor of result.unresolvedAnchors) miss("code_graph_scope", anchor, "anchor not found");
    if (result.files.length === 0 && result.tests.length === 0) {
      miss("code_graph_scope", objective, "nothing in scope");
      return { ...result, ...notReadNote(view.db, view.layer) };
    }
    return result;
  });
}

// --- code_graph_miss ---------------------------------------------------------------------------

export const GRAPH_LOOKUPS = ["code_graph_map", "code_graph_find", "code_graph_symbol", "code_graph_scope"] as const;

export const graphMissSchema: InputSchema = {
  type: "object",
  properties: {
    lookup: { type: "string", description: "The lookup that answered wrong or missed.", enum: GRAPH_LOOKUPS },
    query: { type: "string", description: "What you asked it.", pattern: NOT_BLANK },
    detail: { type: "string", description: "What was wrong or missing, and where the answer really was.", pattern: NOT_BLANK },
    repo: REPO,
  },
  required: ["lookup", "query", "detail"],
  additionalProperties: false,
};

export function graphMiss(store: Store, actor: Actor, input: unknown, context: OperationContext): { recorded: true } {
  const { lookup, query, detail, repo } = validateInput<{ lookup: string; query: string; detail: string; repo?: string }>("code_graph_miss", graphMissSchema, input);
  const db = openGraphDb(context.projectDir, resolveRepo(store, context.projectDir, repo).name);
  try {
    recordMiss(db, actor, lookup, query, detail);
  } finally {
    db.close();
  }
  return { recorded: true };
}
