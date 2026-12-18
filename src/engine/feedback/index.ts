// The feedback program (trustmybot/tmb#122): a bug report about tmb itself, drafted by the
// Human with `tmb feedback` or by the planner when tmb breaks, shown whole, and sent only after
// the Human's yes to that draft. Nothing is ever sent by itself.
//   Two routes: with GitHub's CLI signed in, tmb files the issue on the tmb repo from the user's
//   account; otherwise it opens the repo's bug form filled in, and the user submits it there.
export * from "./form.ts";
export * from "./report.ts";
export * from "./setting.ts";
export * from "./environment.ts";
export { type AddResult, addToMatch, BareIdError, type Draft, draftReport, draftReportFile, draftText, readDraft, RECENT_EVENT_KINDS, matchComment, reportFacts, routeLine, type SendResult, sendDraft, sentLine } from "./drafts.ts";
export * from "./last-error.ts";
export * from "./matches.ts";
export { feedbackExplanation, FEEDBACK_HEADING, firstRunAtInit, firstRunSection, markFirstRunTold } from "./first-run.ts";
