// The entry point to the project on disk: its folder, repos and settings. Other engine folders import this folder only through this file.
export { CONFIG_FILE_HEADER, configFileContents, configFilePath, defaultSettings, readProjectSettings } from "./config-file.ts";
export { detectBaseBranch, detectBaseBranchWithEvidence, FALLBACK_BASE_BRANCH } from "./base-branch.ts";
export { DOCS_EXTENSIONS, DOCS_FILENAMES, isDocsFile } from "./docs-files.ts";
export { baseBranchOf, baseLayerState, type Freshness, type GraphView, indexProject, openView, type ViewTarget } from "./fresh.ts";
export { openProjectStore, projectDbPath, projectHasOpenTask, projectRootOf } from "./project.ts";
export { inGitWorkTree, isManaged, type Repo, repoChecks, repoDirOf, repoOf, repoOfRow, resolveRepo, type Scan, scanRepos, scanWorkspace, unnamedRepos, unnamedReposFix, workingRepos, workspaceRepos } from "./repos.ts";
export { BRANCHING_STRATEGY_COSTS, branchingStrategyChanges, branchingStrategyChosenVia, chooseBranchingStrategy, noBranchingStrategy, presetLabel, WORKSPACE_BRANCHING_STRATEGY, writeRepos } from "./branching-strategy-choice.ts";
export { AREA_GROUP, checkIssueLabels, type IssueLabelFacts, type LabelCheck, TRIAGE_LABEL, withTriageMark } from "./label-check.ts";
export { type AreaOfGraph, DEFAULT_LABEL_LIST, labelListInForce, type LabelListInForce, labelListOf, withGraphAreas } from "./label-list.ts";
export { labelListText, repoPolicyLine, roleModelText, settingLines } from "./setting-lines.ts";
export { renamedHint } from "./setting-renames.ts";
export { ACCOUNT_PATTERN, BRANCHING_STRATEGIES, type BranchingStrategy, DEFAULT_HOST_ROLE, DEFAULT_ISSUE_SYNC, HOST_ROLES, type HostRole, type HostRoles, ISSUE_REMOTE_PATTERN, ISSUE_SYNC_COSTS, ISSUE_SYNC_MODES, type IssueSync, DEFAULT_PR_MERGER, PR_MERGERS, type PrMerger, type PrTests, type LabelGroup, type LabelList, type RepoPolicies, type RepoPolicy, REVIEW_MODES, type ReviewMode, type BranchingStrategyChooser, type RoleModel, type RoleModels, SESSION_MODEL, SETTING_NAMES, type SettingName, type Settings, type SettingValues } from "./setting-types.ts";
export { SettingError, validateHostRole, validateRepoName, validateSetting } from "./setting-validation.ts";
export { hostRole, hostsSetUp, issueRemoteOf, issueSyncOf, issueSyncOn, presetOf, prMergerOf, prTestsOf, readSettings, reviewModeOf, sharedFoldersOf, writeSetting } from "./settings.ts";
export { SharedFolders } from "./shared-folders.ts";
export { giveTasksTheirRepos, PLUGIN_IMPORT, tasksWithNoRepo } from "./task-repos.ts";
export { collectWorkflowEvidence, type GithubQuery, MERGED_PULL_REQUESTS_READ, scanWorkflow, TAGS_LISTED } from "./workflow-evidence.ts";
export { AXIS_LABELS, AXIS_VALUES, branchNames, BUILT_PRESET_IDS, type BuiltPresetId, ENVIRONMENT_BRANCH_NAMES, isWorkflowPresetId, type MatchedRow, type MergedPullRequest, nearestBuiltPreset, type PresetAxes, type PresetAxis, recommendWorkflow, unbuiltAxes, type WorkflowEvidence, WORKFLOW_PRESETS, type WorkflowPreset, type WorkflowPresetId, type WorkflowRecommendation } from "./workflow-presets.ts";
