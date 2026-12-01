// The concept tools: record a flow or a rule anchored to the code, and list or read them.
import { CONCEPT_KINDS, type Concept, type ConceptKind, getConcept, listConcepts, parseAnchor, upsertConcept } from "../../graph/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { type GraphAnswer, REPO, withView } from "./graph-view.ts";

// --- code_graph_concept_set -----------------------------------------------------------------

export const graphConceptUpsertSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "Its name; an existing one is replaced.", pattern: NOT_BLANK },
    kind: { type: "string", description: "flow: how something moves through the code; rule: what it must always hold.", enum: CONCEPT_KINDS },
    body: { type: "string", description: "The flow or rule in a few sentences.", pattern: NOT_BLANK },
    anchors: {
      type: "array",
      description: "The files (path) and symbols (path#QualifiedName) that carry it out, in order.",
      items: { type: "string", pattern: NOT_BLANK },
      minItems: 1,
    },
    design_page: {
      type: "string",
      description: "The doc it carries out: its path from the repo's top, with an optional #heading as GitHub links to it, such as docs/design/checkout.md#order-of-steps. Must be on the base branch.",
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
    const result = upsertConcept(view.db, actor, { name, kind, body, anchors: anchors.map(parseAnchor), designPage: design_page }, { repoDir, commit: view.freshness.commit });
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

// --- code_graph_concepts -----------------------------------------------------------------------

export const graphConceptsSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "One concept by its name or id." },
    query: { type: "string", description: "Only concepts holding each of these words in name or body." },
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
