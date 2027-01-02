import type { FeedbackEnv } from "./feedback/index.ts";
import type { Billing, ModelUsage } from "./record/index.ts";
import type { LocalSession } from "./team/index.ts";
import { type BotobAtStart, type EndedAgentReader, mainAgentStop, mainAgentTurn, mainSessionEnd, type PlannerGuidanceOptions, recordTurnUsage, type RequestReading, type RoleStart, sessionInUse, type SessionReader, type SessionReading, type SessionStartTexts, sessionRole, sessionStartContext } from "./hooks/index.ts";
export { postRow, repoOfPost } from "./session/index.ts";
export { commitsLeft, type ComparedCommits, holdsBaseCommit, type IndexLine, type IndexOutcome, namedCommits, oneLineText, type OutdatedEntries, outdatedEntries, type OutdatedEntry, rememberCompared, storeStart } from "./session/index.ts";
import type { ActivityProbe, ProjectConnections, TextUnit } from "./session/index.ts";

/**
 * A host-neutral event, raised by a host adapter. `unattended` is true when no one can answer
 * in the run, as whoever started tmb said. `host` is the adapter's id; an event with none is
 * answered as the planner's. A session start answers with the project's state, and the role too
 * unless `texts` says the host takes it apart, from `session-role`, which only reads. Before the
 * main agent's turn, `planner-turn` answers with the update notice, what changed outside its chat and any changed Planner
 * guidance that fits, or nothing.
 * `hostSessionId` is the host's own id for the session, when it gives one: a session start opens
 * its `sessions` row, or makes an ended one active again, and a session end ends it (trustmybot/tmb#63),
 * writing the main agent's own tokens, per model, when the host read them (trustmybot/tmb#254).
 * `session-usage` only saves those tokens so far, for a host with no session end event: it takes no
 * change the planner is still to be told of, and ends nothing unless `idle` says the main agent's turn
 * ended with nothing left running, which ends the session's row until `session-in-use`, a sign of use
 * from the same session, makes it active again.
 * `folder` is the one the session works in, which a session start keeps on the row it opens as the launch folder
 * unless `folderIsFallback` says the host named none, and `prompt` the main agent's prompt, given with its turn, or with
 * the session start by a host that has no event for it: a session's first prompt that opens with a start line
 * makes it a worker's or a reviewer's (trustmybot/tmb#802). `start` is the role tmb itself started the host for, whose
 * line wins over the prompt's. `main-agent-stop` is the end of the main agent's
 * turn, which ends that run; `read` is called only when there is one. A session end's `read` is
 * called once that end is recorded, in place of the tokens given with the event. `cleared` says that the user cleared the conversation,
 * which ended the one session and started the other in its place. `subagents` is given only when the end took the session's
 * process down, and lists the subagents that ran in the sessions it is asked for: their open runs end with it.
 * `endedAgents`, given with the main agent's turn, its end or the session's, reads the subagents of the ended runs whose usage no stop
 * told; it is called only when the planner started such a run.
 * A `cost` comes with the `requests` it is the sum of.
 */
export type EngineEvent =
  | { type: "session-start"; projectDir: string; unattended: boolean; host?: string; feedback?: FeedbackEnv; refreshed?: string | null; doctor?: (projectDir: string, startingSession: string | null) => string | null; botob?: () => BotobAtStart | null; activity?: ActivityProbe; connections?: ProjectConnections; sessionTitle?: string; texts?: SessionStartTexts; hostSessionId?: string; folder?: string; folderIsFallback?: boolean; prompt?: string; requestedModel?: string; start?: RoleStart; localSession?: LocalSession; cleared?: boolean }
  | { type: "session-role"; projectDir: string; host?: string; hostSessionId?: string; folder?: string; start?: RoleStart }
  | ({ type: "planner-turn"; projectDir: string; host?: string; hostSessionId?: string; cost?: ModelUsage[] | null; folder?: string; prompt?: string; requestedModel?: string; runner?: string; provider?: string | null; billing?: Billing | null; start?: RoleStart; localSession?: LocalSession; activity?: ActivityProbe; connections?: ProjectConnections; sessionTitle?: string; plannerGuidance?: PlannerGuidanceOptions; updateNotice?: () => string | null; budget?: number; budgetUnit?: TextUnit; endedAgents?: EndedAgentReader } & RequestReading)
  | { type: "main-agent-stop"; projectDir: string; host: string; hostSessionId?: string; read: SessionReader; endedAgents?: EndedAgentReader }
  | ({ type: "session-usage"; projectDir: string; host: string; hostSessionId?: string; cost: ModelUsage[] | null; idle?: boolean; localSession?: LocalSession } & RequestReading)
  | { type: "session-in-use"; projectDir: string; host: string; hostSessionId?: string }
  | ({ type: "session-end"; projectDir: string; host: string; hostSessionId?: string; start?: RoleStart; localSession?: LocalSession; cleared?: boolean; read?: SessionReader; subagents?: SubagentsReader; endedAgents?: EndedAgentReader } & Partial<SessionReading>);

