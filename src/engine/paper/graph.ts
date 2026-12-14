// The argument graph, built by code from the claim registry and the claim tags alone: claims,
// arguments, evidence, context and defeaters as nodes; evidence and arguments support claims, a
// sub-claim supports its parent, context applies to a claim, a defeater attacks one. A claim a
// structural defect concerns is left out and listed untested. Every list is sorted, so the same
// input serializes to the same bytes.
import { untestedClaims } from "./checks.ts";
import type { DocumentGraph } from "./document.ts";
import { compareText, type Defect, type FindingType } from "./findings.ts";
import { type ClaimRegistry, type RegistryEntry, referencedIds } from "./registry.ts";

export const NODE_KINDS = ["claim", "argument", "evidence", "context", "defeater"] as const;
export type NodeKind = (typeof NODE_KINDS)[number];
export const EDGE_KINDS = ["supports", "applies_to", "attacks"] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

/** A node and its registry entry as written; a claim node also carries the sentences that tag it. */
export type GraphNode = { id: string; kind: NodeKind; entry: RegistryEntry; sentences?: { line: number; text: string }[] };
export type GraphEdge = { from: string; to: string; kind: EdgeKind };
/** A claim left out of the graph, with the types of the structural defects that concern it. */
export type UntestedClaim = { id: string; reasons: FindingType[] };
export type ArgumentGraph = { nodes: GraphNode[]; edges: GraphEdge[]; untested: UntestedClaim[] };

const NODE_KIND_OF: Record<Exclude<keyof ClaimRegistry, "claims" | "norms" | "terms" | "version">, NodeKind> = { arguments: "argument", evidence: "evidence", context: "context", defeaters: "defeater" };

/** Builds the argument graph from the registry, the document's claim tags and the structural defects. */
export function buildArgumentGraph(document: DocumentGraph, registry: ClaimRegistry, defects: readonly Defect[]): ArgumentGraph {
  const untested = untestedClaims(defects);
  const leftOut = new Set(untested.map((claim) => claim.id));
  const nodes: GraphNode[] = [];
  for (const claim of registry.claims) {
    if (leftOut.has(claim.id)) continue;
    const sentences = document.sentences
      .filter((sentence) => sentence.claims.includes(claim.id))
      .map((sentence) => ({ line: sentence.line, text: sentence.text }))
      .sort((a, b) => a.line - b.line || compareText(a.text, b.text));
    nodes.push({ id: claim.id, kind: "claim", entry: claim, sentences });
  }
  for (const [list, kind] of Object.entries(NODE_KIND_OF) as [keyof typeof NODE_KIND_OF, NodeKind][]) {
    for (const entry of registry[list]) nodes.push({ id: entry.id, kind, entry });
  }
  const present = new Set(nodes.map((node) => node.id));
  const edges: GraphEdge[] = [];
  const link = (from: string, to: string, kind: EdgeKind) => {
    if (present.has(from) && present.has(to)) edges.push({ from, to, kind });
  };
  for (const claim of registry.claims) {
    if (leftOut.has(claim.id)) continue;
    for (const evidence of referencedIds(claim, "evidence")) link(evidence, claim.id, "supports");
    for (const argument of referencedIds(claim, "argument")) link(argument, claim.id, "supports");
    for (const parent of referencedIds(claim, "parents")) link(claim.id, parent, "supports");
    for (const context of referencedIds(claim, "context")) link(context, claim.id, "applies_to");
    for (const defeater of referencedIds(claim, "defeaters")) link(defeater, claim.id, "attacks");
  }
  const kindOrder = (kind: NodeKind) => NODE_KINDS.indexOf(kind);
  nodes.sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind) || compareText(a.id, b.id));
  edges.sort((a, b) => compareText(a.from, b.from) || compareText(a.to, b.to) || EDGE_KINDS.indexOf(a.kind) - EDGE_KINDS.indexOf(b.kind));
  return { nodes, edges: edges.filter((edge, index) => index === 0 || JSON.stringify(edge) !== JSON.stringify(edges[index - 1])), untested };
}

/** `value` with every object's keys in code-point order, so it serializes to the same bytes. */
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort(compareText)) sorted[key] = canonical((value as Record<string, unknown>)[key]);
  return sorted;
}

/** The graph as JSON with its keys sorted, so the same input gives byte-identical output. */
export function serializeArgumentGraph(graph: ArgumentGraph): string {
  return `${JSON.stringify(canonical(graph), null, 2)}\n`;
}
