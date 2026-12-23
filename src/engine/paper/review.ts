// The structural layer in one call: the paper's Markdown or parsed LaTeX and its registry's parsed JSON in, the
// document graph, the argument graph and every structural finding out. Only a source that gives no
// document graph stops it; every other defect is reported and leaves the claims it concerns untested.
import { structuralDefects } from "./checks.ts";
import { type DocumentGraph, type ParseFailure, type ParseResult, parseDocument } from "./document.ts";
import { type Finding, findingOf } from "./findings.ts";
import { type ArgumentGraph, buildArgumentGraph } from "./graph.ts";
import { type ClaimRegistry, validateRegistry } from "./registry.ts";

/** The structural layer's result; `registry` holds the registry's well-formed entries. */
export type StructuralReview = { ok: true; document: DocumentGraph; registry: ClaimRegistry; graph: ArgumentGraph; findings: Finding[] } | { ok: false; error: ParseFailure };

/** `paper` is the Markdown source, or a paper already parsed, as a LaTeX paper is by parseLatex. */
export function reviewStructure(paper: string | ParseResult, registryJson: unknown): StructuralReview {
  const parsed = typeof paper === "string" ? parseDocument(paper) : paper;
  if (!parsed.ok) return parsed;
  const validation = validateRegistry(registryJson);
  const defects = structuralDefects(parsed.document, validation);
  const graph = buildArgumentGraph(parsed.document, validation.registry, defects);
  return { ok: true, document: parsed.document, registry: validation.registry, graph, findings: defects.map(findingOf) };
}