/** Lists the subagents a host's ended process ran in the sessions with these ids of the host's. */
type SubagentsReader = NonNullable<Parameters<typeof mainSessionEnd>[3]>;
/** A subagent of a host's ended process, as its host's files tell of it. */
export type HostSubagent = ReturnType<SubagentsReader>[number];

export type EngineAnswer = { context: string };

export function handleEvent(event: EngineEvent): EngineAnswer {
  switch (event.type) {
    case "session-start":
      return { context: sessionStartContext(event.projectDir, event.unattended, event.host, event.feedback, event.refreshed ?? null, event.doctor, event.texts, event.hostSessionId, event.activity, event) };
    case "session-role":
      return { context: sessionRole(event.projectDir, event.host, event) };
    case "planner-turn":
      return { context: mainAgentTurn(event, event) };
    case "main-agent-stop":
      mainAgentStop(event, event.read, event.endedAgents);
      return { context: "" };
    case "session-usage":
      recordTurnUsage(event, event, event.idle === true);
      return { context: "" };
    case "session-in-use":
      sessionInUse(event);
      return { context: "" };
    case "session-end":
      mainSessionEnd(event, event.read ?? (() => ({ ...event, cost: event.cost ?? null })), event.cleared, event.subagents, event.endedAgents);
      return { context: "" };
  }
}

