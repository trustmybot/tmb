// The door to what a session is told. Other engine folders import this folder only through this file.
export { type Answer, AnswerError, type Answers, checkAnswer, defaultAnswer, foundSentence, NO, optionMark, type Question, type QuestionKind, type QuestionOption, type Questionnaire, type QuestionUi, unansweredAnswer, YES } from "./questionnaire.ts";
export { fitted, joined, type ListSizes, listSizes } from "./fit.ts";
export { OPEN_WORK_HEADING, OPEN_WORK_MAX, openWork } from "./open-work.ts";
export { oneLineText, projectMapSection } from "./project-map.ts";
export { OUTSIDE_CHANGES_HEADING, OUTSIDE_CHANGES_MAX, takeOutsideChanges } from "./outside-changes.ts";
export { plannerTurnContext, reviewsHere } from "./turn-context.ts";
export { ONBOARD, ONBOARD_KINDS, type OnboardKind, onboardQuestionId, onboardQuestionOf } from "./onboard-question-ids.ts";
export { checkOnboardAnswer, type OnboardAnswers, onboardAnswers, type RepoAnswers } from "./onboard-answers.ts";
export { type OnboardInputs, onboardPassedOver, onboardQuestionnaire, type OnboardRecommended, onboardRecommended, type ScanRepo, sessionQuestions, WORKSPACE_CARD } from "./onboard-questions.ts";
export { NO_OWN_WORKFLOW, type WorkflowOverride, type WorkflowScan } from "./onboard-workflow-questions.ts";
