// The first run of a program tells the person about the feedback program: on dev and rc a
// notice that it is on, said once; on stable a question whether to join, asked at each session
// start until the person answers, where no answer means off. The
// notice is the end of `tmb init` on a terminal, else the planner at the first session; the
// question is always the planner's, as init asks nothing (trustmybot/tmb#162). In a run where
// no one can answer, nothing is said and nothing is marked.
import type { FeedbackEnv } from "./environment.ts";
import { channelFor, statusOf } from "./environment.ts";
import { firstRunPending, markFirstRun } from "./setting.ts";

/** What a report holds and what it never holds, in a few lines for the person. */
export function feedbackExplanation(env: FeedbackEnv): string[] {
  const repo = `${env.repo.owner}/${env.repo.name}`;
  const name = env.program.name;
  return [
    "When tmb itself breaks, the planner may draft a bug report for tmb's maintainers. You see the whole report and say yes or no to each one; nothing is sent without your yes.",
    `A report becomes a public issue on ${repo} from the account gh is signed in as, or from yours when you submit the bug form yourself. It holds tmb's version, your OS, your agent program, the command that failed, the error and tmb's stack, and the kinds of recent record events, with your paths cleaned. It never holds source code, file contents, prompts, agent messages or environment variables.`,
    `Turn it on or off with \`${name} feedback on\` or \`${name} feedback off\`; TMB_NO_FEEDBACK=1 or DO_NOT_TRACK=1 turns it off whatever the setting says. \`${name} feedback\` drafts a report yourself.`,
  ];
}

/** What the first run is still to do: tell (dev, rc) or ask (stable); null when it was done or a switch turned the program off. */
export function pendingFirstRun(env: FeedbackEnv): "notice" | "question" | null {
  const status = statusOf(env);
  if (!firstRunPending(status)) return null;
  return status.on ? "notice" : "question";
}

/**
 * The end of `tmb init` on a terminal: the notice, once per program on this machine. init asks
 * nothing, so the question on stable is left for the planner's first session.
 */
export function firstRunAtInit(env: FeedbackEnv, out: (line: string) => void): void {
  if (pendingFirstRun(env) !== "notice") return;
  const channel = channelFor(env);
  out("");
  out(`The feedback program is on for ${env.program.name}, on the ${channel} channel.`);
  for (const line of feedbackExplanation(env)) out(line);
  markFirstRun(env.stateDir, channel, env.now());
}

export const FEEDBACK_HEADING = "## tmb's feedback program";

/**
 * The planner's session start, when init did not tell on a terminal. On dev and rc: that this is
 * the first session of the program on this machine, that the feedback program is on, what it does
 * and the commands; it marks nothing, as the session start may still cut it from the text it sends:
 * the caller marks it with `markFirstRunTold` once the notice is in that text (trustmybot/tmb#561).
 * On stable: that the program is off until the Human answers, with the same lines; it
 * marks nothing, so every session start asks again until `tmb feedback on|off` stores an answer
 * through `setFeedback` (trustmybot/tmb#462). Facts only; what the planner does with them is the
 * feedback skill's. Empty when nothing is pending.
 */
export function firstRunSection(env: FeedbackEnv): string {
  const pending = pendingFirstRun(env);
  if (pending === null) return "";
  const channel = channelFor(env);
  const name = env.program.name;
  const explained = feedbackExplanation(env).join(" ");
  if (pending === "notice") {
    return `${FEEDBACK_HEADING}\n\nThis is the first session of ${name} on this machine. tmb's feedback program is on for the ${channel} channel. ${explained}`;
  }
  const question = `tmb's feedback program is off on the ${channel} channel until the user joins: it needs their answer. \`${name} feedback on\` joins and \`${name} feedback off\` declines; no answer leaves it off, and the next session start asks again.`;
  return `${FEEDBACK_HEADING}\n\nThe user has not yet answered whether to join for ${name} on this machine. ${question} ${explained}`;
}

/**
 * Marks the first run's notice as said, so it is said once per program on this machine. Call it
 * only once the notice is in the text a session start actually sends. Does nothing on stable,
 * whose question is settled by the person's answer, or when nothing is pending.
 */
export function markFirstRunTold(env: FeedbackEnv): void {
  if (pendingFirstRun(env) !== "notice") return;
  markFirstRun(env.stateDir, channelFor(env), env.now());
}