export { type Decision, decide, decideClaimed, type EndedAgentReader, MAIN_AGENT, UNNAMED_AGENT, TMB_EVENT_TYPES, type TmbEvent, type TmbEventType } from "./hooks/index.ts";
export { CAPABILITIES, type Capability, createdSubagentRole, projectSubagentRoles, SUBAGENT_ROLES, type SubagentRole, subagentRolesOf, withRoleModels } from "./team/index.ts";
export { hashOnDisk, type KeptSkillCopy, listProjectSkills, moveAwayStep, PROJECT_SKILL_SOURCE, type ProjectSkill, type ProjectSkillHost, type ProjectSkillRemoval, readSkillRemoval, removeSkill, restoreSkills, shellWord, shownSource, type SkillFileEntry, skillInForce, type SkillRemovalReading, type SkillRestoreResult, skillTargets } from "./team/index.ts";
export { draftCommandOf, draftInstalledSkill, draftPublishedSkill, installSkill, originPath, publishedSkillSource, publishedSourceOf, type PublishedSkillSource, type PublishedSkillVet, readSkillInstall, SKILL_DRAFTS_DIR, type SkillDraft, type SkillInstall, type SkillInstallReading, type SkillOrigin, vetPublishedSkill } from "./team/index.ts";
export { type BrokenExtension, type DriftFile, type ExtensionDiskHost, type ExtensionDrift, extensionDrift, type HostAgentFile, foldersWithoutSkillFile, isMissingDetail, markMissingProjectSkills, skillFolderStanding, type MissingProjectSkills, noDrift, type TeamFilesHost, undecidedSkills } from "./team/index.ts";
export { BULK_MEMBERS, LOCAL_DETAILS_ROUND_MS, LocalServerDetails, SERVER_ANSWER_MAX_BYTES } from "./team/index.ts";
export { OPENROUTER, OPENROUTER_REQUEST_MS, type OpenRouterAnswer, type OpenRouterReport, OpenRouterReports, UNKNOWN_QUANTIZATION } from "./team/index.ts";
export { checkLocalModel, type ExcludedLocalModel, findLocalModels, type FindLocalModelsOptions, type FoundLocalModel, type FoundLocalServer, isLoopbackServerUrl, LOCAL_DISCOVERY_TIMEOUT_MS, LOCAL_ROLE_TOOLS, LOCAL_SERVER_CANDIDATES, LOCAL_SERVER_TIMEOUT_MS, LOCAL_SESSION_VARIABLES, type LocalModelsFinder, localRoleInstruction, localRoleTools, type LocalServerCandidate, localServerCandidates, type LocalServerFetch, type LocalSession, localSessionEnvironment, localSessionOf, TOOL_CALL, withoutLocalSessionVariables } from "./team/index.ts";
export { type CommandPair, configuredRoleModel, type HostCommand, type HostResume, interactiveCommandOf, isSessionModel, mergedRoleModels, type ModelAdvice, type ModelChoice, registerCommandPair, registerInteractiveCommand, registerResume, registerRoleCommand, registerSkillFile, type RoleCommand, roleCommandOf, resolveRoleModel, type RoleRun, sameRoleModel, SESSION_MODEL, SESSION_ROLE_MODEL, type SetupRoleModel, setupRoleModel } from "./team/index.ts";
export { type Skill, SKILLS, skillOf } from "./team/index.ts";
export { LOADED_FILES, parseRoleFolder, ROLE_RULES_HEADING, RULE_FILES, RULES, RULES_HEADING, rulesFor, withRules } from "./team/index.ts";
export { parseRuleFile, parseRuleFolder, parseSkillFolder } from "./team/index.ts";
export { type ReferenceFile, type RoleFile, type RoleHeader, type RuleFile } from "./team/index.ts";
export { INTENT_PARENT_DEPTH } from "./tools/handlers/index.ts";
export { createMilestone, editMilestone, type MilestoneChange, setMilestoneState } from "./tools/handlers/index.ts";
export { type PinChange, type PinnedRowRepo, pinListRow, unpinListRow } from "./tools/handlers/index.ts";
export { OPERATIONS, runTool, servedCodeGraphToolNames, subagentClaimRefusal, toolsOutOfReach, nameSpawn, type NamedSpawn, type SpawnCandidate, type SpawnNameKind, type SpawnNamer, type SkillEvalCase, type SkillEvalScores, type SkillEvalStart, type SkillEvalState, type SkillEvaluator } from "./tools/handlers/index.ts";
export { judgePush, parsePushRefs, type PushRef, startableSpawns } from "./hooks/index.ts";
export { hasProject, installPushGate, installPushGates, PUSH_GATE_NOT_WRITTEN, pushGateGaps, pushGateNothingWritten, removePushGate, removePushGates, projectElsewhereInWorktree, projectElsewhereLine } from "./gates/index.ts";
export {
  ATTRIBUTION_HEADING,
  AWAITING_REVIEW_HEADING,
  DOCTOR_HEADING,
  EMPTY_SETTINGS_HEADING,
  HOST_FILES_HEADING,
  HOST_NOTE_HEADING,
  LEFTOVERS_HEADING,
  PULL_REQUESTS_ENDED_HEADING,
  plannerRole,
  reviewerRole,
  type BotobAtStart,
  type SessionStartTexts,
  UNATTENDED_SECTION,
  UNATTENDED_VARIABLE,
} from "./hooks/index.ts";
export { OPEN_WORK_HEADING, OPEN_WORK_MAX, type TextUnit } from "./session/index.ts";
export { type ActivityProbe, type ActivitySource, type ActivityTarget, QUIET_AFTER_MS, sessionActive, stalledRunLine, stalledRuns } from "./session/index.ts";
export { isClearlyAnotherModel, makerOf, MODEL_GROUPS, modelPartsOf, UNKNOWN_GROUP, vendorAndFamilyOf, vendorOf } from "./record/index.ts";
export type { LocalRun, LocalRunDetails, Model, ModelBuild, ModelBuildDetails, ModelParts, NewModelBuild } from "./record/index.ts";
export { type LocalResult, localResults } from "./record/index.ts";
export { attributionColumns, CODE_FENCE, attributionLines, attributionOf, localAgentFamilyOf, readAttribution, readOwnAttribution, writeAttribution } from "./record/index.ts";
export { outcomeState } from "./record/index.ts";
export { DURATION_WINDOW_DAYS, windowStart } from "./record/index.ts";
export { type ExceptionCause, EXCEPTION_CAUSES, type FeatureTipOf, memoisedTipOf, type PendingException, pendingExceptions } from "./session/index.ts";
export { featureTipReader } from "./tools/handlers/index.ts";
export { NO_VERDICT } from "./team/index.ts";
export { type MissingRequests, type RequestReading, requestsUnderModel, type RunRequest } from "./hooks/index.ts";
export { type BotobEnqueueResult, type BotobReceiptResult, type BotobService, type BotobServiceDelivery, type BotobServiceProvider, type BotobServiceTarget, type BotobServiceUnavailable } from "./session/index.ts";
export { type CommentWakeShown, countSkippedComments, heldAddress, isOpenMainPlanner, recentCommentWakes, type BotobStanding, type WakeObstacle, wakeObstacles, withBotob } from "./session/index.ts";
export { wakeForComments, type WokenFor } from "./session/index.ts";
export type { HostConversation } from "./record/index.ts";
export { type HostConversations, registerHostConversations } from "./session/index.ts";
export { registerRememberedProjects, type RememberedProjects } from "./session/index.ts";
export { commentMayWake, type ListedSession, listSessions, oneWordName, ownLogins, plannerSessionsNow, readHostNames, renameSession, type SessionNames, type SessionSigns, signsOf } from "./session/index.ts";
export { BOTOB_DELIVERY_STATES, BOTOB_EVENT_KEY, type Message, type MessageState, type SessionFacts } from "./record/index.ts";
export { OUTSIDE_CHANGES_HEADING, OUTSIDE_CHANGES_MAX, routeOutsideChanges, takeOutsideChanges } from "./session/index.ts";
export { type ConnectionReader, type Connections, type LiveSignal, type ProjectConnections, type RunSigns, runSigns, sessionLiveness } from "./session/index.ts";
export { PENDING_NEWS_HEADING, PENDING_NEWS_MAX, takePendingNews } from "./session/index.ts";
export { BACKFILLS_HEADING, BACKFILLS_ROW, type BackfillOwed, counted, declineBackfill, keepBackfill, keepBackfillAccount, keptBackfills, signedInLogins } from "./session/index.ts";
export { unreadTeamsFound } from "./session/index.ts";
export { TASK_DRIFT_HEADING, TASK_DRIFT_MAX, type TaskDrift, taskDrift, taskDriftLines } from "./session/index.ts";
export { repoBaseBranch, type SkippedGate, skippedGateLine, skippedGates } from "./session/index.ts";
export { endLostStart, inLocalRoleStart, keepStartProcesses, recordHostRun, ROLE_START_VARIABLES, type RoleStart, roleStartEnvironment, roleStartOf, roleStartProjectOf, type SessionReading, startsRole, withoutRoleStartVariables, withoutSessionMarkers } from "./hooks/index.ts";
export { type FeedbackEnv, feedbackEnv } from "./feedback/index.ts";
export { FEEDBACK_HEADING, feedbackAtInit } from "./feedback/index.ts";
export { linkedWorktreeOf, openProjectStore, projectDbPath, projectRootOf, type WorktreeProject, worktreeProjectOf } from "./workspace/index.ts";
export { detectBaseBranch, FALLBACK_BASE_BRANCH } from "./workspace/index.ts";
export { type ProgramTie, recordProgramMove, tiedProgram, tieProgram } from "./record/index.ts";
export { type Pin, PIN_KINDS, PIN_LISTS, type PinKind, type PinList, pinsByRepo, pinsIn, PINS_PER_LIST, type RepoPins } from "./record/index.ts";
export { detectChecks } from "./gates/index.ts";
export { isRoleModelFamily, parseRoleModel, registerFamilyOrder, registerRoleModelFamily, ROLE_MODEL_FAMILY_PATTERN, roleModelFamilyOf, roleModelText, sameRoleModelPair, settingLines } from "./workspace/index.ts";
export { AREA_GROUP, checkIssueLabels, DEFAULT_LABEL_LIST, type IssueLabelFacts, type LabelCheck, type LabelGroup, type LabelList, type LabelListInForce, labelsInForce, listsInForce, type ListsInForce, unreadLists, type ListName, FROM_REMOTE } from "./workspace/index.ts";
export { API_BILLING, hearsAtTurns, type HostModelRules, hostTakesServer, isAnotherModel, registerHostModels, registerHostName, registerNewsAtStartOnly, registerSubscriptionHost } from "./workspace/index.ts";
export { accountTeams, keepTeams, TEAMS_ROW, teamsReadDue, teamsReadFailed } from "./workspace/index.ts";
export { LISTS_EVERY_MS, listRepos, listsReadDue, listsReadFailed, listsSource, triageMarks, keepRemoteLists, type KeptLists, keptRemoteLists, REMOTE_LISTS_ROW } from "./workspace/index.ts";
export { type RemoteLists, type RemoteListsReader, type RemoteSettings, type RepoKind, settingsFromRemoteLists } from "./workspace/index.ts";
export { DEFAULT_HOST_ROLE, HOST_ROLES, type HostRole, type HostRoles, type IssueSyncPush, type SyncFilter, type SyncInForce, type SyncState, SYNC_VALUES, type HostRoleModels, type RoleModel, type RoleModelPair, type RoleModels, SETTING_NAMES, type SettingName, type Settings, type SettingValues } from "./workspace/index.ts";
export { validateHostRole, SettingError, validateSetting } from "./workspace/index.ts";
export { appliedTmbFiles, configuredTmbFiles, markTmbFilesApplied, tmbFilesChanged, tmbFilesOf, type TmbFiles } from "./workspace/index.ts";
export { hostRole, hostsSetUp, issueRemoteOf, settingsOf, settingsSynced, syncDeciders, syncNoEffect, loginsByRepo, loginsOf, remoteNamed, reposByValue, setsItsOwn, syncTakesMore, syncerRuns, syncOf, prTestsOf, fieldsOf, requiredOf, typesOf, readSettings, sharedFoldersOf, themeOf, unsetSetting, wakeFromNamesSomebody, writeSetting } from "./workspace/index.ts";
export { detectBaseBranchWithEvidence } from "./workspace/index.ts";
export { BYTE_ORDER_MARK, tomlTableBlock, withTomlKey } from "./workspace/index.ts";
export { type Answer, AnswerError, type Answers, checkAnswer, foundSentence, NO, type Question, type QuestionKind, type QuestionOption, type Questionnaire, type QuestionUi, refusedAnswer, YES } from "./session/index.ts";
export { feedbackQuestionnaire, SEND_NEW, SEND_NOTHING } from "./session/index.ts";
export { askAsText, givenTexts, joinedLabels, MAX_COMMAS, type Naming, numbersAsValues, questionnaireText, type TextLayout, withoutNumbers } from "./session/index.ts";
export { cardMarksOf, DETAIL, type OfferedOption, offeredOption, unofferedValue } from "./session/index.ts";
export { applyPlan, type CommandPlan, commandPlan, type CommandPlans, type PlanAnswer, type PlanEffect, type PlannedRun, type PlanOutcome } from "./session/index.ts";
export { HOST_DEFAULT_MODEL, LOCAL_MODEL_CHOICE, MAX_EXCLUDED_NAMED, type OnboardInputs, onboardQuestionnaire, type OnboardRecommended, onboardRecommended, pickedGroups, SETUP_LIMITS, setupGroups } from "./session/index.ts";
export { ONBOARD, ONBOARD_KINDS, type OnboardKind, onboardQuestionId, onboardQuestionOf } from "./session/index.ts";
export { checkOnboardAnswer, type OnboardAnswers, onboardAnswers, type RepoAnswers } from "./session/index.ts";
export { feedbackExplanation } from "./feedback/index.ts";
export { addToMatch, BareIdError, channelFor, type Draft, draftReport, draftText, GH_FEEDBACK_GITHUB, keepLastError, matchLine, recentLastError, sendDraft, setFeedback, skippedLine, statusOf } from "./feedback/index.ts";
export { DEFAULT_EXPLANATION_STYLE, EXPLANATION_HEADING, EXPLANATION_STYLES, type ExplanationStyle, readExplanationStyle, setExplanationStyle } from "./explain/index.ts";
export { baseCommit, gitFailure, HANDED_OVER_VARIABLE, hasNoCommit, INSTALLED_FILE_VARIABLE, MOVED_FROM_VARIABLE, resolveCommit, rootCommit, runGit, withoutHandOverVariables } from "./platform/index.ts";
export { keepOutOfGit, releaseFromGit, trackedTargets, type GitTarget } from "./platform/index.ts";
export { ghApi, type GhResult, type GithubRepo, githubRepoOf, issueRepoOf, parseRemoteUrl } from "./platform/index.ts";
export { areasOf, baseLanguages, BASE_LAYER, CALL_EDGES, type CallCounts, type CallState, codeGraphLoadFailure, countsOf, EXTRACTOR_VERSION, FUNCTION_KINDS, GRAPH_SCHEMA_VERSION, graphDbPath, hasOlderSchema, type Hit, type InstallOptions, installsOff, installTool, isLeftToNewerReader, type LanguageCount, LANGUAGES, languageCounts, languageNamed, layerNoteText, layerRow, listAreas, listConcepts, machinePlaces, type MapResult, MINIFIED, missingTools, newerGraphRefusal, notReadSummary, openGraphDb, openGraphDbReadOnly, type ScopeResult, symbolCard, NODE_LABELS, type SymbolCard, TOO_LARGE, toolLine, type ToolRow, toolRows, unplacedFiles } from "./graph/index.ts";
export { checkCodeGraph, CODE_GRAPH_RANGE, codeGraphAddonFile, codeGraphBinaryFile, codeGraphDir, codeGraphInUse, type CodeGraphInUse, codeGraphRangeOf, codeGraphTarget, damagedCodeGraphFiles, forgetLoadFailure, loadedCodeGraph, makeCodeGraphSample, putCodeGraphInUse, runsChosenCodeGraph, takesCodeGraph, whyNotLoaded } from "./graph/index.ts";
export { type DatabaseDiagram, databaseDiagram, type DatabaseOverview, databaseOverview, diagramMermaid, UnknownDatabaseError } from "./graph/index.ts";
export { baseBranchOf, baseGraphStanding, baseLayerState, GraphUnusable, graphProblem, graphUnusable, indexProject, LeftToNewerReader, openView, resolveRepo } from "./workspace/index.ts";
export { bringGraphTools, type GraphToolsOptions } from "./workspace/index.ts";
export { buildClaimed, type Claim, firstBuildFailed, handClaim, isBuilding, lacksBaseGraph, noGraph, startsFirstBuild, waitForClaim } from "./workspace/index.ts";
export { type OldGraph, oldGraphs } from "./workspace/index.ts";
export { countedLanguages, gapFix, gapState, gapText, installsTool, joinGaps, reindexStep, lackingRuntime, languageList, type LayerGaps, layerGaps, noteOfCounted, otherNote, TOOL_WARNING_SHARE, type ToolGap } from "./workspace/index.ts";
export { endReadyLine, FIRST_COMMIT_EXAMPLE, namesKey, type BeforeSend, type HumanEditTarget, type JudgeEdits, type OperationContext, type RemoteIssueAnswer, type RemoteIssueBase, type RemoteIssueConflict, type RemoteIssueEdit, type RemoteIssueField, type RemoteIssueLookup, type RemoteIssueReader, type RemoteIssueState, type RemoteIssueTarget, type RemoteIssueWriter, type SendCheck, wantedState, type WrittenValue } from "./tools/handlers/index.ts";
export { ConflictError, type FieldConflict, HandlerError, NoRemoteWriterError, type ShownPendingChange } from "./tools/index.ts";
export { type CheckoutBlocker, endedReviewWorktrees, keptCheckouts, removeTaskCheckout, reviewWorktreeRemoval, reviewWorktreesOf, taskCheckoutBlocker, tasksToCleanUp } from "./tools/handlers/index.ts";
export { type IntegrationEntry, type IntegrationGroup } from "./record/index.ts";
export { type FeatureBrief, type FeatureDropResult, type FeatureSummary, type GraphAnswer, type IssueDetail, isPullRequestDetail, type PullRequestDetail, type Shown, type ShownEvent, type ShownHit, type ShownIssue, type ShownSummary, type IssueList, type IssueUpdateResult, markLine, type OperationName, type PanelStatus, type RoleChangeResult, type RoleView, type TaskBrief, type TaskCloseResult, type TaskDropResult, type TaskStartResult, type TaskSummary, type WaiveResult } from "./tools/handlers/index.ts";
export { type CodeSearchAnswer, type CodeSearchQuestion, SEARCHED_KINDS, type SearchedKind, searchCode, searchWhole, type TopicFound } from "./tools/handlers/index.ts";
export { beginHostStart, continueStartPlan, reserveContinuation, DEFAULT_MAX_USD, type HostStart, hostStartPlan, type HostStartPlan, hostStartToRun, PANEL_REVIEW, requireStartsRoles, REVIEW_STRATEGIES, type RoleContinueRequest, type RoleStartRequest, startOnCommandPrefix, waitingQuestionText } from "./tools/handlers/index.ts";
export { emptySettings, MARK_CONTEXT } from "./tools/handlers/index.ts";
export { PERMISSIONS, type Permission, DEFAULT_ROLES, defaultPermissions, effectivePermissions, EVERY_ROLE, FIXED_HUMAN_PERMISSIONS, HUMAN_ROLE, isPermission, isHumanStep, mayTake, requirePermission, type RolePermissionChange, roleChangeRefusal, type RoleName } from "./gates/index.ts";
export { HUMAN_YES, humanOnlyStep, humanYesQuestion, notConfirmedRefusal, noTerminalRefusal } from "./gates/index.ts";
export { bareIdRefusal, createIdFactory, findBareIds } from "./platform/index.ts";
export { type Channel, channelOf, CHANNELS, isCompiledEntry, type Program, programName, programOf, programOfCommand, programStateDir, runningName, runningProgram, runningProgramOf } from "./platform/index.ts";
export { INIT_CONFLICTS_LOG_NAME, isTestRun, PROJECT_DIR_NAME } from "./platform/index.ts";
export { completeConfigFile, configFileContents, configFilePath, configFileText, defaultSettings, createdRoles, isKnownKey, keyCommentLines, readProjectSettings, removeRetiredSettings, restoreConfigFile, type CreatedRoles, type RetiredSetting, retiredSettings, withoutRetiredSettings } from "./workspace/index.ts";
export { closeIssuesIfDone, followBody, isCloseDue, isMovedTo, isSameBody, isTextField, keepsText, loginsOfText, loginsOnIssue, mayBeOthers, MERGED_FIELDS, mergeOnto, type PostKind, postsNotSent, sentBody, issuesNoLongerKeptOpen, pendingIssueClose, featureStateAfterPullRequest, type PullRequestEnd, refreshPullRequestStates, settleFeatureByPullRequest, settleTaskByPullRequest, userLogins, fetchDeliveryBases } from "./tools/handlers/index.ts";
export { type AnsweredRemoteEdit, type ConfirmedTicks, issueAnswerEdits, issueConfirmTicks, keptTextBlocked, type ListedRemoteEdit, type ListedTicks, listRemoteEdits, listTicksToConfirm, REMOTE_EDITS_NOTE, type RemoteEditAnswers, remoteEditsOfIssue, remoteEditsOfPullRequest, type ShownRemoteEdit, type ShownTicks, settleRemoteEdit, ticksToConfirm } from "./tools/handlers/index.ts";
export { askedSinceLeft, dropPostsNotNamed, issuesLeft, kindLeft, type ListedPendingChange, listPending, listPosts, moveIssues, OPENED_WITHOUT, type PendingItem, type PendingPostItem, postCounts, type PushedMarksOptions, sendPendingChanges, sendPushedMarks, shownPending, trySendPendingMarks, type WaitingMarks, writtenOut } from "./tools/handlers/index.ts";
export { editedBy, editorName, isPutBackUnderWay, isSameText, metOutcomes, newlyMet, openEdits, ownNewestNote, placeOfEdit, type RemoteEdit, type RemoteEditJudgment, type TextEditor, textKey, unattributed, UNTITLED, valueToken } from "./record/index.ts";
export { pushActorFrom } from "./gates/index.ts";
export { addToForeignHook, FOREIGN_GAP, foreignHooks, handCallLine, pushGateOffLine } from "./gates/index.ts";
export { NO_RECORD } from "./hooks/index.ts";
export { otherProjectInRepo } from "./gates/index.ts";
export { repoTopOf } from "./gates/index.ts";
export { inGitWorkTree, isManaged, type Repo, repoDirOf, repoOf, repoOfRow, type Scan, scanRepos, scanWorkspace, unnamedRepos, unnamedReposFix, workingRepos, workspaceRepos } from "./workspace/index.ts";
export { type IssueFields, type IssueTypes, REQUIRED_KEYS, type RequiredInForce, type RequiredKey, type RequiredMetadata, type PrTests, type RepoPolicies, type RepoPolicy } from "./workspace/index.ts";
export { repoPolicyLine } from "./workspace/index.ts";
export { validateRepoName } from "./workspace/index.ts";
export { type ModelRequest, type RequestUsage, usageOf, usageParts } from "./record/index.ts";
export type { HeldRequest, NewModelRequest, RequestConditions, UsageOwner } from "./record/index.ts";
export type { JoinedReport, NewRequestReport, RequestReport, RequestReportFields } from "./record/index.ts";
export { type Actor, costOfRun, NOT_MEASURED, pricesModel, spentOf, type ClaimRefusal, type Comment, type PullRequest, type PullRequestReview, emptySyncRow, type CheckPass, type FailedCheck, type FailedCheckEnding, type FailedCheckPlace, type NewBranchFailure, type RedStretch, type RemoteBranch, FAILURE_NAME_CHARS_MAX, FAILURE_NAMES_MAX, OUTSIDE_ANY_TEST, type NewFailedCheck, type NewPassedCheck, type RemoteLabel, type SeenAccount, type RemoteReview, type ReleaseLists, type RemoteRelease, type RemoteTag, type PassesAround, type FailedCheckWork, type FailedCheckWorkWithoutRepeats, failedChecksOfTask, pageFailedCheckWork, tasksOfBranchReviews, type Feature, type Issue, type IssueProgress, type IssueSummary, changeField, changeLabel, type FieldValue, type PendingChange, isUnderWay, accessRefused, heldBackBy, isAccessRefused, type PendingPost, SENDING_MS, SYNCER, type StateWithStatus, PRIORITY_FIELD, priorityIn, ISSUE_STATUSES, CATEGORY_OF_STATUS, OPEN_ISSUE_STATUSES, CLOSED_ISSUE_STATUSES, type IssueStatus, type MirrorKind, type MirroredRow, type HeldPullRequest, type EvidenceMatch, type LinkedTask, type PullRequestLinkSource, type LinkEvidence, type ExchangeDay, type ModelUsage, type PriceCopyState, type LookedForModels, type UsedModels, newModels, withLookedFor, type PriceRow, type PricesAdded, type PublishedPrice, type PublishedPrices, type HostProcess, type HostReport, type HostRunReading, type Role, type Run, hasTokens, mainModelOf, type ToolUse, type UsagePart, type UsageSource, NewerRecordError, SCHEMA_VERSION, type SearchHit, SHAPE_WRITER_KEY, Store, type StoredEvent, type SyncRow, type Task, unwritableRecord, isDay, ValueError, type Amount, type AmountLine, type MissingAmount, amountSourceOf, type Billing, type ListPriceSource, vendorReportedCostOf, type StartChecksState } from "./record/index.ts";
export { giveTasksTheirRepos, PLUGIN_IMPORT, tasksWithNoRepo } from "./workspace/index.ts";
export { DONE, RENAMED_STATES, STOP_CAUSES, type StopCause } from "./record/index.ts";
export { FINISHED, STOPPED } from "./team/index.ts";
export { briefly, CODE_GRAPH_KEY, RECORD_READ_WAIT_MS, type RecordReadListener, RERUN_KEY, SYNC_RUNNING_NOTE, type RolesListener, serveNoTools, serveTools, type SharedFoldersListener, type TmbFilesListener, toolsByToolCall } from "./tools/index.ts";
export { similarNames, version, versionLine } from "./platform/index.ts";

