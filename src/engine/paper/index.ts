// The paper review's structural and semantic layers (docs/architecture/PAPER_REVIEW.md, sections 1,
// 2, 3 and 5): pure functions over a paper's Markdown, its claim registry's parsed JSON and its data
// files' text, with no file or git reads.
export { structuralDefects } from "./checks.ts";
export { type CsvRead, type CsvTable, readCsv } from "./csv.ts";
export { type Caption, type ClaimTag, type Citation, type CrossReference, type DocumentGraph, type Figure, type PaperNumber, type ParseFailure, type ParseResult, parseDocument, type Reference, type Section, type Sentence, type SentenceKind, type Table } from "./document.ts";
export { type Aggregate, AGGREGATES, type DataFiles, type EvidenceQuery, type EvidenceValue, resolveEvidence, type ResolvedEvidence, type UnresolvedEvidence } from "./evidence.ts";
export { type Defect, type Finding, FINDING_TYPES, type FindingType } from "./findings.ts";
export { type ArgumentGraph, buildArgumentGraph, EDGE_KINDS, type EdgeKind, type GraphEdge, type GraphNode, NODE_KINDS, type NodeKind, serializeArgumentGraph, type UntestedClaim } from "./graph.ts";
export { type CrossReferenceKind, type NumberFormat } from "./inline.ts";
export { claimMarkers, COMPARATIVES, NUMBER_MARKER, QUANTIFIERS, RECOMMENDATION_VERBS, STATISTICAL_WORDS } from "./markers.ts";
export { evaluatePredicate, OPERATOR_NAMES, type Operator, OPERATORS, type Predicate, readPredicate } from "./predicate.ts";
export { type ChainLink, type ClaimVerdict, type DefeaterStatus, propagateVerdicts, type PropagatedVerdict, type Verdict, VERDICTS } from "./propagation.ts";
export { type NumberMatch, WORD_OPERATORS } from "./prose.ts";
export { CLAIM_KINDS, type ClaimKind, type ClaimRegistry, type RegistryClaim, type RegistryEntry, type RegistryKind, REGISTRY_KINDS, type RegistryValidation, validateRegistry } from "./registry.ts";
export { reviewStructure, type StructuralReview } from "./review.ts";
export { type ClaimEvaluation, evaluateClaims, type StructuralResult } from "./semantic.ts";
