// The area tools: write, remove and list the project's areas, the named parts that files, and
// functions and classes placed by name, belong to (CODE_GRAPH.md, "Areas").
import { type Area, listAreas, removeArea, TESTS_AREA, unplacedFiles, upsertArea } from "../../graph/index.ts";
import { holdsAskedAs, joinAskedAs } from "../../../topic-search.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { type GraphAnswer, graphActor, REPO, withView } from "./graph-view.ts";

// --- code_graph_area_set --------------------------------------------------------------------

export const graphAreaUpsertSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: `The area's name; an existing one is replaced. "${TESTS_AREA}"'s patterns add to and take from the test rule.`, pattern: NOT_BLANK },
    purpose: { type: "string", description: "What this part does, in one line.", pattern: NOT_BLANK },
    asked_as: { type: "string", description: "The everyday words, separated by commas, that someone who does not know the code would search it by; found, never shown in its purpose. Left out, an existing area keeps its words; empty removes them." },
    include: {
      type: "array",
      description: "Path patterns: a folder (src/billing) or glob; ** crosses folders, * stays in one. Needed unless placements are given.",
      items: { type: "string", pattern: NOT_BLANK },
    },
    placements: {
      type: "array",
      description: "Functions and classes it holds by name: the file's path and the qualified name, as code_graph_find prints them. A method follows its class unless placed itself.",
      items: {
        type: "object",
        properties: { path: { type: "string", pattern: NOT_BLANK }, name: { type: "string", pattern: NOT_BLANK } },
        required: ["path", "name"],
        additionalProperties: false,
      },
    },
    exclude: { type: "array", description: "Path patterns to leave out of it.", items: { type: "string", pattern: NOT_BLANK } },
    parent: { type: "string", description: "The area it is part of; areas nest one level deep." },
    repo: REPO,
  },
  required: ["name", "purpose"],
  additionalProperties: false,
};

/** The start of upsertArea's refusal of a placement that names no symbol; the tool adds how to find the name. */
const NO_SYMBOL_REFUSAL = "these placements name no symbol";

/** The purpose with the search words as code-graph stores them, or a refusal of words that could not be read apart again. */
function storedPurpose(purpose: string, askedAs: string): string {
  const joined = holdsAskedAs(askedAs) ? null : joinAskedAs(purpose, askedAs);
  if (joined === null) throw new HandlerError("invalid_input", 'asked_as is one list: words and phrases with commas between them, no sentence end before the last, and without "Also asked as:"');
  return joined;
}

export async function graphAreaUpsert(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<{ area: AreaAnswer }>> {
  const {
    name,
    purpose,
    asked_as: askedAs,
    include = [],
    exclude = [],
    placements = [],
    parent,
    repo,
  } = validateInput<{ name: string; purpose: string; asked_as?: string; include?: string[]; exclude?: string[]; placements?: { path: string; name: string }[]; parent?: string; repo?: string }>(
    "code_graph_area_set",
    graphAreaUpsertSchema,
    input,
  );
  if (holdsAskedAs(purpose)) throw new HandlerError("invalid_input", 'the purpose holds "Also asked as:"; give those words in asked_as, which keeps them out of the purpose');
  const given = askedAs === undefined ? undefined : storedPurpose(purpose, askedAs);
  const placed = placements.map((p) => ({ path: p.path.trim().replace(/^\.\//, ""), qualifiedName: p.name.trim() }));
  return withView(store, actor, context, { repo }, (view) => {
    const stored = given ?? storedPurpose(purpose, listAreas(view.db).find((area) => area.name === name.trim() || area.id === name.trim())?.askedAs ?? "");
    const result = upsertArea(view.db, graphActor(actor), { name: name.trim(), purpose: stored, include, exclude, parent, placements: placed }, view.freshness.commit);
    if ("reason" in result) {
      const next = result.reason.startsWith(NO_SYMBOL_REFUSAL) ? "; look each name up with code_graph_find and pass the path and qualified name it prints" : "";
      throw new HandlerError("refused", `${result.reason}${next}`);
    }
    return { area: areaAnswer(result.area) };
  }, true);
}

/**
 * An area as the area tools answer it: each placement as code_graph_area_set takes it, marked gone
 * when the last re-check did not find its symbol, and how many symbols it places by name.
 */
export type AreaAnswer = Omit<Area, "placements"> & { placements: { path: string; name: string; gone?: true }[]; placed: number };

function areaAnswer(area: Area): AreaAnswer {
  const placements = area.placements.map((p) => ({ path: p.path, name: p.qualifiedName, ...(p.present ? {} : { gone: true as const }) }));
  return { ...area, placements, placed: placements.length };
}

// --- code_graph_area_remove --------------------------------------------------------------------

export const graphAreaRemoveSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "The area's name or id.", pattern: NOT_BLANK },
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

// --- code_graph_area_list --------------------------------------------------------------------------

export const graphAreasSchema: InputSchema = {
  type: "object",
  properties: {
    unplaced: { type: "integer", description: "How many unplaced files to list; 0 for just the count.", minimum: 0, maximum: 1000 },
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
): Promise<GraphAnswer<{ areas: AreaAnswer[]; unplaced: { count: number; files: string[] } }>> {
  const { unplaced = 50, repo } = validateInput<{ unplaced?: number; repo?: string }>("code_graph_area_list", graphAreasSchema, input);
  return withView(store, actor, context, { repo }, (view) => ({ areas: listAreas(view.db).map(areaAnswer), unplaced: unplacedFiles(view.db, view.layer, unplaced) }));
}
