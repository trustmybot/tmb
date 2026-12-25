// The code graph's lookups as tests call them: through runTool, the dispatch the tool server's
// ToolSession.call and the record commands both run, to code-graph's tool with tmb's fields added.
import type { GraphAnswer, Hit, MapResult, ScopeResult, SymbolCard } from "../../../../src/engine/index.ts";
import type { Concept, ConceptName, ConceptPaging, NearName, NotReadNote } from "../../../../src/engine/graph/index.ts";
import { runTool, type OperationContext } from "../../../../src/engine/tools/handlers/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";

type Call<T> = (store: Store, actor: Actor, input: Record<string, unknown>, context: OperationContext) => Promise<GraphAnswer<T>>;

const call =
  <T>(name: string): Call<T> =>
  (store, actor, input, context) =>
    runTool(name, store, actor, input, context) as Promise<GraphAnswer<T>>;

export type IssuedCard = SymbolCard & { issues: { id: string; title: string; state: string }[] };

export const graphMap = call<MapResult>("code_graph_map");
export const graphFind = call<{ hits: Hit[]; nearest?: NearName[] } & NotReadNote>("code_graph_find");
export const graphSymbol = call<{ cards: IssuedCard[]; more: number; nearest?: NearName[] } & NotReadNote>("code_graph_symbol");
export const conceptList = call<{ concepts: Concept[] } & ConceptPaging>("code_graph_concept_list");
export const conceptNames = call<{ concepts: ConceptName[] } & ConceptPaging>("code_graph_concept_list");
export const conceptGaps = call<{ files: string[] } & ConceptPaging>("code_graph_concept_list");
export const graphScope = call<ScopeResult & NotReadNote>("code_graph_scope");
