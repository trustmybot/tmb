// The concept tools: record a flow or a rule anchored to the code, and list or read them.
import { CONCEPT_KINDS, type Concept, type ConceptKind, type ConceptName, conceptPage, type ConceptPaging, getConcept, parseAnchor, UnknownAreaError, upsertConcept } from "../../graph/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type GraphView, resolveRepo } from "../../workspace/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { type GraphAnswer, graphActor, REPO, withView } from "./graph-view.ts";

// --- code_graph_concept_set -----------------------------------------------------------------

export const graphConceptUpsertSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "Its name; an existing one is replaced.", pattern: NOT_BLANK },
    kind: { type: "string", description: "flow: how something moves through the code; rule: what must always hold.", enum: CONCEPT_KINDS },
    body: { type: "string", description: "The flow or rule in a few sentences.", pattern: NOT_BLANK },
    anchors: {
      type: "array",
      description: "Files (path) and symbols (path#QualifiedName) carrying it out, in order.",
      items: { type: "string", pattern: NOT_BLANK },
      minItems: 1,
    },
    design_page: {
      type: "string",
      description: "The doc it carries out: path from the repo's top, optional #heading as GitHub links it, e.g. docs/design/a.md#steps. Must be on the base branch.",
      pattern: NOT_BLANK,
    },
    repo: REPO,
  },
  required: ["name", "kind", "body", "anchors"],
  additionalProperties: false,
};

export async function graphConceptUpsert(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<{ concept: Concept }>> {
  const { name, kind, body, anchors, design_page, repo } = validateInput<{ name: string; kind: ConceptKind; body: string; anchors: string[]; design_page?: string; repo?: string }>(
    "code_graph_concept_set",
    graphConceptUpsertSchema,
    input,
  );
  const repoDir = resolveRepo(store, context.projectDir, repo).dir;
  return withView(store, actor, context, { repo }, (view) => {
    const result = upsertConcept(view.db, graphActor(actor), { name, kind, body, anchors: anchors.map(parseAnchor), designPage: design_page }, { repoDir, commit: view.freshness.commit });
    if (result.concept === null) {
      const reasons = [
        ...(result.missing.length > 0 ? [`a concept is anchored only to code in the graph, and these are not in the base branch: ${result.missing.join(", ")}`] : []),
        ...(result.pageGone !== null ? [`its design page must be a doc on the base branch, and there is ${result.pageGone} at ${view.freshness.commit.slice(0, 12)}`] : []),
      ];
      throw new HandlerError("refused", reasons.join("; "));
    }
    return { concept: result.concept };
  }, true);
}

// --- code_graph_concept_list -----------------------------------------------------------------------

export const graphConceptsSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "One concept by its name or id." },
    query: { type: "string", description: "Only concepts with each word in name or body." },
    path: { type: "string", description: "Only concepts anchored in this file, or under this folder.", pattern: NOT_BLANK },
    area: { type: "string", description: "Only concepts anchored in this area and those nested in it.", pattern: NOT_BLANK },
    names_only: { type: "boolean", description: "Each concept as name, kind, status and anchorCount." },
    gaps: { type: "string", description: "In the path or area, or the whole repo: files no concept anchors.", enum: ["files"] },
    limit: { type: "integer", description: "Rows per page.", minimum: 1, maximum: 200 },
    offset: { type: "integer", description: "Rows to skip, to read the next page.", minimum: 0, maximum: 1_000_000 },
    repo: REPO,
  },
  required: [],
  additionalProperties: false,
};

type ConceptsInput = { name?: string; query?: string; path?: string; area?: string; names_only?: boolean; gaps?: "files"; limit?: number; offset?: number; repo?: string };

/** One concept by name; else a page of them, whole or by name alone, or of the files none is anchored in. */
export type ConceptList = { concepts: Concept[] } | (ConceptPaging & ({ concepts: Concept[] } | { concepts: ConceptName[] } | { files: string[] }));

export async function graphConcepts(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<ConceptList>> {
  const { name, repo, ...filters } = validateInput<ConceptsInput>("code_graph_concept_list", graphConceptsSchema, input);
  const given = Object.entries(filters).flatMap(([field, value]) => (value === undefined ? [] : [field]));
  if (name !== undefined && given.length > 0) {
    throw new HandlerError("invalid_input", `code_graph_concept_list reads one concept by name and takes no ${given.join(", ")} with it; leave out name to list concepts`);
  }
  return withView<ConceptList>(store, actor, context, { repo }, (view) => {
    if (name === undefined) return listPage(view, filters);
    const concept = getConcept(view.db, name);
    if (concept === null) throw new HandlerError("not_found", `no concept ${JSON.stringify(name)} in the code graph`);
    return { concepts: [concept] };
  });
}

function listPage(view: GraphView, { names_only, ...filters }: Omit<ConceptsInput, "name" | "repo">): ConceptList {
  const options = { ...filters, namesOnly: names_only };
  try {
    return conceptPage(view.db, view.layer, options);
  } catch (error) {
    if (error instanceof UnknownAreaError) throw new HandlerError("not_found", error.message);
    if (isBadArgument(error)) throw new HandlerError("invalid_input", error.message);
    throw error;
  }
}

/** Whether code-graph refused what it was asked, such as a path it does not hold, rather than failed to read. */
function isBadArgument(error: unknown): error is Error {
  return error instanceof Error && "code" in error && error.code === "InvalidArg";
}
