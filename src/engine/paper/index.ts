// The paper review's structural layer (docs/architecture/PAPER_REVIEW.md, sections 2 and 3): pure
// functions over a paper's Markdown and its claim registry's parsed JSON, with no file or git reads.
export { structuralDefects } from "./checks.ts";
export { type Caption, type ClaimTag, type Citation, type CrossReference, type DocumentGraph, type Figure, type PaperNumber, type ParseFailure, type ParseResult, parseDocument, type Reference, type Section, type Sentence, type SentenceKind, type Table } from "./document.ts";
export { type Defect, type Finding, FINDING_TYPES, type FindingType } from "./findings.ts";
export { type ArgumentGraph, buildArgumentGraph, EDGE_KINDS, type EdgeKind, type GraphEdge, type GraphNode, NODE_KINDS, type NodeKind, serializeArgumentGraph, type UntestedClaim } from "./graph.ts";
export { type CrossReferenceKind, type NumberFormat } from "./inline.ts";
export { claimMarkers, COMPARATIVES, NUMBER_MARKER, QUANTIFIERS, RECOMMENDATION_VERBS, STATISTICAL_WORDS } from "./markers.ts";
export { CLAIM_KINDS, type ClaimKind, type ClaimRegistry, type RegistryClaim, type RegistryEntry, type RegistryKind, REGISTRY_KINDS, type RegistryValidation, validateRegistry } from "./registry.ts";
export { reviewStructure, type StructuralReview } from "./review.ts";
