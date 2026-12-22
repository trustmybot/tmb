// The entry point to what a session is told. Other engine folders import this folder only through this file.
export { type Answer, AnswerError, type Answers, checkAnswer, defaultAnswer, foundSentence, NO, optionMark, type Question, type QuestionKind, type QuestionOption, type Questionnaire, type QuestionUi, unansweredAnswer, YES } from "./questionnaire.ts";
export { fitted, joined, type ListSizes, listSizes } from "./fit.ts";
export { frozenLine } from "./freeze-line.ts";
export { EXCEPTION_CAUSES, type ExceptionCause, type FeatureBaseHeldBy, type FeatureTip, type FeatureTipOf, type FeatureTips, memoisedTipOf, needsAttention, type PendingException, pendingExceptions } from "./needs-attention.ts";
export { lacking, type RequiredFacts } from "./lacks.ts";
export { issueLacks, MISSING_REQUIRED_HEADING, MISSING_REQUIRED_MAX, missingRequiredSection, openedPullRequestLacks, pullRequestLacks } from "./required-gaps.ts";
export { OPEN_WORK_HEADING, OPEN_WORK_MAX, openWork } from "./open-work.ts";
export { oneLineText, projectMapSection, repoStrategyText } from "./project-map.ts";
export { DRIFT_STATES, type DriftChange, TASK_DRIFT_HEADING, TASK_DRIFT_MAX, type TaskDrift, taskDrift, taskDriftLines, taskDriftSection } from "./task-drift.ts";
export { type ActivityProbe, type ActivitySource, type ActivityTarget, QUIET_AFTER_MS, sessionActive, STALL_JUDGMENTS, STALLED_RUNS_MAX, type StalledRun, stalledAmong, stalledRunLine, stalledRuns, stalledRunsPart, type StallJudgment } from "./stalled-runs.ts";
export { OUTSIDE_CHANGES_HEADING, OUTSIDE_CHANGES_MAX, takeOutsideChanges } from "./outside-changes.ts";
export { plannerTurnContext, reviewsHere } from "./turn-context.ts";
export { ONBOARD, ONBOARD_KINDS, type OnboardKind, onboardQuestionId, onboardQuestionOf } from "./onboard-question-ids.ts";
export { checkOnboardAnswer, type OnboardAnswers, onboardAnswers, type RepoAnswers } from "./onboard-answers.ts";
export { askedReads, type ListsGiven, listsGiven, type ListsRead, listsReads, remoteListsOf } from "./onboard-lists.ts";
export { takeNewRemoteNameLines } from "./new-remote-names.ts";
export { type OnboardInputs, onboardQuestionnaire, type OnboardRecommended, onboardRecommended, sessionQuestions } from "./onboard-questions.ts";
export { repoBaseBranch, type SkippedGate, skippedGateLine, skippedGates, skippedGatesEnded, type SkippedGateWindow } from "./skipped-gates.ts";
