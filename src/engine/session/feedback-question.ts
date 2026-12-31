// The one question a drafted bug report about tmb needs answered: send it, add it to a report that is
// there, or send nothing. The planner's tools and `tmb feedback` ask it from here.
import { type Draft, type FeedbackEnv, matchLine, type ReportMatch, routeLine } from "../feedback/index.ts";
import type { Question, Questionnaire, QuestionOption } from "./questionnaire.ts";

export const SEND_NEW = "new";
export const SEND_NOTHING = "none";

const ISSUE_LINK = /\/([^/]+\/[^/]+)\/issues\/(\d+)$/;

/** Named by the issue's reference, never its title: two reports may share a title, and a title may read as another option. */
function addLabel(url: string): string {
  const [, repo, number] = ISSUE_LINK.exec(url) ?? [];
  return `Add to ${repo === undefined ? url : `${repo}#${number}`}`;
}

function addOption(match: ReportMatch & { url: string }): QuestionOption {
  return { value: match.url, label: addLabel(match.url), detail: matchLine(match).replace(/\s+/g, " "), whole: true };
}

/** The question on a draft. Its options depend on the draft alone, so a number always stands for the same one. */
function feedbackQuestion(env: FeedbackEnv, draft: Draft, deferAuth: boolean): Question {
  const matches = draft.matches.flatMap((match) => (match.url === null ? [] : [addOption({ ...match, url: match.url })]));
  const adding = deferAuth
    ? "With gh signed in, tmb adds a public comment from that account. Otherwise, tmb opens the match in your browser for you to add the details."
    : env.github.signedIn()
      ? "Added to a report that is there, it becomes a public comment on it, from the account gh is signed in as."
      : "To add it to a report that is there, tmb opens that report in your browser, and you add the details; they become public.";
  return {
    id: "send",
    topic: "Bug report",
    leadIn: [
      "tmb drafted a bug report about itself.",
      routeLine(env, deferAuth).line,
      ...(matches.length === 0 ? [] : [adding]),
      "Sending or adding it confirms that you read it whole and that it holds no secrets, private code or personal paths.",
    ].join(" "),
    question: "What should tmb do with this report?",
    kind: "consent",
    options: [
      { value: SEND_NEW, label: "Send a new report", detail: "It goes out as a public report of its own." },
      ...matches,
      { value: SEND_NOTHING, label: "Send nothing", detail: "The draft stays in a file on this machine." },
    ],
    found: [],
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}

export function feedbackQuestionnaire(env: FeedbackEnv, draft: Draft, deferAuth = false): Questionnaire {
  return { name: `feedback ${draft.id}`, questions: [feedbackQuestion(env, draft, deferAuth)] };
}
