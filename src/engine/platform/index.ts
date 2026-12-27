// The entry point to git, GitHub and the tmb program itself. Other engine folders import this folder only through this file.
export { cleanMessageOf, DAMAGED, HandlerError, type HandlerErrorCode, messageOf, stackOf } from "./errors.ts";
export { addExcludeLine, excludeFileOf, ExcludeError, excludeLineOf, type GitTarget, keepOutOfGit, readRepoPrefix, trackedTargets, releaseFromGit, removeExcludeLine } from "./git-exclude.ts";
export { baseCommit, type Git, gitFailure, HAND_OVER_VARIABLES, HANDED_OVER_VARIABLE, hasNoCommit, INSTALLED_FILE_VARIABLE, keepFromChildren, mergeFile, resolveCommit, rootCommit, runGit, SYSTEM_GIT, withoutHandOverVariables } from "./git.ts";
export { fetchedRefs, ghApi, type GhResult, type GithubRepo, githubRepoOf, issueRepoOf, parseRemoteUrl, setCommitStatus, upstreamRemotesOf } from "./github.ts";
export { hasKeyShape, REMOVED, withoutCredentials, withoutKeys } from "./key-shapes.ts";
export { bareIdRefusal, createIdFactory, findBareIds, isId, newId } from "./ids.ts";
export { INIT_CONFLICTS_LOG_NAME, isTestRun, PROJECT_DIR_NAME, TEST_FLAG_ENV } from "./project-dir.ts";
export { type Channel, channelOf, CHANNELS, isCompiledEntry, namingProgram, type Program, programName, programOf, programOfCommand, programStateDir, runningName, runningProgram, runningProgramOf, upgradeAdvice } from "./program.ts";
export { similarNames, typingDistance } from "./similar-names.ts";
export { version, versionLine } from "./version.ts";
export { notWritableParts, unwritableOf } from "./writable.ts";
export { githubGuardsOf, type GithubGuards, type GithubGuardReader, mergeQueueOf, type MergeQueueRead } from "./github-guards.ts";
export { DAY_MS, MINUTE_MS } from "./time.ts";
export { GH_TIMEOUT_MS } from "./github.ts";
export { GIT_ENV, GIT_TIMEOUT_MS } from "./git.ts";
export { isObject } from "./values.ts";
export { isLocked, isProcessRunning, type LockHolder, processStartedAt, readLock, takeLock } from "./lock.ts";
export { isProcessGone, type ProcessMark, processMarkOf, processStateOf, START_ROUNDING_MS } from "./process-mark.ts";
