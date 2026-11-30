// The door to the project on disk: its folder, repos and settings. Other engine folders import this folder only through this file.
export { detectBaseBranch, detectBaseBranchWithEvidence, FALLBACK_BASE_BRANCH } from "./base-branch.ts";
export { DOCS_EXTENSIONS, DOCS_FILENAMES, isDocsFile } from "./docs-files.ts";
export { type Freshness, type GraphView, indexProject, openView, type ViewTarget } from "./fresh.ts";
export { openProjectStore, projectDbPath } from "./project.ts";
export { inGitWorkTree, isManaged, repoChecks, repoDirOf, repoOf, repoOfRow, resolveRepo, scanRepos, workingRepos, workspaceRepos } from "./repos.ts";
export { chooseReviewMode, noReviewMode, RECOMMENDED_REVIEW_MODE, REVIEW_MODE_COSTS, reviewModeChanges, WORKSPACE_REVIEW_MODE, writeRepos } from "./review-mode-choice.ts";
export { roleModelText } from "./setting-lines.ts";
export { renamedHint } from "./setting-renames.ts";
export { AVAILABLE_REVIEW_MODES, DEFAULT_ISSUE_SYNC, ISSUE_SYNC_COSTS, ISSUE_SYNC_MODES, type IssueSync, type RepoPolicies, type RepoPolicy, type ReviewMode, type RoleModel, type RoleModels, type Settings } from "./setting-types.ts";
export { SettingError, validateRepoName, validateSetting } from "./setting-validation.ts";
export { hostRole, readSettings, reviewModeOf, sharedFoldersOf, writeSetting } from "./settings.ts";
export { SharedFolders } from "./shared-folders.ts";
export { PLUGIN_IMPORT } from "./task-repos.ts";
