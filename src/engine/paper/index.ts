// The paper review (docs/architecture/PAPER_REVIEW.md): its structural, semantic and norm layers, pure
// functions over a paper's Markdown, its claim registry's parsed JSON and its data files' text; and the
// review at one commit, which reads them through git and gives the files the paper_scan and
// paper_evaluate tools write.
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
export { checkNorms, type Norm, type NormCheck, type NormEvaluation, type NormFinding, NORM_KINDS, NORM_PRECEDENCE, NORM_SOURCES, type NormKind, NORMS, type NormSource, type NormStructure, OUTCOME_WORDS, type OverriddenNormFinding, type SkippedNorm } from "./norms.ts";
export { type NumberMatch, WORD_OPERATORS } from "./prose.ts";
export { CLAIM_KINDS, type ClaimKind, type ClaimRegistry, type RegistryClaim, type RegistryEntry, type RegistryKind, REGISTRY_KINDS, type RegistryValidation, validateRegistry } from "./registry.ts";
export { EFFECT_SIZES, INTERVALS, SMALLEST_EXACT_P, TEST_STATISTICS } from "./reporting.ts";
export { reviewStructure, type StructuralReview } from "./review.ts";
export { type Deviation, type Hypothesis, NORM_SETTINGS, type NormSetting, type NormSettings } from "./settings.ts";
export { type ClaimEvaluation, evaluateClaims, type StructuralResult } from "./semantic.ts";
export { ARGUMENT_GRAPH_FILE, evaluatePaper, FINDINGS_FILE, type PaperEvaluateInput, type PaperReviewInput, type PaperReviewResult, REPORT_FILE, scanPaper, SUMMARY_FILE, VERDICTS_FILE, writePaperReview } from "./commit-review.ts";
export { claimChanges, type ClaimChanges, claimFingerprints } from "./fingerprint.ts";
export { renderReport, type ReportInput, STATUS_WORDS } from "./report.ts";
export { CLAIM_STATUSES, type ClaimReview, type ClaimStatus, type JudgmentItem, type Layer, type LayeredFinding, LAYERS, MECHANICAL_TYPES, type OverriddenFinding, type PaperEvaluateSummary, type PaperScanSummary, type SinceChanges } from "./review-model.ts";
