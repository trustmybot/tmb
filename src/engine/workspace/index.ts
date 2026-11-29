// The door to the project on disk: its folder, repos and settings. Other engine folders import this folder only through this file.
export { detectBaseBranch, detectBaseBranchWithEvidence, FALLBACK_BASE_BRANCH } from "./base-branch.ts";
export { DOCS_EXTENSIONS, DOCS_FILENAMES, isDocsFile } from "./docs-files.ts";
export { type Freshness, type GraphView, indexProject, openView, type ViewTarget } from "./fresh.ts";
export { openProjectStore, PROJECT_DIR_NAME, projectDbPath } from "./project.ts";
export { inGitWorkTree, isManaged, repoChecks, repoDirOf, repoOf, repoOfRow, resolveRepo, scanRepos, workingRepos, workspaceRepos } from "./repos.ts";
export { AVAILABLE_REVIEW_MODES, chooseReviewMode, DEFAULT_ISSUE_SYNC, hostRole, ISSUE_SYNC_COSTS, ISSUE_SYNC_MODES, type IssueSync, noReviewMode, readSettings, RECOMMENDED_REVIEW_MODE, type RepoPolicies, type RepoPolicy, REVIEW_MODE_COSTS, type ReviewMode, reviewModeChanges, reviewModeOf, type RoleModel, type RoleModels, roleModelText, SettingError, type Settings, sharedFoldersOf, validateRepoName, validateSetting, WORKSPACE_REVIEW_MODE, writeRepos, writeSetting } from "./settings.ts";
export { SharedFolders } from "./shared-folders.ts";
export { PLUGIN_IMPORT } from "./task-repos.ts";