export { githubGuardsOf, type GithubGuards, type MergeQueueGap, mergeQueueGapsOf } from "./platform/index.ts";
export { DAY_MS, MINUTE_MS } from "./platform/index.ts";
export { GH_TIMEOUT_MS } from "./platform/index.ts";
export { cleanMessageOf, isObject, messageOf, stackOf, withoutKeys } from "./platform/index.ts";
export { isLocked, isProcessGone, isProcessRunning, type ProcessMark, processMarkOf, takeLock } from "./platform/index.ts";
export { hostFailureOf, HUMAN, PLANNER_ROLE, REVIEWER, WORKER } from "./record/index.ts";
export { costUnderModel, LOCAL_PROVIDER, runLastEventAt } from "./record/index.ts";
export { ABANDONED, CHECK_PASSED, IN_PROGRESS, IN_REVIEW, PANEL_REPORT, VERDICT_FAIL, VERDICT_PASS } from "./record/index.ts";
export { type AffectedReason, type BaseOfRepo, basesBySettings, canDeliver, changeTrace, deciderOf, type DecisionLink, isAssumption, OPEN, statusLinks, statusOf as decisionStatusOf, type TraceStart, waitingOf } from "./record/index.ts";
export { TRIAGE_LABEL } from "./workspace/index.ts";
export { SYNTHETIC_MODEL } from "./record/index.ts";
export { BUSY_TIMEOUT_MS } from "./record/index.ts";
export { SETTING_LABELS } from "./workspace/index.ts";

export type { CatalogModel, ModelCatalog, ModelSource } from "./workspace/index.ts";
export { MAX_SUBSCRIPTION_QUOTA_AGE_MS, subscriptionRoute, type SubscriptionCandidate } from "./tools/handlers/index.ts";
