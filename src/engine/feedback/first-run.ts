// The first run of a program tells the person about the feedback program: a notice that it is on,
// said once, at the end of `tmb init` on a terminal, else by the planner at the first session. It is
// no question: each report needs the person's yes anyway (trustmybot/tmb#1318). In a run where
// no one can read it, no notice is given and nothing is marked.
import type { FeedbackEnv } from "./environment.ts";
import { channelFor, statusOf } from "./environment.ts";
import { firstRunPending, markFirstRun } from "./setting.ts";

/** What a report becomes and holds, and what it never holds. */
function reportContents({ repo }: FeedbackEnv): string {
  return `A report becomes a public issue on ${repo.owner}/${repo.name} from the account gh is signed in as, or from yours when you submit the bug form yourself. It holds tmb's version, your OS, your agent program, the command that failed, the error and tmb's stack, and the kinds of recent record events, with your paths cleaned. It never holds source code, file contents, prompts, agent messages or environment variables.`;
}

/** What a report holds and what it never holds, in a few lines for the person. */
export function feedbackExplanation(env: FeedbackEnv): string[] {
  const name = env.program.name;
  return [
    "When tmb itself breaks, the planner may draft a bug report for tmb's maintainers. You see the whole report and say yes or no to each one; nothing is sent without your yes.",
    reportContents(env),
    `Turn it on or off with \`${name} feedback on\` or \`${name} feedback off\`; TMB_NO_FEEDBACK=1 or DO_NOT_TRACK=1 turns it off whatever the setting says. \`${name} feedback\` drafts a report yourself.`,
  ];
}

/**
 * What `tmb init` says of the program at each run: one line while it is on, and nothing while it is
 * off. On a terminal the first run's notice adds only what that line does not say, and is then marked
 * as said.
 */
export function feedbackAtInit(env: FeedbackEnv, attended: boolean): string[] {
  const status = statusOf(env);
  if (!status.on) return [];
  const { name } = env.program;
  const line = `The feedback program is on for ${name}: a bug report about tmb goes out only on your yes. \`${name} feedback off\` turns the program off.`;
  if (!attended || !firstRunPending(status)) return [line];
  try {
    markFirstRun(env.stateDir, env.now());
  } catch {
    // Not marked, so the planner gives the whole notice at its first session.
    return [line];
  }
  return [line, reportContents(env)];
}

export const FEEDBACK_HEADING = "## tmb's feedback program";

/**
 * The planner's session start, when init gave no notice on a terminal: that this is the first session
 * of the program on this machine, that the feedback program is on, what it does and the commands. It
 * marks nothing, as the session start may still cut it from the text it sends: the caller marks it
 * with `markFirstRunTold` once the notice is in that text (trustmybot/tmb#561). Facts only; what the
 * planner does with them is the feedback skill's. Empty when nothing is pending.
 */
export function firstRunSection(env: FeedbackEnv): string {
  if (!firstRunPending(statusOf(env))) return "";
  return `${FEEDBACK_HEADING}\n\nThis is the first session of ${env.program.name} on this machine. tmb's feedback program is on for the ${channelFor(env)} channel. ${feedbackExplanation(env).join(" ")}`;
}

/**
 * Marks the first run's notice as said, so it is said once per program on this machine. Call it
 * only once the notice is in the text a session start actually sends. Does nothing when none is pending.
 */
export function markFirstRunTold(env: FeedbackEnv): void {
  if (firstRunPending(statusOf(env))) markFirstRun(env.stateDir, env.now());
}
