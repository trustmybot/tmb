// The paper review's structural, semantic and norm layers and its report (docs/architecture/PAPER_REVIEW.md):
// pure functions over a paper's Markdown or LaTeX, its claim registry's parsed JSON and its data files' text,
// with no file or git reads. The paper_scan, paper_evaluate and paper_compare tools in tools/handlers/paper-review.ts
// read those at one commit and write what these return.
export { analysisViolations, claimsLabelledWithoutAnalysis, type PlannedAnalysis, type PlanRead, readPlan } from "./analyses.ts";
export { paperReleases, type ReleaseFacts } from "./artifacts.ts";
export { structuralDefects } from "./checks.ts";
export { COMPARISON_FILE, VERDICTS_FILE, comparePaperReviews, comparisonCounts, renderComparison } from "./compare.ts";
export { checkComparisons, comparedOperands, type ComparisonCheck, type ComparisonDefect, COMPARISON_OPERATORS, type ComparisonReview, type FactorDifference, uncontrolledFactorId } from "./comparisons.ts";
export { predicateOperands, registryCoverage } from "./coverage.ts";
export { type CsvRead, type CsvTable, readCsv } from "./csv.ts";
export {
  type Caption,
  type ClaimTag,
  type Citation,
  type CrossReference,
  type DocumentGraph,
  type Figure,
  type LatexInclude,
  type LatexSource,
  type LatexUnread,
  type PaperNumber,
  type ParseFailure,
  type ParseResult,
  parseDocument,
  type Reference,
  type Section,
  type Sentence,
  type SentenceKind,
  type SourceFile,
  type Table,
  TABLE_ROW,
} from "./document.ts";
export { parseLatex, sourceLineOf, withSourceFiles } from "./latex.ts";
export { type LatexFileReader } from "./latex-source.ts";
export { dateInstant, scanWrittenDates, type WrittenDate } from "./dates.ts";
export { type Aggregate, AGGREGATES, type CsvQuery, type DataFiles, type Derivation, DERIVATIONS, type EvidenceQuery, type EvidenceScalar, type EvidenceValue, type JsonQuery, resolveEvidence, type ResolvedEvidence, type UnresolvedEvidence } from "./evidence.ts";
export { type Defect, type Finding, FINDING_TYPES, type FindingType } from "./findings.ts";
export { type ArgumentGraph, buildArgumentGraph, canonical, EDGE_KINDS, type EdgeKind, type GraphEdge, type GraphNode, NODE_KINDS, type NodeKind, serializeArgumentGraph, type UntestedClaim } from "./graph.ts";
export { CLAUSE_CONJUNCTIONS, type CrossReferenceKind, type InlineClause, type NumberFormat, splitClauses } from "./inline.ts";
export { claimMarkers, COMPARATIVES, NEGATIONS, negationWords, NUMBER_MARKER, QUANTIFIERS, RECOMMENDATION_VERBS, STATISTICAL_WORDS } from "./markers.ts";
export { evaluatePredicate, OPERATOR_NAMES, operandTypeError, type Operator, OPERATORS, type Predicate, readPredicate } from "./predicate.ts";
export {
  type AnsweredDefeater,
  type ChainLink,
  type ClaimVerdict,
  DEFEATER_STATES,
  type DefeaterState,
  type DefeaterStatus,
  propagateVerdicts,
  type PropagatedVerdict,
  type SentenceNotVerified,
  type SentenceStatusOf,
  type UnansweredDefeater,
  type Verdict,
  VERDICTS,
} from "./propagation.ts";
export { type DataFileRead, deadDataKeys, folderOf, joined, pointedPaths } from "./pointers.ts";
export { checkNorms, type Norm, type NormCheck, type NormEvaluation, type NormFacts, type NormFinding, NORM_KINDS, NORM_PRECEDENCE, NORM_SOURCES, type NormKind, NORMS, type NormSource, type NormStructure, OUTCOME_WORDS, type OverriddenNormFinding, type SkippedNorm } from "./norms.ts";
export { ANALYSIS_LABELS, type AnalysisLabel, AVAILABILITY_PHRASES, type NumberMatch, PHRASE_OPERATORS, WORD_OPERATORS } from "./prose.ts";
export { CLAIM_KINDS, type ClaimKind, type ClaimRegistry, type ComparisonControl, CONFIRMATION_FIELDS, type DefeaterDecision, type DefeaterRaiser, DEFEATER_RAISERS, defeaterRaiser, type RegistryClaim, type RegistryEntry, type RegistryKind, REGISTRY_KINDS, type RegistryValidation, type RegistryVersion, REGISTRY_VERSIONS, type SentenceConfirmation, UNCHECKED_FIELDS, type UncheckedNumber, validateRegistry } from "./registry.ts";
export { EFFECT_SIZES, INTERVALS, SMALLEST_EXACT_P, TEST_STATISTICS } from "./reporting.ts";
export { reviewStructure, type StructuralReview } from "./review.ts";
export { type Analyses, ARTIFACT_ACCESS, type Artifact, type ArtifactAccess, type Deviation, type Factors, type Hypothesis, NORM_SETTINGS, type NormSetting, type NormSettings } from "./settings.ts";
export { type ClaimEvaluation, evaluateClaims, type StructuralResult } from "./semantic.ts";
export { MISMATCH_HEURISTICS, type MismatchHeuristic, reviewSentences, SENTENCE_STATUSES, type SentenceMismatch, type SentenceReview, type SentenceStatus, type StaleConfirmation, type TaggedSentence } from "./sentences.ts";
export { termFilterMismatches, type TermFilterMismatch, type TermMatch, termMatches, termsIn } from "./term-filters.ts";
export { readTerms, type Term } from "./terms.ts";
export { renderReport, type ReportInput, STATUS_WORDS } from "./report.ts";
export { buildSnapshot, changedInputs, readSnapshot, type ReviewSnapshot, serializeSnapshot, type SnapshotClaim, type SnapshotInput, type SnapshotNode, snapshotPathOf, type SnapshotRead, SNAPSHOT_VERSION } from "./snapshot.ts";
export {
  type Change,
  CLAIM_STATUSES,
  type ClaimChange,
  type ClaimChanges,
  type ClaimFlip,
  type ClaimReview,
  type ClaimStatus,
  type ComparedSide,
  type ComparisonCounts,
  type CoverageCount,
  type DefeaterChange,
  type FieldChange,
  type GraphNodeId,
  type OperandChange,
  type OperandValue,
  type PaperCompareSummary,
  type PaperComparison,
  type PaperEvaluateSummary,
  type PaperScanSummary,
  JUDGMENT_KINDS,
  type JudgmentItem,
  type JudgmentKind,
  type Layer,
  type LayeredFinding,
  LAYERS,
  MECHANICAL_TYPES,
  type OverriddenFinding,
  type RegistryCoverage,
  type SinceChanges,
  type ThresholdToConfirm,
} from "./review-model.ts";
