// The rules scan's library: git reads in, rows out. The rules_scan tool handler and the rules_merge
// one, both in tools/handlers/rules-scan.ts, the close's doc review and the paper review are its callers.
export { type Edge, type Kind, KINDS, type LineRow } from "./lines.ts";
export { type Finding, FINDING_TYPES, type FindingType, type Site, type ToolCatalog } from "./mechanical.ts";
export { DEFAULT_EXAMPLES, type DecisionRow, globPattern, type RecordEntry, type RulesRecord, type RulesScanInput, type RulesScanResult, type RulesScanSummary, scanRules, type TableRow, writeRulesScan } from "./scan.ts";
export { FINDING_KINDS, type JudgedFinding, ITEMS_FILE, MERGE_SUMMARY_FILE, type MergedItem, mergeRules, type RulesMergeSummary } from "./merge.ts";
export { parseVocabulary, type VocabularyTerm } from "./vocabulary.ts";
export { type DocReviewInput, keepOnChangedLines, REVIEW_VOCABULARY, reviewChange } from "./review.ts";
export { type CommitTree, readCommitTree, readFilesAt } from "./git-tree.ts";
export { outFolderIn, repoFileIn } from "./out-folder.ts";
export { TABLE_ROW } from "./lines.ts";
