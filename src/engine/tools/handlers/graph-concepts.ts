// The concept tools: record a flow or a rule anchored to the code, and list or read them.
import { CONCEPT_KINDS, type Concept, type ConceptKind, getConcept, listConcepts, parseAnchor, upsertConcept } from "../../graph/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { type GraphAnswer, REPO, withView } from "./graph-view.ts";

// --- code_graph_concept_set -----------------------------------------------------------------

export const graphConceptUpsertSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "The concept's name; writing a name that exists replaces that concept.", pattern: NOT_BLANK },
    kind: { type: "string", description: "flow: how something moves through the code. rule: something the code must always hold.", enum: CONCEPT_KINDS },
    body: { type: "string", description: "The flow or rule in a few sentences, naming the design page it carries out, if any.", pattern: NOT_BLANK },
    anchors: {
      type: "array",
      description: "The files (path) and symbols (path#QualifiedName) that carry it out, in order. Each must be in the graph of the base branch.",
      items: { type: "string", pattern: NOT_BLANK },
      minItems: 1,
    },
    repo: REPO,
  },
  required: ["name", "kind", "body", "anchors"],
  additionalProperties: false,
};

export async function graphConceptUpsert(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<{ concept: Concept }>> {
  const { name, kind, body, anchors, repo } = validateInput<{ name: string; kind: ConceptKind; body: string; anchors: string[]; repo?: string }>(
    "code_graph_concept_set",
    graphConceptUpsertSchema,
    input,
  );
  return withView(store, actor, context, { repo }, (view) => {
    const result = upsertConcept(view.db, actor, { name, kind, body, anchors: anchors.map(parseAnchor) }, view.freshness.commit);
    if (result.concept === null) {
      throw new HandlerError("refused", `a concept is anchored only to code in the graph, and these are not in the base branch: ${result.missing.join(", ")}`);
    }
    return { concept: result.concept };
  }, true);
}

// --- code_graph_concepts -----------------------------------------------------------------------

export const graphConceptsSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "One concept by its name or id." },
    query: { type: "string", description: "Only concepts whose name or body holds each of these words." },
    repo: REPO,
  },
  required: [],
  additionalProperties: false,
};

export async function graphConcepts(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<{ concepts: Concept[] }>> {
  const { name, query, repo } = validateInput<{ name?: string; query?: string; repo?: string }>("code_graph_concepts", graphConceptsSchema, input);
  return withView(store, actor, context, { repo }, (view) => {
    if (name === undefined) return { concepts: listConcepts(view.db, query) };
    const concept = getConcept(view.db, name);
    if (concept === null) throw new HandlerError("not_found", `no concept ${JSON.stringify(name)} in the code graph`);
    return { concepts: [concept] };
  });
}
