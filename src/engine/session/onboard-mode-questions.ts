// Onboard's question on which issues the project copies in: the issue sync. The branching strategy has
// no question: the planner applies the preset branching_strategy_scan recommends.
import { type Question } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { inOrder, shortList, tradeOff } from "./onboard-options.ts";
import { DEFAULT_ISSUE_SYNC, ISSUE_SYNC_MODES, type IssueSync } from "../workspace/index.ts";

const SYNC_LABELS: Record<IssueSync, string> = { open: "Open issues", all: "All issues", off: "None" };

/** Each answer's benefit and cost, one short line each (trustmybot/tmb#441). */
const SYNC_TRADE_OFFS: Record<IssueSync, ReturnType<typeof tradeOff>> = {
  open: tradeOff("Your agents see every open issue, and each later close.", "Closed issues, and the decisions in them, stay out."),
  all: tradeOff("Your agents see closed issues too, with their past decisions.", "A repo with thousands of closed issues takes longer and makes a bigger record."),
  off: tradeOff("Nothing is copied, so nothing waits on GitHub.", "Your agents see only the issues made in tmb."),
};

/** `githubRepos` are the GitHub repos the project's origins name, as owner/name, shown as what the answer is about. */
export function issueSyncQuestion(stored: IssueSync | null, githubRepos: readonly string[] = []): Question {
  return {
    id: onboardQuestionId("issue_sync"),
    topic: "Issue sync",
    leadIn: "tmb keeps its own record of the project's issues, and can copy in the issues of the project's GitHub repo so your agents see them. That copy is what tmb calls issue sync.",
    question: "Which of the GitHub repo's issues should tmb copy in?",
    kind: "pick_one",
    options: inOrder(
      ISSUE_SYNC_MODES.map((mode) => ({
        value: mode,
        label: SYNC_LABELS[mode],
        ...SYNC_TRADE_OFFS[mode],
        ...(mode === DEFAULT_ISSUE_SYNC ? { recommended: true as const, reason: "your agents see the work that is open, and the copy stays fast and small" } : {}),
        ...(mode === stored ? { stored: true as const } : {}),
      })),
    ),
    found: githubRepos.length === 0 ? [] : [`the GitHub repo ${shortList([...githubRepos])}`],
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}
