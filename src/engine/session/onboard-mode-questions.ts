// Onboard's questions on how the project is reviewed and which issues it copies in: the review
// mode, a workspace's offer of a mode per repo, each repo's own mode, and the issue sync.
import { NO, type Question, YES } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { inOrder, sentence } from "./onboard-options.ts";
import {
  AVAILABLE_REVIEW_MODES,
  DEFAULT_ISSUE_SYNC,
  ISSUE_SYNC_COSTS,
  ISSUE_SYNC_MODES,
  type IssueSync,
  RECOMMENDED_REVIEW_MODE,
  REVIEW_MODE_COSTS,
  type ReviewMode,
  WORKSPACE_REVIEW_MODE,
} from "../workspace/index.ts";

const MODE_LABELS: Record<ReviewMode, string> = { agile: "Once per feature (agile)", truest: "Every task (truest)" };
const SYNC_LABELS: Record<IssueSync, string> = { open: "Open issues", all: "All issues", off: "None" };

export function reviewModeQuestion(stored: ReviewMode | null): Question {
  return {
    id: onboardQuestionId("review_mode"),
    topic: "Review mode",
    leadIn:
      "tmb splits a feature into tasks, and has a second agent review the code your agents write before it can merge. How often it reviews, which tmb calls the review mode, decides how many tokens the project uses, so the choice is yours.",
    question: "How often should changes be reviewed?",
    kind: "pick_one",
    options: inOrder(
      AVAILABLE_REVIEW_MODES.map((mode) => ({
        value: mode,
        label: MODE_LABELS[mode],
        detail: sentence(REVIEW_MODE_COSTS[mode]),
        ...(mode === RECOMMENDED_REVIEW_MODE ? { recommended: true as const, reason: "the whole branch is still reviewed before it merges, for the fewer tokens" } : {}),
        ...(mode === stored ? { stored: true as const } : {}),
      })),
    ),
    found: [],
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}

/**
 * The one offer in a workspace of several repos, asked after the workspace's review mode: whether
 * any repo takes a mode of its own. Each repo is asked its mode only on a yes; a no leaves every
 * repo asked about on the workspace's. Enter is yes while a repo has a mode of its own, else no.
 */
export function repoModesQuestion(anyOwn: boolean): Question {
  return {
    id: onboardQuestionId("repo_modes"),
    topic: "Repo reviews",
    leadIn:
      "This workspace holds several repos. How often changes are reviewed is answered once for the whole workspace, and a repo can have an answer of its own, to be reviewed more or less often than the rest.",
    question: "Should any repo be reviewed more or less often than the rest of the workspace?",
    kind: "pick_one",
    options: inOrder([
      {
        value: NO,
        label: "No, one answer for every repo",
        detail: "Every repo follows the workspace's answer, and a repo that has its own now gives it up.",
        recommended: true,
        reason: "one answer for every repo is the simplest to follow",
        ...(anyOwn ? {} : { stored: true as const }),
      },
      {
        value: YES,
        label: "Yes, ask me for each repo",
        detail: "tmb asks about each repo in turn, and each one keeps the workspace's answer or takes its own.",
        ...(anyOwn ? { stored: true as const } : {}),
      },
    ]),
    found: [],
    other: null,
    humanOnly: true,
    asked: "terminal",
  };
}

/** A repo's own review mode in a workspace of several repos: the workspace's, or one of its own. */
export function repoReviewModeQuestion(repo: string, stored: ReviewMode | undefined): Question {
  return {
    id: onboardQuestionId("review_mode", repo),
    topic: `${repo} review`,
    leadIn: `tmb has a second agent review the code your agents write before it can merge, and a repo can be reviewed more or less often than the rest of the workspace. This question is about the repo ${repo}.`,
    question: `How often should changes in ${repo} be reviewed?`,
    kind: "pick_one",
    options: inOrder([
      {
        value: WORKSPACE_REVIEW_MODE,
        label: "Same as the workspace",
        detail: "It follows the answer you gave for the whole workspace, now and when that changes.",
        recommended: true,
        reason: "one answer for every repo is the simplest to follow",
        ...(stored === undefined ? { stored: true as const } : {}),
      },
      ...AVAILABLE_REVIEW_MODES.map((mode) => ({
        value: mode,
        label: MODE_LABELS[mode],
        detail: sentence(REVIEW_MODE_COSTS[mode]),
        ...(mode === stored ? { stored: true as const } : {}),
      })),
    ]),
    found: [],
    other: null,
    humanOnly: true,
    asked: "terminal",
  };
}

export function issueSyncQuestion(stored: IssueSync | null): Question {
  return {
    id: onboardQuestionId("issue_sync"),
    topic: "Issue sync",
    leadIn: "tmb keeps its own record of the project's issues, and can copy the issues of the project's GitHub repo into it, so your agents see them.",
    question: "Which of the GitHub repo's issues should tmb copy in?",
    kind: "pick_one",
    options: inOrder(
      ISSUE_SYNC_MODES.map((mode) => ({
        value: mode,
        label: SYNC_LABELS[mode],
        detail: sentence(ISSUE_SYNC_COSTS[mode]),
        ...(mode === DEFAULT_ISSUE_SYNC ? { recommended: true as const, reason: "your agents see the work that is open, and the copy stays fast and small" } : {}),
        ...(mode === stored ? { stored: true as const } : {}),
      })),
    ),
    found: [],
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}
