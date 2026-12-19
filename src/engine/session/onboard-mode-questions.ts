// Onboard's question on which issues the project copies in: the issue sync. The branching strategy has
// no question: the planner applies the preset branching_strategy_scan recommends.
import { type Question } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { inOrder } from "./onboard-options.ts";
import { DEFAULT_ISSUE_SYNC, ISSUE_SYNC_MODES, type IssueSync } from "../workspace/index.ts";

const SYNC_LABELS: Record<IssueSync, string> = { open: "Open issues", all: "All issues", off: "None" };

/** What each answer means, one short clause. */
const SYNC_DETAILS: Record<IssueSync, string> = {
  open: "Open issues only, so the copy stays small",
  all: "Closed issues too, slower on a big repo",
  off: "No copy, only issues made in tmb",
};

export function issueSyncQuestion(stored: IssueSync | null): Question {
  return {
    id: onboardQuestionId("issue_sync"),
    topic: "Issue sync",
    leadIn: "",
    question: "Which GitHub issues should tmb copy in?",
    kind: "pick_one",
    options: inOrder(
      ISSUE_SYNC_MODES.map((mode) => ({
        value: mode,
        label: SYNC_LABELS[mode],
        detail: SYNC_DETAILS[mode],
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
